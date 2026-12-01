"""Provider adapters behind one interface.

The organisation's conversations are stored in one canonical format (Anthropic
Messages content blocks: text / tool_use / tool_result, plus Claude's thinking
blocks). Each adapter translates that format to its provider's API and
normalises the reply back, so the router can move a run between models (and
providers) between turns without losing context.

  AnthropicProvider     Claude models through the Anthropic SDK
  OpenAICompatProvider  Gemini, DeepSeek, Groq, OpenRouter, Mistral, Cerebras ...
                        through their OpenAI-compatible chat-completions APIs
"""

import json
import logging
import re
import time
import uuid
from dataclasses import dataclass, field

import anthropic
import httpx

log = logging.getLogger(__name__)

FALLBACK_BETA = "server-side-fallback-2026-07-01"


# ---------------------------------------------------------------- errors

class LLMError(Exception):
    retry_after: float = 0.0


class RateLimited(LLMError):
    """`quota` is True when the key's quota for the period (usually the day) is used up,
    as opposed to a short per-minute limit or a busy model."""
    def __init__(self, msg: str, retry_after: float = 0.0, quota: bool = False):
        super().__init__(msg)
        self.retry_after = retry_after
        self.quota = quota


class Unavailable(LLMError):
    """Server error, overload, timeout or network failure: try another model now."""


class AuthFailed(LLMError):
    """The key was rejected. status 401: the key itself is bad (disable it); 403: the key
    may not use this model (skip that model on that key only)."""
    def __init__(self, msg: str, status: int = 401):
        super().__init__(msg)
        self.status = status


class ModelRejected(LLMError):
    """The request was refused for this model (unknown model, unsupported
    feature, context too long). Another model may accept it."""


class OutOfCredit(ModelRejected):
    """The provider account cannot pay for the request. `affordable` is the
    max_tokens it could still pay for, when the provider says so (OpenRouter)."""
    def __init__(self, msg: str, affordable: int | None = None):
        super().__init__(msg)
        self.affordable = affordable


class TooLarge(ModelRejected):
    """The request is bigger than this model/account accepts (e.g. a tokens-per-minute
    cap below the prompt size). `limit` is that size in input tokens, when stated."""
    def __init__(self, msg: str, limit: int | None = None):
        super().__init__(msg)
        self.limit = limit


NO_CREDIT_PHRASES = ("insufficient balance", "requires more credits", "balance is insufficient",
                     "positive balance", "recharge", "add usage credits", "need a subscription",
                     "no resource package", "billing_no_api_budget", "payment_method_required",
                     "payment method required", "credit balance is too low")
QUOTA_PHRASES = ("quota", "per day", "per-day", "perday", "daily", "free-models-per-day", "neurons")


def is_no_credit(text: str) -> bool:
    low = text.lower()
    return any(p in low for p in NO_CREDIT_PHRASES)


def is_quota_exhausted(text: str) -> bool:
    low = text.lower()
    return any(p in low for p in QUOTA_PHRASES)


def classify_rejection(status: int, text: str) -> ModelRejected:
    """Turn a 4xx refusal into the most specific error the router can act on."""
    low = text.lower()
    if status == 402 or is_no_credit(text):
        m = re.search(r"can only afford (\d+)", text)
        return OutOfCredit(f"{status}: {text[:500]}", int(m.group(1)) if m else None)
    if status == 413 or "tokens per minute" in low or "request too large" in low:
        m = re.search(r"limit[:\s]+(\d+)", text, re.I)
        return TooLarge(f"{status}: {text[:500]}", int(m.group(1)) if m else None)
    return ModelRejected(f"{status}: {text[:500]}")


class NoModelAvailable(LLMError):
    """Nothing in the catalogue can serve the request right now."""


# ---------------------------------------------------------------- normalised response

@dataclass
class Block:
    type: str
    text: str | None = None
    id: str | None = None
    name: str | None = None
    input: dict | None = None
    raw: dict | None = None            # provider-native block to replay unchanged (Claude)

    def to_dict(self) -> dict:
        if self.raw is not None:
            return self.raw
        if self.type == "text":
            return {"type": "text", "text": self.text or ""}
        if self.type == "tool_use":
            return {"type": "tool_use", "id": self.id, "name": self.name, "input": self.input or {}}
        return {"type": self.type}


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_creation_input_tokens: int = 0


@dataclass
class LLMResponse:
    content: list[Block]
    stop_reason: str                   # end_turn | tool_use | max_tokens | refusal
    usage: Usage
    model_id: str = ""                 # catalogue id, e.g. "groq/llama-3.3-70b-versatile"
    provider: str = ""
    cost_usd: float = 0.0
    latency_ms: int = 0
    selection_reason: str = ""
    extra: dict = field(default_factory=dict)


def price(entry: dict, usage: Usage) -> float:
    if entry.get("free_key"):
        return 0.0                      # provider key is on a free tier: calls cost nothing (rate limits apply)
    prompt = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
    if entry.get("long_context_over") and prompt > entry["long_context_over"]:
        entry = {**entry, "input_per_mtok": entry.get("long_input_per_mtok", entry["input_per_mtok"]),
                 "output_per_mtok": entry.get("long_output_per_mtok", entry["output_per_mtok"])}
    cached_price = entry.get("cached_input_per_mtok")
    if cached_price is None:
        cached_price = entry["input_per_mtok"]
    write_price = entry.get("cache_write_per_mtok") or entry["input_per_mtok"]
    return (
        usage.input_tokens * entry["input_per_mtok"]
        + usage.output_tokens * entry["output_per_mtok"]
        + usage.cache_read_input_tokens * cached_price
        + usage.cache_creation_input_tokens * write_price
    ) / 1_000_000


_ID_OK = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def tool_id(raw: str | None) -> str:
    """Tool-call ids must be valid for every provider a run may move to."""
    if raw and _ID_OK.match(raw):
        return raw
    return "toolu_" + uuid.uuid4().hex[:24]


# ---------------------------------------------------------------- Anthropic

def anthropic_messages(messages: list[dict]) -> list[dict]:
    """Drop fields other providers needed (keys starting with '_') and turns that only another
    provider could read."""
    out = []
    for m in messages:
        c = m["content"]
        if isinstance(c, list):
            c = [{k: v for k, v in b.items() if not k.startswith("_")} for b in c]
            if not c:
                c = [{"type": "text", "text": "(continuing)"}]
        out.append({"role": m["role"], "content": c})
    return out


class AnthropicProvider:
    api_style = "anthropic"

    def __init__(self, entry: dict, key: str):
        self.entry = entry
        self.client = anthropic.Anthropic(api_key=key, max_retries=0, timeout=600) if key \
            else anthropic.Anthropic(max_retries=0, timeout=600)

    def complete(self, *, system: list[dict], tools: list[dict], messages: list[dict],
                 effort: str, max_tokens: int, user_tag: str) -> LLMResponse:
        e = self.entry
        params = dict(
            model=e["model"], max_tokens=max_tokens, system=system, tools=tools,
            messages=anthropic_messages(messages),
            cache_control={"type": "ephemeral"}, metadata={"user_id": user_tag},
        )
        if e.get("supports_effort", True):
            params["output_config"] = {"effort": effort}
            params["thinking"] = {"type": "adaptive"}
        if e.get("server_fallback"):
            params["betas"] = [FALLBACK_BETA]
            params["fallbacks"] = "default"
        t0 = time.monotonic()
        for _ in range(3):
            try:
                # Streamed only to stay clear of HTTP timeouts on long turns.
                with self.client.beta.messages.stream(**params) as stream:
                    msg = stream.get_final_message()
                break
            except ValueError as ex:      # tool input the SDK could not parse at all: re-issue
                log.warning("unparseable tool input from %s: %s", e["id"], ex)
                continue
            except anthropic.AuthenticationError as ex:
                raise AuthFailed(ex.message, 401) from ex
            except anthropic.RateLimitError as ex:
                raise RateLimited(ex.message, float(ex.response.headers.get("retry-after", "0") or 0),
                                  quota=is_quota_exhausted(str(ex.message))) from ex
            except (anthropic.BadRequestError, anthropic.NotFoundError, anthropic.PermissionDeniedError) as ex:
                if is_no_credit(str(ex.message)):
                    raise OutOfCredit(f"{type(ex).__name__}: {ex.message}") from ex
                raise ModelRejected(f"{type(ex).__name__}: {ex.message}") from ex
            except anthropic.APIStatusError as ex:
                if ex.status_code >= 500 or ex.status_code == 408:
                    raise Unavailable(f"HTTP {ex.status_code}: {ex.message}") from ex
                raise classify_rejection(ex.status_code, str(ex.message)) from ex
            except anthropic.APIConnectionError as ex:
                raise Unavailable(f"connection: {ex}") from ex
        else:
            raise Unavailable("model produced unparseable tool input three times")

        blocks = []
        for b in msg.content:
            d = b.to_dict()
            if b.type == "text":
                blocks.append(Block("text", text=b.text, raw=d))
            elif b.type == "tool_use":
                blocks.append(Block("tool_use", id=b.id, name=b.name, input=b.input, raw=d))
            else:                          # thinking, fallback markers ...: replayed unchanged
                blocks.append(Block(b.type, raw=d))
        u = msg.usage
        usage = Usage(u.input_tokens or 0, u.output_tokens or 0,
                      getattr(u, "cache_read_input_tokens", 0) or 0,
                      getattr(u, "cache_creation_input_tokens", 0) or 0)
        return LLMResponse(content=blocks, stop_reason=msg.stop_reason or "end_turn", usage=usage,
                           model_id=e["id"], provider=e["provider"], cost_usd=price(e, usage),
                           latency_ms=int((time.monotonic() - t0) * 1000))


# ---------------------------------------------------------------- OpenAI-compatible

def _text_of(content) -> str:
    if isinstance(content, str):
        return content
    parts = []
    for b in content or []:
        if b.get("type") == "text":
            parts.append(b.get("text", ""))
    return "\n".join(p for p in parts if p)


# Gemini 3+ attaches a thought signature to each tool call that must come back with
# it. Tool calls another model made have none; Gemini's documented placeholder
# for those is used instead.
GEMINI_PLACEHOLDER_SIGNATURE = "skip_thought_signature_validator"


def to_openai_messages(system: list[dict], messages: list[dict], provider: str = "") -> list[dict]:
    out: list[dict] = [{"role": "system", "content": _text_of(system)}]
    for m in messages:
        role, content = m["role"], m["content"]
        if role == "system":
            out.append({"role": "system", "content": _text_of(content)})
        elif role == "assistant":
            blocks = content if isinstance(content, list) else [{"type": "text", "text": content}]
            text = _text_of(blocks)
            calls = []
            for b in blocks:
                if b.get("type") != "tool_use":
                    continue
                call = {"id": tool_id(b.get("id")), "type": "function",
                        "function": {"name": b["name"], "arguments": json.dumps(b.get("input") or {})}}
                extra = b.get("_extra") or {}
                if extra.get("provider") == provider and extra.get("extra_content"):
                    call["extra_content"] = extra["extra_content"]
                elif provider == "gemini":
                    call["extra_content"] = {"google": {"thought_signature": GEMINI_PLACEHOLDER_SIGNATURE}}
                calls.append(call)
            # A Claude turn may hold only thinking blocks, which other providers can't read.
            msg: dict = {"role": "assistant", "content": text or (None if calls else "(continuing)")}
            if calls:
                msg["tool_calls"] = calls
            out.append(msg)
        else:
            if isinstance(content, str):
                out.append({"role": "user", "content": content})
                continue
            texts = []
            for b in content:
                if b.get("type") == "tool_result":
                    c = b.get("content")
                    c = c if isinstance(c, str) else _text_of(c)
                    if b.get("is_error"):
                        c = "ERROR: " + c
                    out.append({"role": "tool", "tool_call_id": tool_id(b.get("tool_use_id")), "content": c})
                elif b.get("type") == "text":
                    texts.append(b.get("text", ""))
            if texts:
                out.append({"role": "user", "content": "\n\n".join(texts)})
    return out


def _strip_key(schema, key: str):
    if isinstance(schema, dict):
        return {k: _strip_key(v, key) for k, v in schema.items() if k != key}
    if isinstance(schema, list):
        return [_strip_key(v, key) for v in schema]
    return schema


def to_openai_tools(tools: list[dict], provider: str = "") -> list[dict]:
    out = []
    for t in tools:
        params = t["input_schema"]
        if provider == "gemini":      # Gemini's OpenAI layer accepts an OpenAPI-style subset
            params = _strip_key(params, "additionalProperties")
        out.append({"type": "function", "function": {"name": t["name"], "description": t.get("description", ""),
                                                     "parameters": params}})
    return out


class OpenAICompatProvider:
    api_style = "openai"

    def __init__(self, entry: dict, key: str):
        self.entry = entry
        self.key = key
        self.http = httpx.Client(timeout=httpx.Timeout(300.0, connect=15.0))

    def complete(self, *, system, tools, messages, effort, max_tokens, user_tag) -> LLMResponse:
        e = self.entry
        body: dict = {
            "model": e["model"],
            "messages": to_openai_messages(system, messages, e["provider"]),
            "max_tokens": min(max_tokens, e.get("max_output_tokens") or max_tokens),
        }
        if tools:
            body["tools"] = to_openai_tools(tools, e["provider"])
            body["tool_choice"] = "auto"
        if e.get("effort_param"):
            body["reasoning_effort"] = {"xhigh": "high", "max": "high"}.get(effort, effort)
        body.update(e.get("extra_body") or {})
        headers = {"Authorization": f"Bearer {self.key}", "Content-Type": "application/json"}
        headers.update(e.get("extra_headers") or {})
        t0 = time.monotonic()
        try:
            r = self.http.post(e["base_url"].rstrip("/") + "/chat/completions", json=body, headers=headers)
        except (httpx.TimeoutException, httpx.TransportError) as ex:
            raise Unavailable(f"{type(ex).__name__}: {ex}") from ex
        if r.status_code == 429:
            if is_no_credit(r.text):          # z.ai reports an empty balance as a 429
                raise OutOfCredit(f"429: {r.text[:500]}")
            ra = r.headers.get("retry-after", "0")
            try:
                ra_s = float(ra)
            except ValueError:
                ra_s = 0.0
            raise RateLimited(f"429: {r.text[:300]}", ra_s, quota=is_quota_exhausted(r.text))
        if r.status_code in (401, 403):
            if is_no_credit(r.text):
                raise OutOfCredit(f"{r.status_code}: {r.text[:500]}")
            raise AuthFailed(f"{r.status_code}: {r.text[:300]}", r.status_code)
        if r.status_code >= 500 or r.status_code == 408:
            raise Unavailable(f"{r.status_code}: {r.text[:300]}")
        if r.status_code >= 400:
            raise classify_rejection(r.status_code, r.text)
        try:
            data = r.json()
            choice = data["choices"][0]
        except (ValueError, KeyError, IndexError) as ex:
            # Some gateways (OpenRouter) report upstream failures inside a 200.
            raise Unavailable(f"malformed response: {r.text[:300]}") from ex
        if data.get("error"):
            raise Unavailable(f"provider error: {str(data['error'])[:300]}")
        msg = choice.get("message") or {}
        blocks: list[Block] = []
        if msg.get("content"):
            blocks.append(Block("text", text=msg["content"]))
        for call in msg.get("tool_calls") or []:
            fn = call.get("function") or {}
            args = fn.get("arguments") or "{}"
            try:
                parsed = json.loads(args) if isinstance(args, str) else args
                if not isinstance(parsed, dict):
                    raise ValueError("arguments are not an object")
            except ValueError:
                parsed = {"__invalid_json__": args}
            b = Block("tool_use", id=tool_id(call.get("id")), name=fn.get("name", ""), input=parsed)
            if call.get("extra_content"):
                b.raw = {**b.to_dict(), "_extra": {"provider": e["provider"], "extra_content": call["extra_content"]}}
            blocks.append(b)
        finish = choice.get("finish_reason") or "stop"
        stop = {"stop": "end_turn", "tool_calls": "tool_use", "function_call": "tool_use",
                "length": "max_tokens", "content_filter": "refusal"}.get(finish, "end_turn")
        if stop == "end_turn" and any(b.type == "tool_use" for b in blocks):
            stop = "tool_use"
        u = data.get("usage") or {}
        cached = (u.get("prompt_tokens_details") or {}).get("cached_tokens") or u.get("prompt_cache_hit_tokens") or 0
        prompt = u.get("prompt_tokens") or 0
        usage = Usage(input_tokens=max(prompt - cached, 0), output_tokens=u.get("completion_tokens") or 0,
                      cache_read_input_tokens=cached)
        return LLMResponse(content=blocks, stop_reason=stop, usage=usage, model_id=e["id"],
                           provider=e["provider"], cost_usd=price(e, usage),
                           latency_ms=int((time.monotonic() - t0) * 1000))

    def list_models(self) -> set[str] | None:
        e = self.entry
        try:
            r = self.http.get(e["base_url"].rstrip("/") + "/models",
                              headers={"Authorization": f"Bearer {self.key}"}, timeout=20)
            if r.status_code != 200:
                return None
            items = r.json().get("data") or r.json().get("models") or []
            ids = set()
            for it in items:
                mid = it.get("id") or it.get("name") or ""
                ids.add(mid)
                ids.add(mid.removeprefix("models/"))
            return ids
        except (httpx.HTTPError, ValueError):
            return None

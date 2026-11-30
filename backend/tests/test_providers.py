"""Provider adapters against a mocked HTTP transport (no network)."""

import json

import httpx
import pytest

from app.llm import (GEMINI_PLACEHOLDER_SIGNATURE, OpenAICompatProvider, RateLimited, anthropic_messages,
                     to_openai_messages)

TOOLS = [{"name": "write_file", "description": "w", "input_schema": {"type": "object", "properties": {
    "path": {"type": "string"}}, "required": ["path"]}}]
SYSTEM = [{"type": "text", "text": "You are an agent."}]


def provider(entry_extra: dict, handler):
    entry = {"id": "x/m", "provider": entry_extra.pop("provider", "groq"), "model": "m",
             "base_url": "https://api.example.test/v1", "input_per_mtok": 1.0, "output_per_mtok": 2.0,
             "cached_input_per_mtok": 0.1, **entry_extra}
    p = OpenAICompatProvider(entry, "key-123")
    p.http = httpx.Client(transport=httpx.MockTransport(handler))
    return p


def test_tool_call_round_trip_and_cost():
    seen = {}

    def handler(req: httpx.Request):
        seen["body"] = json.loads(req.content)
        seen["auth"] = req.headers["authorization"]
        return httpx.Response(200, json={
            "choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
                {"id": "call_1", "type": "function", "function": {"name": "write_file",
                                                                   "arguments": '{"path": "a.py"}'}}]}}],
            "usage": {"prompt_tokens": 1000, "completion_tokens": 100,
                      "prompt_tokens_details": {"cached_tokens": 400}}})

    p = provider({"effort_param": True}, handler)
    r = p.complete(system=SYSTEM, tools=TOOLS, messages=[{"role": "user", "content": "go"}], effort="xhigh",
                   max_tokens=4000, user_tag="agent-backend")
    assert seen["auth"] == "Bearer key-123"
    assert seen["body"]["tools"][0]["function"]["name"] == "write_file"
    assert seen["body"]["reasoning_effort"] == "high"
    assert r.stop_reason == "tool_use"
    call = r.content[0]
    assert call.type == "tool_use" and call.input == {"path": "a.py"} and call.id == "call_1"
    assert r.usage.input_tokens == 600 and r.usage.cache_read_input_tokens == 400
    assert r.cost_usd == pytest.approx((600 * 1.0 + 100 * 2.0 + 400 * 0.1) / 1e6)


def test_invalid_arguments_are_flagged_not_executed():
    def handler(req):
        return httpx.Response(200, json={"choices": [{"finish_reason": "tool_calls", "message": {"tool_calls": [
            {"id": "c", "function": {"name": "write_file", "arguments": '{"path": "a.py'}}]}}], "usage": {}})
    r = provider({}, handler).complete(system=SYSTEM, tools=TOOLS, messages=[{"role": "user", "content": "go"}],
                                       effort="low", max_tokens=100, user_tag="a")
    assert "__invalid_json__" in r.content[0].input


def test_rate_limit_maps_to_retry_after():
    def handler(req):
        return httpx.Response(429, headers={"retry-after": "7"}, text="slow down")
    with pytest.raises(RateLimited) as e:
        provider({}, handler).complete(system=SYSTEM, tools=TOOLS, messages=[{"role": "user", "content": "x"}],
                                       effort="low", max_tokens=10, user_tag="a")
    assert e.value.retry_after == 7


def test_deepseek_thinking_disabled_is_sent():
    seen = {}

    def handler(req):
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "ok"}}]})
    provider({"provider": "deepseek", "extra_body": {"thinking": {"type": "disabled"}}}, handler).complete(
        system=SYSTEM, tools=TOOLS, messages=[{"role": "user", "content": "x"}], effort="low", max_tokens=10,
        user_tag="a")
    assert seen["body"]["thinking"] == {"type": "disabled"}


def test_cross_provider_history_conversion():
    # A conversation started on Claude (with a thinking block) continues on Gemini, then Claude again.
    history = [
        {"role": "user", "content": [{"type": "text", "text": "task"}]},
        {"role": "assistant", "content": [{"type": "thinking", "thinking": "", "signature": "sig"},
                                          {"type": "tool_use", "id": "toolu_1", "name": "write_file",
                                           "input": {"path": "a"}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}]},
        {"role": "assistant", "content": [{"type": "tool_use", "id": "call_g", "name": "write_file",
                                           "input": {"path": "b"},
                                           "_extra": {"provider": "gemini", "extra_content": {
                                               "google": {"thought_signature": "REAL"}}}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "call_g", "content": "fail",
                                      "is_error": True}, {"type": "text", "text": "[System] resumed"}]},
    ]
    oa = to_openai_messages(SYSTEM, history, "gemini")
    assert [m["role"] for m in oa] == ["system", "user", "assistant", "tool", "assistant", "tool", "user"]
    assert oa[2]["tool_calls"][0]["extra_content"]["google"]["thought_signature"] == GEMINI_PLACEHOLDER_SIGNATURE
    assert oa[4]["tool_calls"][0]["extra_content"]["google"]["thought_signature"] == "REAL"
    assert oa[5]["content"].startswith("ERROR:")
    # Claude never sees the private field.
    back = anthropic_messages(history)
    assert all(not k.startswith("_") for m in back if isinstance(m["content"], list) for b in m["content"] for k in b)
    # Groq does not get Gemini's signatures.
    assert "extra_content" not in to_openai_messages(SYSTEM, history, "groq")[4]["tool_calls"][0]

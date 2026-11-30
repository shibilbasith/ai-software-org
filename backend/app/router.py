"""Cost-aware model router.

For every agent turn the router picks the model with the lowest *expected total
cost* of getting that turn right, not the lowest price:

    score = call_cost + (1 - p_success) * failure_penalty + latency_cost

  call_cost        estimated tokens × the model's prices (cache-aware: staying on
                   the same model keeps its prompt cache warm)
  p_success        prior from how far the model's capability score clears the
                   task's requirement, updated with observed outcomes for that
                   model on that kind of work (successes / failures recorded below)
  failure_penalty  task importance × the cost of redoing the turn on a stronger
                   model; important work (architecture, planning) pays more for
                   unreliability, so it lands on stronger models
  latency_cost     a small price on waiting, from the model's speed

Models that cannot do the job are never candidates: no tool calling, context
window too small, capability below the requirement, out of rate-limit headroom,
cooling down after failures, or missing from the provider's live model list.

Quality feedback raises the requirement ("escalation"):
  within a run    malformed tool calls, truncated output, refusals, or turns
                  that ignore the tools bump the run's floor; the next turn goes
                  to a stronger model
  across attempts failed validation, LLM-judge rejection, code-review
                  rejection and QA defects bump the task's escalation level
Provider failures fall through to the next-ranked candidate immediately:
rate limits and outages put the key or model on an exponential cooldown, a
rejected key is disabled, and multiple keys per provider are rotated.
"""

import json
import logging
import math
import os
import threading
import time
from collections import defaultdict, deque
from pathlib import Path

from . import db
from .config import BACKEND_DIR, settings
from .llm import (AnthropicProvider, AuthFailed, LLMError, LLMResponse, ModelRejected, NoModelAvailable,
                  OpenAICompatProvider, RateLimited, Unavailable, Usage, price)

log = logging.getLogger(__name__)

CATALOG_PATH = BACKEND_DIR / "models.json"

# kind -> (capability dimension, minimum score 0-10, importance multiplier, est. output tokens per turn)
DEFAULT_REQUIREMENTS: dict[str, tuple[str, float, float, int]] = {
    "intake": ("reasoning", 7.5, 4, 3000),
    "estimate": ("reasoning", 6.0, 1, 2000),
    "evaluation": ("reasoning", 7.5, 3, 1500),
    "planning": ("reasoning", 8.0, 5, 4000),
    "architecture": ("reasoning", 8.5, 6, 6000),
    "data_model": ("coding", 7.5, 3, 5000),
    "backend": ("coding", 7.5, 3, 6000),
    "frontend": ("coding", 7.5, 3, 6000),
    "bugfix": ("coding", 7.5, 3, 4000),
    "review": ("coding", 8.0, 4, 1500),
    "qa": ("coding", 7.5, 3, 5000),
    "deployment": ("coding", 6.5, 2, 2500),
    "marketing": ("writing", 6.0, 1, 3000),
    "delivery_verify": ("reasoning", 7.0, 2, 3000),
    "final_qa": ("coding", 7.0, 3, 3000),
    "final_arch_review": ("reasoning", 7.5, 3, 2500),
    "final_approval": ("reasoning", 8.0, 4, 1200),
    "conflict": ("reasoning", 8.0, 4, 1500),
    "blocker_resolution": ("reasoning", 7.0, 3, 1500),
    "approval_review": ("reasoning", 7.5, 3, 1200),
    "info_request": ("writing", 6.0, 1, 1200),
    "capacity_review": ("writing", 5.0, 1, 1200),
    "judge": ("reasoning", 7.5, 2, 800),
    "other": ("reasoning", 7.0, 2, 2500),
}
MIN_TOOL_USE = 6.5          # every agent turn is a tool-calling turn
ESCALATION_STEP = 0.7       # capability points added per escalation level
PRIOR_WEIGHT = 6.0          # pseudo-observations behind the capability prior
TIME_VALUE_PER_S = 0.0002   # $ per second of waiting
TOP_SCORE = 10.0


def _load_env_file() -> dict[str, str]:
    env: dict[str, str] = {}
    p = BACKEND_DIR / ".env"
    if p.exists():
        for line in p.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


ROUTER_SCHEMA = """
CREATE TABLE IF NOT EXISTS llm_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    run_id TEXT, task_id TEXT, project_id TEXT, agent TEXT, kind TEXT,
    model_id TEXT NOT NULL, provider TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0, baseline_usd REAL NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL,                 -- ok | bad_output | rate_limited | unavailable | rejected | auth_failed
    reason TEXT NOT NULL DEFAULT '',       -- why this model was chosen
    error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_llm_calls_model ON llm_calls(model_id, ts);
CREATE TABLE IF NOT EXISTS model_stats (
    model_id TEXT NOT NULL, dimension TEXT NOT NULL,
    successes REAL NOT NULL DEFAULT 0, failures REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (model_id, dimension)
);
"""


class Router:
    def __init__(self, catalog_path: Path = CATALOG_PATH, env: dict[str, str] | None = None):
        self.catalog_path = catalog_path
        self.lock = threading.RLock()
        self.cooldown_until: dict[str, float] = {}       # model id or key fingerprint -> monotonic time
        self.consecutive_failures: dict[str, int] = defaultdict(int)
        self.disabled_keys: set[str] = set()
        self.recent_calls: dict[str, deque] = defaultdict(deque)
        self.live_models: dict[str, set[str] | None] = {}  # provider -> ids from GET /models
        self._providers: dict[tuple[str, str], object] = {}
        self._key_cursor: dict[str, int] = defaultdict(int)
        self._env_override = env
        self.reload()
        with db.tx() as c:
            c.executescript(ROUTER_SCHEMA)

    # ------------------------------------------------------------ catalogue & keys

    def reload(self) -> None:
        with self.lock:
            data = json.loads(self.catalog_path.read_text())
            self.providers_cfg: dict = data["providers"]
            self.models: list[dict] = data["models"]
            req = dict(DEFAULT_REQUIREMENTS)
            for k, v in (data.get("task_requirements") or {}).items():
                req[k] = (v["dimension"], float(v["min_quality"]), float(v["importance"]), int(v["est_output_tokens"]))
            self.requirements = req
            env = dict(self._env_override) if self._env_override is not None else {**_load_env_file(), **os.environ}
            self.keys: dict[str, list[str]] = {}
            for name, p in self.providers_cfg.items():
                raw = env.get(p.get("key_env", ""), "") if p.get("key_env") else ""
                keys = [k.strip() for k in raw.split(",") if k.strip()]
                if p.get("api_style") == "scripted" or p.get("keyless"):
                    keys = keys or ["-"]
                self.keys[name] = keys

    def save_catalog(self, data: dict) -> None:
        self.catalog_path.write_text(json.dumps(data, indent=2))
        self.reload()

    def catalog(self) -> dict:
        return json.loads(self.catalog_path.read_text())

    def entry(self, model_id: str) -> dict | None:
        return next((m for m in self.models if m["id"] == model_id), None)

    def _entry_full(self, m: dict) -> dict:
        p = self.providers_cfg[m["provider"]]
        e = {**{k: v for k, v in p.items() if k not in ("key_env", "notes")}, **m}
        e["free_key"] = bool(p.get("free_tier_key") and m.get("free_tier"))
        return e

    def _usable_keys(self, provider: str, model_id: str | None = None) -> list[str]:
        """Keys not rejected and not cooling down. Rate limits are tracked per
        (model, key) because providers limit each model separately."""
        now = time.monotonic()
        out = []
        for k in self.keys.get(provider, []):
            fp = _fp(provider, k)
            if fp in self.disabled_keys or self.cooldown_until.get(fp, 0) > now:
                continue
            if model_id and self.cooldown_until.get(f"{model_id}|{fp}", 0) > now:
                continue
            out.append(k)
        return out

    def _client(self, m: dict, key: str):
        ck = (m["id"], key)
        if ck not in self._providers:
            e = self._entry_full(m)
            style = e.get("api_style")
            if style == "anthropic":
                self._providers[ck] = AnthropicProvider(e, "" if key == "-" else key)
            elif style == "openai":
                self._providers[ck] = OpenAICompatProvider(e, key)
            elif style == "scripted":
                from .scripted import ScriptedProvider
                self._providers[ck] = ScriptedProvider(e)
            else:
                raise ModelRejected(f"unknown api_style {style}")
        return self._providers[ck]

    def refresh_availability(self) -> dict[str, str]:
        """Ask each OpenAI-compatible provider which models it serves right now."""
        report = {}
        for name, p in self.providers_cfg.items():
            if p.get("api_style") != "openai" or not self.keys.get(name):
                continue
            m = next((x for x in self.models if x["provider"] == name), None)
            if not m:
                continue
            client = self._client(m, self.keys[name][0])
            ids = client.list_models()
            self.live_models[name] = ids
            report[name] = "unknown (listing failed)" if ids is None else f"{len(ids)} models listed"
        return report

    # ------------------------------------------------------------ status

    def model_status(self, m: dict) -> tuple[bool, str]:
        if not m.get("enabled", True):
            return False, "disabled in catalogue"
        if not self.keys.get(m["provider"]):
            return False, f"no API key ({self.providers_cfg[m['provider']].get('key_env')})"
        if not self._usable_keys(m["provider"], m["id"]):
            return False, "all keys rate-limited or rejected"
        live = self.live_models.get(m["provider"])
        if live is not None and m["model"] not in live:
            return False, "not in provider's live model list"
        cd = self.cooldown_until.get(m["id"], 0) - time.monotonic()
        if cd > 0:
            return False, f"cooling down {int(cd)}s after failures"
        if m.get("rpm") and self._calls_last_minute(m["id"]) >= m["rpm"]:
            return False, "at requests-per-minute limit"
        if m.get("rpd") and self._calls_today(m["id"]) >= m["rpd"]:
            return False, "at requests-per-day limit"
        return True, "available"

    def _calls_last_minute(self, model_id: str) -> int:
        dq = self.recent_calls[model_id]
        cutoff = time.monotonic() - 60
        while dq and dq[0] < cutoff:
            dq.popleft()
        return len(dq)

    def _calls_today(self, model_id: str) -> int:
        return db.scalar("SELECT COUNT(*) FROM llm_calls WHERE model_id = ? AND ts >= date('now')", (model_id,)) or 0

    def stats(self, model_id: str, dim: str) -> tuple[float, float]:
        r = db.q1("SELECT successes, failures FROM model_stats WHERE model_id = ? AND dimension = ?", (model_id, dim))
        return (r["successes"], r["failures"]) if r else (0.0, 0.0)

    def record_outcome(self, model_ids: list[str], kind: str, success: bool, weight: float = 1.0) -> None:
        """Task-level quality signal for the models that did the work."""
        dim = self.requirements.get(kind, self.requirements["other"])[0]
        col = "successes" if success else "failures"
        share = weight / max(len(set(model_ids)), 1)
        with db.tx() as c:
            for mid in set(model_ids):
                c.execute(
                    f"INSERT INTO model_stats (model_id, dimension, {col}) VALUES (?, ?, ?) "
                    f"ON CONFLICT(model_id, dimension) DO UPDATE SET {col} = {col} + excluded.{col}",
                    (mid, dim, share))

    # ------------------------------------------------------------ selection

    def rank(self, *, kind: str, est_input_tokens: int, escalation: float, sticky: str | None = None,
             exclude: set[str] | None = None) -> list[dict]:
        dim, min_q, importance, est_out = self.requirements.get(kind, self.requirements["other"])
        need = min(min_q + ESCALATION_STEP * escalation, TOP_SCORE)
        rows = []
        for m in self.models:
            ok, why = self.model_status(m)
            q = (m.get("quality") or {}).get(dim, 0)
            base = {"model_id": m["id"], "quality": q, "need": round(need, 2), "dimension": dim}
            if not ok:
                rows.append({**base, "eligible": False, "why": why})
                continue
            if exclude and m["id"] in exclude:
                rows.append({**base, "eligible": False, "why": "already failed this turn"})
                continue
            if not m.get("supports_tools", True) or (m.get("quality") or {}).get("tool_use", 0) < MIN_TOOL_USE:
                rows.append({**base, "eligible": False, "why": "tool calling not reliable enough"})
                continue
            if est_input_tokens + est_out > m.get("context_window", 0) * 0.9:
                rows.append({**base, "eligible": False, "why": "context window too small"})
                continue
            rows.append({**base, "eligible": True, "entry": m, "why": ""})

        eligible = [r for r in rows if r["eligible"]]
        meets = [r for r in eligible if r["quality"] >= need]
        relaxed = False
        if not meets and eligible:
            # Nothing clears the bar (bar raised past the catalogue, or strong models
            # unavailable): use the most capable model we can reach.
            best = max(r["quality"] for r in eligible)
            meets = [r for r in eligible if r["quality"] >= best - 0.01]
            relaxed = True
        for r in rows:
            if r["eligible"] and r not in meets:
                r["eligible"] = False
                r["why"] = f"capability {r['quality']} below required {need:.1f}"

        # Reference cost of a failed turn: redoing it on the strongest candidate.
        def turn_cost(m: dict, cache_frac: float) -> float:
            e = self._entry_full(m)
            cin = int(est_input_tokens * cache_frac)
            return price(e, Usage(input_tokens=est_input_tokens - cin, output_tokens=est_out,
                                  cache_read_input_tokens=cin))

        ref = max((turn_cost(r["entry"], 0.0) for r in meets), default=0.0)
        penalty = importance * (ref + 0.01)
        for r in meets:
            m = r["entry"]
            margin = r["quality"] - need
            prior = 1 / (1 + math.exp(-(1.5 * margin + 1.2)))
            s, f = self.stats(m["id"], dim)
            p = (prior * PRIOR_WEIGHT + s) / (PRIOR_WEIGHT + s + f)
            cache_frac = 0.7 if (sticky == m["id"] and m.get("prompt_cache", True)) else 0.0
            cost = turn_cost(m, cache_frac)
            latency = est_out / max(m.get("speed_tps", 60), 1) * TIME_VALUE_PER_S
            r.update(p_success=round(p, 3), est_cost=round(cost, 5), latency_cost=round(latency, 5),
                     score=cost + (1 - p) * penalty + latency, relaxed=relaxed)
        meets.sort(key=lambda r: r["score"])
        others = [r for r in rows if r not in meets]
        return meets + others

    # ------------------------------------------------------------ completion

    def complete(self, *, system: list[dict], tools: list[dict], messages: list[dict], kind: str,
                 effort: str, routing: dict, ctx: dict) -> LLMResponse:
        """Run one turn on the best available model, falling through on failure.

        `routing` is the run's persisted routing state: {"sticky", "floor", "models_used"}.
        `ctx` identifies the run for accounting: run_id, task_id, project_id, agent, escalation.
        """
        est_in = estimate_tokens(system, tools, messages)
        escalation = float(ctx.get("escalation", 0)) + float(routing.get("floor", 0))
        tried: set[str] = set()
        last_err: Exception | None = None
        avoid = set(routing.get("avoid") or [])   # e.g. the judge prefers a model other than the author
        for _ in range(8):
            ranked = []
            if avoid:
                ranked = [r for r in self.rank(kind=kind, est_input_tokens=est_in, escalation=escalation,
                                               sticky=routing.get("sticky"), exclude=tried | avoid) if r["eligible"]]
            if not ranked:
                ranked = [r for r in self.rank(kind=kind, est_input_tokens=est_in, escalation=escalation,
                                               sticky=routing.get("sticky"), exclude=tried) if r["eligible"]]
            if not ranked:
                break
            pick = ranked[0]
            sticky = routing.get("sticky")
            if sticky and sticky not in tried:
                same = next((r for r in ranked if r["model_id"] == sticky), None)
                # Stay on the current model while it still qualifies and is not much
                # worse than the best option: keeps its prompt cache and its context.
                if same and same["score"] <= pick["score"] * 1.5 + 0.002:
                    pick = same
            m = pick["entry"]
            reason = (f"{kind}: needs {pick['dimension']}≥{pick['need']}; {m['id']} q={pick['quality']} "
                      f"p≈{pick['p_success']} est ${pick['est_cost']:.4f}"
                      + (" (sticky)" if pick["model_id"] == sticky else "")
                      + (" (bar relaxed: nothing stronger available)" if pick.get("relaxed") else "")
                      + (f" (after {', '.join(sorted(tried))} failed)" if tried else ""))
            key = self._next_key(m["provider"], m["id"])
            if key is None:
                tried.add(m["id"])
                continue
            self.recent_calls[m["id"]].append(time.monotonic())
            try:
                resp = self._client(m, key).complete(
                    system=system, tools=tools, messages=messages, effort=effort,
                    max_tokens=min(64000, m.get("max_output_tokens") or 64000),
                    user_tag=f"agent-{ctx.get('agent', 'org')}")
            except RateLimited as e:
                self._cool(f"{m['id']}|{_fp(m['provider'], key)}", e.retry_after or 20)
                self._log_call(m, ctx, kind, "rate_limited", reason, str(e))
                if not self._usable_keys(m["provider"], m["id"]):
                    tried.add(m["id"])      # otherwise another key for this model may still work
                last_err = e
                continue
            except AuthFailed as e:
                self.disabled_keys.add(_fp(m["provider"], key))
                self._log_call(m, ctx, kind, "auth_failed", reason, str(e))
                last_err = e
                continue
            except Unavailable as e:
                self._cool(m["id"], 30)
                self._log_call(m, ctx, kind, "unavailable", reason, str(e))
                tried.add(m["id"])
                last_err = e
                continue
            except ModelRejected as e:
                msg = str(e).lower()
                if not any(w in msg for w in ("context", "too long", "too many tokens", "maximum")):
                    self._cool(m["id"], 600)
                self._log_call(m, ctx, kind, "rejected", reason, str(e))
                tried.add(m["id"])
                last_err = e
                continue
            self.consecutive_failures[m["id"]] = 0
            resp.selection_reason = reason
            routing["sticky"] = m["id"]
            routing.setdefault("models_used", [])
            if m["id"] not in routing["models_used"]:
                routing["models_used"].append(m["id"])
            self._log_call(m, ctx, kind, "ok", reason, "", resp)
            return resp
        if last_err:
            raise NoModelAvailable(f"all candidate models failed; last error: {last_err}")
        raise NoModelAvailable("no model in the catalogue can serve this request right now "
                               "(check API keys and the Model Router page)")

    def flag_bad_output(self, routing: dict, model_id: str, kind: str, what: str, ctx: dict) -> None:
        """A turn came back unusable: escalate the rest of this run."""
        routing["floor"] = float(routing.get("floor", 0)) + 1
        routing["sticky"] = None
        self.record_outcome([model_id], kind, success=False, weight=0.5)
        with db.tx() as c:
            c.execute("UPDATE llm_calls SET outcome = 'bad_output', error = ? WHERE id = "
                      "(SELECT MAX(id) FROM llm_calls WHERE run_id = ? AND model_id = ?)",
                      (what[:1000], ctx.get("run_id"), model_id))
        db.audit("router", "model.escalate", project_id=ctx.get("project_id"), task_id=ctx.get("task_id"),
                 mode="system", details=f"{model_id} produced bad output ({what}); run floor now {routing['floor']}")

    def _next_key(self, provider: str, model_id: str) -> str | None:
        keys = self._usable_keys(provider, model_id)
        if not keys:
            return None
        i = self._key_cursor[provider] % len(keys)
        self._key_cursor[provider] += 1
        return keys[i]

    def _cool(self, target: str, base_s: float) -> None:
        n = self.consecutive_failures[target] = self.consecutive_failures[target] + 1
        self.cooldown_until[target] = time.monotonic() + min(base_s * (2 ** (n - 1)), 1800)

    def _log_call(self, m: dict, ctx: dict, kind: str, outcome: str, reason: str, error: str,
                  resp: LLMResponse | None = None) -> None:
        u = resp.usage if resp else Usage()
        baseline_entry = self.entry(self.baseline_model_id())
        baseline = price(self._entry_full(baseline_entry), u) if (resp and baseline_entry) else 0.0
        db.insert("llm_calls", {
            "ts": db.now(), "run_id": ctx.get("run_id"), "task_id": ctx.get("task_id"),
            "project_id": ctx.get("project_id"), "agent": ctx.get("agent"), "kind": kind,
            "model_id": m["id"], "provider": m["provider"],
            "input_tokens": u.input_tokens + u.cache_creation_input_tokens, "output_tokens": u.output_tokens,
            "cached_tokens": u.cache_read_input_tokens, "cost_usd": resp.cost_usd if resp else 0.0,
            "baseline_usd": baseline, "latency_ms": resp.latency_ms if resp else 0,
            "outcome": outcome, "reason": reason[:500], "error": error[:1000],
        })

    def baseline_model_id(self) -> str:
        """The 'always use the strongest model' comparison point for savings."""
        return max(self.models, key=lambda m: (m.get("quality") or {}).get("reasoning", 0))["id"]

    def status(self) -> list[dict]:
        out = []
        for m in self.models:
            ok, why = self.model_status(m)
            s = {d: self.stats(m["id"], d) for d in ("reasoning", "coding", "writing")}
            out.append({**{k: v for k, v in m.items()}, "available": ok, "status": why,
                        "keys": len(self.keys.get(m["provider"], [])),
                        "observed": {d: {"successes": round(v[0], 1), "failures": round(v[1], 1)} for d, v in s.items()}})
        return out


def _fp(provider: str, key: str) -> str:
    return f"key:{provider}:{key[-6:]}"


def estimate_tokens(system: list[dict], tools: list[dict], messages: list[dict]) -> int:
    chars = len(json.dumps(system)) + len(json.dumps(tools)) + len(json.dumps(messages, default=str))
    return int(chars / 3.5)


_router: Router | None = None
_router_lock = threading.Lock()


def get_router() -> Router:
    global _router
    with _router_lock:
        if _router is None:
            path = BACKEND_DIR / ("models.scripted.json" if settings.llm_mode == "scripted" else "models.json")
            _router = Router(path)
        return _router


def set_router(r: Router | None) -> None:
    global _router
    _router = r

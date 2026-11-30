"""Independent quality check for documents written by less-than-top-tier models.

Skipped (no API call) when every model that worked on the task is already
top-tier for that kind of work. Otherwise a different model than the
author grades the documents against the task's completion criteria. A judge
that fails to answer never blocks the work.
"""

import json
import logging

from . import db
from .llm import LLMError

log = logging.getLogger(__name__)

TOP_TIER = 9.0
VERDICT_TOOL = {
    "name": "submit_verdict",
    "description": "Submit your quality verdict on the documents.",
    "input_schema": {
        "type": "object",
        "properties": {
            "passes": {"type": "boolean", "description": "true if the documents meet every criterion well enough "
                                                         "for the next team to rely on them"},
            "score": {"type": "number", "description": "overall quality 0-10"},
            "issues": {"type": "array", "items": {"type": "string"},
                       "description": "specific, actionable problems; empty if it passes"},
        },
        "required": ["passes", "score", "issues"],
    },
}
SYSTEM = [{"type": "text", "text": (
    "You are a strict but fair quality reviewer in a software company. You check whether a document "
    "is complete, correct, internally consistent, specific enough to act on, and meets the task's "
    "completion criteria. Do not fail a document for style. Fail it for missing required content, vague "
    "or untestable statements where specifics are required, contradictions, or content that ignores the "
    "client's request. Respond only by calling submit_verdict.")}]


def judge_documents(task: dict, docs: list[dict], models_used: list[str], run_id: str) -> tuple[bool, list[str]]:
    from .router import get_router
    router = get_router()
    dim = router.requirements.get(task["kind"], router.requirements["other"])[0]
    qualities = [((router.entry(m) or {}).get("quality") or {}).get(dim, 0) for m in models_used]
    if qualities and min(qualities) >= TOP_TIER:
        return True, []
    p = db.q1("SELECT request FROM projects WHERE id = ?", (task["project_id"],))
    body = "\n\n".join(f"=== {d['kind']}: {d['title']} (v{d['version']}) ===\n{d['content'][:60000]}" for d in docs)
    prompt = (f"Client request:\n{p['request'][:6000]}\n\nTask: {task['title']}\n{task['description']}\n\n"
              "Completion criteria:\n" + "\n".join(f"- {c}" for c in task["completion_criteria"] or []) +
              f"\n\nDocuments to check:\n{body}")
    routing = {"avoid": list(models_used)}
    try:
        resp = router.complete(system=SYSTEM, tools=[VERDICT_TOOL], messages=[{"role": "user", "content": prompt}],
                               kind="judge", effort="medium", routing=routing,
                               ctx={"run_id": run_id, "task_id": task["id"], "project_id": task["project_id"],
                                    "agent": "judge", "escalation": 0})
    except LLMError as e:
        log.warning("judge unavailable for %s: %s", task["id"], e)
        return True, []
    call = next((b for b in resp.content if b.type == "tool_use" and b.name == "submit_verdict"), None)
    if not call or not isinstance(call.input, dict) or "passes" not in call.input:
        return True, []
    v = call.input
    issues = [str(i) for i in (v.get("issues") or [])][:10]
    db.audit("judge", "quality.check", project_id=task["project_id"], task_id=task["id"], mode="system",
             outcome="ok" if v.get("passes") else "denied",
             details=json.dumps({"model": resp.model_id, "score": v.get("score"), "issues": issues})[:3000])
    return bool(v.get("passes")), issues

"""Runs one agent on one task: the agent loop.

Each turn: check human controls (pause / terminate / cancel) and the budget →
ask the router for the best model → execute the tool calls through the
permission gate → persist the whole conversation. Because the conversation is
saved after every turn, a task paused for an approval, interrupted by a
restart, or retried after a failure continues where it stopped instead of
redoing its work.
"""

import json
import logging
import threading

from . import db, memory, tasks, workflow, workspace
from .config import settings
from .llm import LLMError, NoModelAvailable
from .roles import ORG_CHARTER, ROLE_BY_ID, roster_text
from .router import get_router
from .tools import Ctx, execute, schemas_for

log = logging.getLogger(__name__)

MAX_TOOL_RESULT_CHARS = 30_000
_terminate: set[str] = set()           # run ids the human asked to stop
_lock = threading.Lock()


def request_terminate(run_id: str) -> None:
    with _lock:
        _terminate.add(run_id)


# ---------------------------------------------------------------- prompts

def system_prompt(agent: dict) -> list[dict]:
    """Stable per agent (no timestamps or task data) so providers can cache it."""
    agents = db.q("SELECT * FROM agents ORDER BY rowid")
    role = ROLE_BY_ID.get(agent["id"], {})
    resp = "\n".join(f"- {r}" for r in agent["responsibilities"])
    text = (ORG_CHARTER.format(roster=roster_text(agents)) +
            f"\n\nYOUR ROLE: {agent['role']} ({agent['name']}), {agent['department']} department.\n"
            f"Responsibilities:\n{resp}\n\n{role.get('prompt', '')}")
    return [{"type": "text", "text": text}]


def _doc_block(d: dict, limit: int = 40_000) -> str:
    body = d["content"] if len(d["content"]) <= limit else d["content"][:limit] + "\n…[truncated; read_document for the rest]"
    return f"--- {d['kind']}: {d['title']} [{d['id']}, v{d['version']}, by {d['author']}] ---\n{body}"


def context_packet(t: dict, agent: dict, p: dict) -> str:
    """Everything the agent needs to start, so it does not have to ask for it."""
    k = t["kind"]
    parts = [f"PROJECT {p['id']}: {p['name']} for {p['client_name']} (status {p['status']}, budget ${p['budget_usd']:.2f})",
             f"Client request:\n{p['request']}"]
    clar = db.q("SELECT question, answer FROM clarifications WHERE project_id = ? AND status = 'answered'", (p["id"],))
    if clar:
        parts.append("Client's answers to clarification questions:\n" +
                     "\n".join(f"Q: {c['question']}\nA: {c['answer']}" for c in clar))
    parts.append(
        f"YOUR TASK {t['id']} ({k}, priority {t['priority']}{', milestone ' + t['milestone'] if t['milestone'] else ''}): "
        f"{t['title']}\n{t['description']}\n\nExpected deliverables: {json.dumps(t['deliverables'] or [])}\n"
        "Completion criteria:\n" + "\n".join(f"- {c}" for c in t["completion_criteria"] or []))
    if t["parent_id"]:
        par = tasks.get(t["parent_id"])
        if par:
            parts.append(f"Related task {par['id']} ({par['kind']}, {par['assignee']}, {par['status']}): {par['title']}\n"
                         f"{par['description'][:4000]}\nCompletion criteria: {json.dumps(par['completion_criteria'])}\n"
                         f"Result summary: {par['result_summary'][:4000]}\nOutputs: {json.dumps(par['outputs'])}")
    fb = [f for f in t["feedback"] or []]
    if fb:
        parts.append("NOTES FROM PREVIOUS ATTEMPTS, REVIEWS AND MANAGERS (address all of them):\n" +
                     "\n".join(f"[{f['from']}] {f['note']}" for f in fb))
        tasks.take_undelivered_feedback(t["id"])
    deps = [tasks.get(d) for d in t["depends_on"] or []]
    if deps:
        parts.append("Results of the tasks this one depends on:\n" + "\n".join(
            f"- {d['id']} {d['title']} ({d['assignee']}, {d['status']}): {d['result_summary'][:1500]}"
            for d in deps if d))
    include = {"requirements"}
    if k not in ("intake", "estimate", "evaluation", "marketing", "info_request", "capacity_review"):
        include |= {"architecture"}
    if k in ("data_model", "backend", "frontend", "bugfix", "review", "qa", "final_qa", "deployment",
             "final_arch_review"):
        include |= {"data_model"}
    if k in ("evaluation",):
        include |= {"estimate"}
    if k in ("final_approval", "delivery_verify"):
        include |= {"test_report", "architecture_review", "delivery"}
    docs = [d for kind in include for d in memory.current(p["id"], kind)]
    if docs:
        parts.append("KEY DOCUMENTS:\n" + "\n\n".join(_doc_block(d) for d in docs))
    others = [d for d in memory.listing(p["id"], include_org=False) if d["kind"] not in include]
    if others:
        parts.append("Other documents (read_document to open):\n" +
                     "\n".join(f"- {d['id']} {d['kind']}: {d['title']} (v{d['version']}, {d['author']})" for d in others))
    if k in ("intake", "planning", "architecture", "estimate"):
        lessons = memory.search(p["request"], p["id"], kind="lessons", limit=4)
        if lessons:
            parts.append("Lessons learned from earlier projects (read_document for detail):\n" +
                         "\n".join(f"- {l['id']} {l['title']}: {l['snippet']}" for l in lessons))
    if k in ("planning", "blocker_resolution", "delivery_verify", "final_approval", "conflict", "capacity_review"):
        parts.append("CURRENT TASKS:\n" + "\n".join(
            f"- {x['id']} [{x['status']}] {x['kind']} → {x['assignee']}: {x['title']} deps={x['depends_on']}"
            for x in tasks.project_tasks(p["id"]) if x["id"] != t["id"]))
    files = workspace.list_files(p["id"])
    if files and k not in ("intake", "estimate", "evaluation", "marketing"):
        listing = "\n".join(f"- {f['path']} ({f['bytes']} B)" for f in files[:300])
        parts.append(f"WORKSPACE FILES ({len(files)}):\n{listing}")
    dept = "dept:" + agent["department"]
    inbox = db.q("SELECT * FROM messages WHERE project_id = ? AND to_agent IN (?, ?, 'all') AND read = 0 "
                 "AND from_agent != ? ORDER BY ts LIMIT 20", (p["id"], agent["id"], dept, agent["id"]))
    if inbox:
        parts.append("UNREAD MESSAGES:\n" + "\n".join(
            f"[{m['id']} from {m['from_agent']}, {m['kind']}] {m['subject']}\n{m['body'][:3000]}" for m in inbox))
        with db.tx() as c:
            c.executemany("UPDATE messages SET read = 1 WHERE id = ?", [(m["id"],) for m in inbox])
    parts.append("Begin. Work through tools; finish with complete_task.")
    return "\n\n".join(parts)


def _action_detail(inp: dict) -> str:
    """The most telling argument of a tool call, for the live view."""
    for key in ("path", "command", "title", "subject", "environment", "approval_id", "task_id", "query", "verdict"):
        v = inp.get(key)
        if isinstance(v, str) and v:
            if key == "title" and inp.get("kind"):
                return f"{inp['kind']}|{v}"[:120]
            return v[:120]
    if isinstance(inp.get("questions"), list):
        return f"{len(inp['questions'])} questions"
    return ""


# ---------------------------------------------------------------- history compaction

KEEP_RECENT_TURNS = 4     # newest exchanges sent in full
COMPACT_STEP = 4          # the compaction boundary moves in steps, so cached prefixes stay valid between steps
_OLD_RESULT_CHARS = 600
_OLD_INPUT_CHARS = 300


def _trim(text: str, limit: int, note: str) -> str:
    return text if len(text) <= limit else f"{text[:limit]}\n…[{len(text) - limit} chars {note}]"


def _compact_message(msg: dict) -> dict:
    content = msg["content"]
    if isinstance(content, str):
        return {**msg, "content": _trim(content, 2000, "of older text omitted")}
    out = []
    for b in content:
        b = dict(b)
        if b.get("type") == "tool_use" and isinstance(b.get("input"), dict):
            b["input"] = {k: (_trim(v, _OLD_INPUT_CHARS, "omitted: already applied, read_file for the current version")
                              if isinstance(v, str) else v) for k, v in b["input"].items()}
        elif b.get("type") == "tool_result":
            c = b.get("content")
            if isinstance(c, str):
                b["content"] = _trim(c, _OLD_RESULT_CHARS, "of older output trimmed; re-read or re-run if needed")
            elif isinstance(c, list):
                b["content"] = [{**x, "text": _trim(x["text"], _OLD_RESULT_CHARS, "of older output trimmed")}
                                if x.get("type") == "text" and isinstance(x.get("text"), str) else x for x in c]
        elif b.get("type") == "text" and isinstance(b.get("text"), str):
            b["text"] = _trim(b["text"], 2000, "of older text omitted")
        out.append(b)
    return {**msg, "content": out}


def compact_history(messages: list[dict]) -> list[dict]:
    """What the model sees: the opening context packet and the latest turns in full,
    older turns with bulky file contents and tool output cut down. Every call keeps
    its tool_use/tool_result pairing; the full history stays persisted on the run."""
    older = len(messages) - 1 - 2 * KEEP_RECENT_TURNS
    if older <= 0:
        return messages
    boundary = 1 + (older // (2 * COMPACT_STEP)) * (2 * COMPACT_STEP)
    if boundary <= 1:
        return messages
    return [messages[0]] + [_compact_message(m) for m in messages[1:boundary]] + messages[boundary:]


# ---------------------------------------------------------------- the loop

def _save(run_id: str, **fields) -> None:
    db.update("runs", run_id, fields)


def _control_stop(t_id: str, agent_id: str, project_id: str, run_id: str) -> str | None:
    p = db.q1("SELECT status, paused FROM projects WHERE id = ?", (project_id,))
    a = db.q1("SELECT status FROM agents WHERE id = ?", (agent_id,))
    t = tasks.get(t_id)
    with _lock:
        if run_id in _terminate:
            _terminate.discard(run_id)
            return "terminated"
    if t["status"] == "cancelled" or p["status"] in ("cancelled", "rejected", "failed"):
        return "cancelled"
    if a["status"] == "terminated":
        return "terminated"
    if p["paused"] or a["status"] == "paused":
        return "paused"
    return None


def run_task(task_id: str) -> None:
    t = tasks.get(task_id)
    agent = db.q1("SELECT * FROM agents WHERE id = ?", (t["assignee"],))
    p = workflow.project(t["project_id"])
    router = get_router()

    run = db.q1("SELECT * FROM runs WHERE id = ?", (t["resume_run_id"],), keep_messages=True) \
        if t["resume_run_id"] else None
    if run and run["agent"] != agent["id"]:
        run = None                       # reassigned: start fresh for the new owner
    if run:
        run_id, messages, routing = run["id"], run["messages"], run["routing"] or {}
        turns = run["turns"]
        fresh = tasks.take_undelivered_feedback(task_id)
        note = "\n".join(f"[{f['from']}] {f['note']}" for f in fresh)
        text = "[System] Your task has resumed." + (f"\n{note}" if note else "") + "\nContinue."
        last = messages[-1]
        if last["role"] == "user" and isinstance(last["content"], list):
            last["content"].append({"type": "text", "text": text})
        else:
            messages.append({"role": "user", "content": [{"type": "text", "text": text}]})
        _save(run_id, status="running", ended_at=None, error="")
    else:
        run_id = db.next_id("R", 5)
        messages = [{"role": "user", "content": [{"type": "text", "text": context_packet(t, agent, p)}]}]
        routing, turns = {}, 0
        db.insert("runs", {"id": run_id, "task_id": task_id, "agent": agent["id"], "project_id": p["id"],
                           "status": "running", "messages": messages, "routing": routing, "started_at": db.now()})
    tasks.transition(task_id, "in_progress", agent["id"], f"run {run_id}", resume_run_id=run_id)
    db.audit(agent["id"], "run.start", project_id=p["id"], task_id=task_id, mode="system",
             details=f"{run_id}: {t['title']}" + (" (resumed)" if run else ""))

    system = system_prompt(agent)
    tool_schemas = schemas_for(agent)
    ctx = Ctx(agent=agent, task=tasks.get(task_id), project=p, run_id=run_id, routing=routing)
    nudges = refusals = 0
    totals = db.q1("SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd FROM runs "
                   "WHERE id = ?", (run_id,))

    def persist(**extra):
        _save(run_id, messages=messages, routing=routing, turns=turns, **totals, **extra)

    while turns < settings.max_turns_per_run:
        stop = _control_stop(task_id, agent["id"], p["id"], run_id)
        if stop:
            persist(status=stop, ended_at=db.now())
            if stop == "paused":
                tasks.transition(task_id, "assigned", "human", "paused; will resume", force=True)
            elif stop == "terminated" and tasks.get(task_id)["status"] != "cancelled":
                tasks.transition(task_id, "blocked", "human", "run terminated by the administrator", force=True,
                                 blocked_reason="Run terminated by the administrator")
            return
        workflow.check_project_progress(p["id"])
        if workflow.project(p["id"])["paused"]:
            continue                      # budget pause: the next control check parks the run

        t_now = tasks.get(task_id)
        _save(run_id, last_activity="thinking")       # live view: the agent is deciding its next step
        try:
            resp = router.complete(system=system, tools=tool_schemas, messages=compact_history(messages),
                                   kind=t["kind"],
                                   effort=agent["effort"], routing=routing,
                                   ctx={"run_id": run_id, "task_id": task_id, "project_id": p["id"],
                                        "agent": agent["id"], "escalation": t_now["escalation"]})
        except NoModelAvailable as e:
            # An outage (keys missing, every provider rate-limited), not a task problem:
            # retrying or asking other agents to "resolve" it only fails the same way.
            persist(status="failed", error=str(e)[:2000], ended_at=db.now())
            db.audit(agent["id"], "run.fail", project_id=p["id"], task_id=task_id, mode="system", outcome="error",
                     details=str(e)[:1000])
            workflow.models_unavailable(tasks.get(task_id), str(e))
            return
        except LLMError as e:
            persist(status="failed", error=str(e)[:2000], ended_at=db.now())
            db.audit(agent["id"], "run.fail", project_id=p["id"], task_id=task_id, mode="system", outcome="error",
                     details=str(e)[:1000])
            workflow.task_failed(tasks.get(task_id), str(e))
            return

        totals["input_tokens"] += resp.usage.input_tokens
        totals["output_tokens"] += resp.usage.output_tokens
        totals["cache_read_tokens"] += resp.usage.cache_read_input_tokens
        totals["cache_write_tokens"] += resp.usage.cache_creation_input_tokens
        totals["cost_usd"] = round(totals["cost_usd"] + resp.cost_usd, 6)
        rctx = {"run_id": run_id, "task_id": task_id, "project_id": p["id"]}

        if resp.stop_reason == "refusal":
            # Never run a refused turn's tools; try again on a different, stronger model.
            refusals += 1
            router.flag_bad_output(routing, resp.model_id, t["kind"], "refusal", rctx)
            if refusals > 2:
                persist(status="failed", error="model refused repeatedly", ended_at=db.now())
                workflow.task_failed(tasks.get(task_id), "model refused the request repeatedly")
                return
            persist(last_activity=f"{resp.model_id} declined; retrying on another model")
            continue

        assistant = [b.to_dict() for b in resp.content]
        tool_uses = [b for b in resp.content if b.type == "tool_use"]
        results: list[dict] = []

        if resp.stop_reason == "max_tokens":
            router.flag_bad_output(routing, resp.model_id, t["kind"], "output truncated at max_tokens", rctx)
            results = [{"type": "tool_result", "tool_use_id": b.id, "is_error": True,
                        "content": "Not executed: your response was cut off before this call was complete."}
                       for b in tool_uses]
            results.append({"type": "text", "text": "Your last response hit the output limit. Write large files "
                                                    "in smaller pieces (several files) and keep responses shorter."})
        elif not tool_uses:
            nudges += 1
            if nudges >= 2:
                router.flag_bad_output(routing, resp.model_id, t["kind"], "turn without tool calls", rctx)
            if nudges > 3:
                messages += [{"role": "assistant", "content": assistant}]
                persist(status="failed", error="agent stopped calling tools", ended_at=db.now())
                workflow.task_failed(tasks.get(task_id), "agent stopped working without completing the task")
                return
            results = [{"type": "text", "text": "Continue working by calling tools. When the task is done call "
                                                "complete_task; if you cannot proceed call raise_blocker."}]
        else:
            invalid = 0
            for b in tool_uses:
                ctx.task = tasks.get(task_id)
                _save(run_id, last_activity=f"tool:{b.name}:{_action_detail(b.input or {})}"[:300])
                out = execute(ctx, b.name, b.input or {})
                if out.is_error and out.text.startswith(("Invalid input", '{"INVALID_JSON"', "Tool '")):
                    invalid += 1
                text = out.text if len(out.text) <= MAX_TOOL_RESULT_CHARS else (
                    out.text[:MAX_TOOL_RESULT_CHARS] + "\n…[truncated]")
                results.append({"type": "tool_result", "tool_use_id": b.id, "content": text,
                                **({"is_error": True} if out.is_error else {})})
                if ctx.finished or ctx.stop_reason:
                    # Calls after a finishing/pausing call are not executed.
                    for rest in tool_uses[tool_uses.index(b) + 1:]:
                        results.append({"type": "tool_result", "tool_use_id": rest.id, "is_error": True,
                                        "content": "Not executed: the task finished or paused before this call."})
                    break
            if invalid and invalid == len(tool_uses):
                router.flag_bad_output(routing, resp.model_id, t["kind"], "malformed tool calls", rctx)

        messages += [{"role": "assistant", "content": assistant}, {"role": "user", "content": results}]
        turns += 1
        names = ", ".join(b.name for b in tool_uses) or "(no tool calls)"
        persist(last_activity=f"turn {turns} on {resp.model_id}: {names}"[:300])

        if tasks.get(task_id)["status"] == "cancelled":
            persist(status="cancelled", ended_at=db.now())
            return
        if ctx.finished:
            persist(status="completed", ended_at=db.now())
            db.audit(agent["id"], "run.complete", project_id=p["id"], task_id=task_id, mode="system",
                     details=f"{run_id} in {turns} turns, ${totals['cost_usd']:.4f}")
            workflow.finish(tasks.get(task_id), agent["id"], ctx.summary, ctx.deliverables)
            return
        if ctx.stop_reason:
            persist(status="waiting", ended_at=db.now())
            to = "waiting" if ctx.stop_reason.startswith("waiting") else "blocked"
            tasks.transition(task_id, to, agent["id"], ctx.stop_reason, blocked_reason=ctx.stop_reason)
            return

    persist(status="failed", error="turn limit reached", ended_at=db.now())
    workflow.task_failed(tasks.get(task_id), f"turn limit ({settings.max_turns_per_run}) reached without completion")

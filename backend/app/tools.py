"""The tools agents act through, and the permission gate in front of them.

Every call is mapped to an action (e.g. 'deploy.production'), looked up in the
calling agent's permissions, and then either executed (autonomous), turned into
an approval request whose exact payload runs only if approved (approval:ceo /
approval:human), or refused (prohibited). All three outcomes are audited.
"""

import json
from dataclasses import dataclass, field
from typing import Callable

from . import db, memory, tasks, workflow, workspace
from .config import settings
from .tasks import KIND_ASSIGNEES, TaskError
from .workspace import WorkspaceError


@dataclass
class Ctx:
    agent: dict
    task: dict
    project: dict
    run_id: str
    routing: dict = field(default_factory=dict)
    stop_reason: str = ""        # set when the run must pause (approval, client, blocker)
    finished: bool = False       # set when complete_task was accepted
    summary: str = ""
    deliverables: list = field(default_factory=list)

    @property
    def pid(self) -> str:
        return self.project["id"]


@dataclass
class Out:
    text: str
    is_error: bool = False


class ToolFail(Exception):
    pass


@dataclass
class Tool:
    name: str
    description: str
    properties: dict
    required: list[str]
    handler: Callable[[Ctx, dict], str]
    action: Callable[[Ctx, dict], str] | str

    def schema(self) -> dict:
        return {"name": self.name, "description": self.description,
                "input_schema": {"type": "object", "properties": self.properties, "required": self.required,
                                 "additionalProperties": False}}

    def action_for(self, ctx: Ctx, inp: dict) -> str:
        return self.action(ctx, inp) if callable(self.action) else self.action


REGISTRY: dict[str, Tool] = {}


def tool(name: str, description: str, properties: dict, required: list[str], action="", ):
    def deco(fn):
        REGISTRY[name] = Tool(name, description, properties, required, fn, action or name)
        return fn
    return deco


S = {"type": "string"}
SL = {"type": "array", "items": {"type": "string"}}


def validate_input(t: Tool, inp: dict) -> str | None:
    if not isinstance(inp, dict):
        return "input must be a JSON object"
    if "__invalid_json__" in inp:
        return json.dumps({"INVALID_JSON": str(inp["__invalid_json__"])[:2000]})
    for r in t.required:
        if r not in inp or inp[r] is None or inp[r] == "":
            return f"missing required field '{r}'"
    for k, v in inp.items():
        spec = t.properties.get(k)
        if spec is None:
            return f"unknown field '{k}'"
        typ = spec.get("type")
        ok = {"string": isinstance(v, str), "array": isinstance(v, list), "boolean": isinstance(v, bool),
              "integer": isinstance(v, int) and not isinstance(v, bool),
              "number": isinstance(v, (int, float)) and not isinstance(v, bool),
              "object": isinstance(v, dict)}.get(typ, True)
        if not ok:
            return f"field '{k}' must be of type {typ}"
        if "enum" in spec and v not in spec["enum"]:
            return f"field '{k}' must be one of {spec['enum']}"
    return None


# ---------------------------------------------------------------- gate

def mode_for(agent: dict, action: str) -> str:
    perms = agent["permissions"] or {}
    if action in perms:
        return perms[action]
    family = action.split(".")[0] + ".*"
    return perms.get(family, "autonomous")


def execute(ctx: Ctx, name: str, inp: dict) -> Out:
    t = REGISTRY.get(name)
    if t is None or name not in agent_tool_names(ctx.agent):
        db.audit(ctx.agent["id"], f"tool.{name}", project_id=ctx.pid, task_id=ctx.task["id"], mode="prohibited",
                 outcome="denied", details="tool not granted to this role")
        return Out(f"Tool '{name}' is not available to your role.", True)
    err = validate_input(t, inp)
    if err:
        return Out(f"Invalid input for {name}: {err}", True)
    action = t.action_for(ctx, inp)
    mode = mode_for(ctx.agent, action)
    if mode == "prohibited":
        db.audit(ctx.agent["id"], action, project_id=ctx.pid, task_id=ctx.task["id"], mode="prohibited",
                 outcome="denied", details=json.dumps(inp)[:1500])
        return Out(f"Your role is not permitted to perform '{action}'. If it is necessary, explain why with "
                   "raise_blocker or request_approval.", True)
    if mode.startswith("approval"):
        approver = mode.split(":", 1)[1] if ":" in mode else "human"
        return Out(create_approval(ctx, approver=approver, action=action, title=f"{ctx.agent['role']}: {action}",
                                   details=_describe(name, inp), payload={"tool": name, "input": inp}))
    try:
        result = t.handler(ctx, inp)
    except (ToolFail, WorkspaceError, TaskError) as e:
        db.audit(ctx.agent["id"], action, project_id=ctx.pid, task_id=ctx.task["id"], mode=mode,
                 outcome="error", details=str(e)[:1500])
        return Out(str(e), True)
    if name not in QUIET_TOOLS:
        db.audit(ctx.agent["id"], action, project_id=ctx.pid, task_id=ctx.task["id"], mode=mode,
                 details=_describe(name, inp)[:1500])
    return Out(result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str))


def execute_approved(approval: dict) -> str:
    """Run exactly the tool call that was approved, on behalf of its requester."""
    payload = approval["payload"] or {}
    if not payload.get("tool"):
        return "approved"
    agent = db.q1("SELECT * FROM agents WHERE id = ?", (approval["requested_by"],))
    task = tasks.get(approval["task_id"])
    proj = workflow.project(approval["project_id"])
    ctx = Ctx(agent=agent, task=task, project=proj, run_id=approval["run_id"] or "")
    t = REGISTRY[payload["tool"]]
    try:
        out = t.handler(ctx, payload["input"])
        res = out if isinstance(out, str) else json.dumps(out, default=str)
        db.audit(agent["id"], t.action_for(ctx, payload["input"]), project_id=proj["id"], task_id=task["id"],
                 mode="approved", details=f"{approval['id']}: {res[:1200]}")
        return res
    except (ToolFail, WorkspaceError, TaskError) as e:
        db.audit(agent["id"], payload["tool"], project_id=proj["id"], task_id=task["id"], mode="approved",
                 outcome="error", details=str(e))
        return f"ERROR executing the approved action: {e}"


def create_approval(ctx: Ctx, *, approver: str, action: str, title: str, details: str, payload: dict) -> str:
    aid = db.next_id("A")
    db.insert("approvals", {"id": aid, "project_id": ctx.pid, "task_id": ctx.task["id"], "run_id": ctx.run_id,
                            "requested_by": ctx.agent["id"], "approver": approver, "action": action,
                            "title": title[:300], "details": details[:8000], "payload": payload, "ts": db.now()})
    db.audit(ctx.agent["id"], action, project_id=ctx.pid, task_id=ctx.task["id"], mode=f"approval:{approver}",
             outcome="pending", details=f"{aid}: {details[:1000]}")
    if approver == "ceo":
        tasks.create(project_id=ctx.pid, kind="approval_review", assignee="ceo", created_by=ctx.agent["id"],
                     priority="high", parent_id=ctx.task["id"], milestone=ctx.task["milestone"],
                     title=f"Decide approval {aid}: {title}"[:200],
                     description=f"{ctx.agent['role']} requests approval for '{action}'.\n\n{details}\n\n"
                                 f"Decide with decide_approval (approval_id {aid}).",
                     deliverables=[], completion_criteria=[f"{aid} decided"])
    else:
        workflow.notify(ctx.pid, ctx.agent["id"], "human", f"Approval needed: {title}", details,
                        kind="approval_request", task_id=ctx.task["id"])
    ctx.stop_reason = f"awaiting approval {aid} ({approver})"
    return (f"Approval {aid} requested from the {'CEO' if approver == 'ceo' else 'human administrator'}. "
            "This task pauses until it is decided; if approved, the action is executed exactly as requested and "
            "you will be told the result. End your turn now.")


def _describe(name: str, inp: dict) -> str:
    short = {k: (v[:300] + "…" if isinstance(v, str) and len(v) > 300 else v) for k, v in inp.items()}
    return f"{name} {json.dumps(short, ensure_ascii=False, default=str)}"


QUIET_TOOLS = {"search_memory", "read_document", "list_documents", "read_inbox", "list_tasks", "get_task",
               "list_files", "read_file", "cost_report", "workload_report"}


def agent_tool_names(agent: dict) -> list[str]:
    from .roles import COMMON_TOOLS
    return list(dict.fromkeys(COMMON_TOOLS + (agent["tools"] or [])))


def schemas_for(agent: dict) -> list[dict]:
    return [REGISTRY[n].schema() for n in agent_tool_names(agent) if n in REGISTRY]


# ================================================================ memory

@tool("search_memory", "Full-text search over organisational memory: this project's documents plus "
      "organisation-wide knowledge such as lessons learned from earlier projects.",
      {"query": S, "kind": {"type": "string", "description": "optional document kind filter"}}, ["query"])
def _search(ctx: Ctx, inp: dict):
    hits = memory.search(inp["query"], ctx.pid, kind=inp.get("kind"))
    return hits or "No matching documents."


@tool("read_document", "Read a document by id.", {"doc_id": S}, ["doc_id"])
def _read_doc(ctx: Ctx, inp: dict):
    d = memory.get(inp["doc_id"])
    if not d or (d["project_id"] not in (None, ctx.pid) and d["kind"] not in ("lessons", "client_info")):
        raise ToolFail(f"No document {inp['doc_id']} in this project.")
    return f"[{d['id']}] {d['kind']} · {d['title']} · v{d['version']} · {d['status']} · by {d['author']}\n\n{d['content']}"


@tool("list_documents", "List this project's current documents (and organisation-wide ones).",
      {"kind": {"type": "string", "description": "optional kind filter"}}, [])
def _list_docs(ctx: Ctx, inp: dict):
    return memory.listing(ctx.pid, inp.get("kind")) or "No documents yet."


def _doc_action(ctx: Ctx, inp: dict) -> str:
    kind, aid, tk = inp["kind"], ctx.agent["id"], ctx.task["kind"]
    if kind == "requirements":
        return "document.write" if (aid == "pm" and tk == "intake") else "requirements.change"
    if kind == "architecture":
        existing = [d for d in memory.current(ctx.pid, "architecture") if d["task_id"] != ctx.task["id"]]
        return "document.write" if (aid == "architect" and tk == "architecture" and not existing) \
            else "architecture.change"
    return "document.write"


@tool("write_document", "Create or revise a document in organisational memory. Writing a document with the "
      "same kind and title creates a new version. Use Markdown. Common kinds: requirements, architecture, "
      "data_model, plan, estimate, test_plan, test_report, deployment_plan, marketing, delivery, lessons, "
      "architecture_review, report, note.",
      {"kind": S, "title": S, "content": S,
       "scope": {"type": "string", "enum": ["project", "organisation"],
                 "description": "'organisation' for knowledge reusable by future projects (lessons learned)"}},
      ["kind", "title", "content"], action=_doc_action)
def _write_doc(ctx: Ctx, inp: dict):
    kind = inp["kind"].strip().lower().replace(" ", "_")
    scope = inp.get("scope") or ("organisation" if kind == "lessons" else "project")
    d = memory.write(project_id=ctx.pid, kind=kind, title=inp["title"], content=inp["content"],
                     author=ctx.agent["id"], task_id=ctx.task["id"], scope=scope)
    return f"Saved {d['id']} ({kind} '{d['title']}' v{d['version']})."


# ================================================================ communication

@tool("send_message", "Send a message to another agent ('pm', 'backend' ...), a department ('dept:Development'), "
      "or the human administrator ('human'). kind 'request_info' creates a task for the recipient to answer; set "
      "wait=true to pause your task until the answer arrives.",
      {"to": S, "subject": S, "body": S,
       "kind": {"type": "string", "enum": ["message", "request_info", "report"]},
       "wait": {"type": "boolean"}}, ["to", "subject", "body"], action="message.send")
def _send(ctx: Ctx, inp: dict):
    to, kind = inp["to"].strip(), inp.get("kind") or "message"
    agents = {a["id"] for a in db.q("SELECT id FROM agents")}
    if to not in agents and to != "human" and not to.startswith("dept:"):
        raise ToolFail(f"Unknown recipient '{to}'. Use an agent id ({', '.join(sorted(agents))}), "
                       "'dept:<Department>' or 'human'.")
    mid = workflow.notify(ctx.pid, ctx.agent["id"], to, inp["subject"], inp["body"], kind=kind,
                          task_id=ctx.task["id"])
    if kind != "request_info" or to not in agents:
        return f"Message {mid} sent to {to}."
    if ctx.task["kind"] == "info_request":
        return f"Message {mid} sent. (An information request cannot spawn another; the recipient will see it.)"
    n = db.scalar("SELECT COUNT(*) FROM tasks WHERE project_id = ? AND kind = 'info_request'", (ctx.pid,))
    if n >= settings.max_info_requests_per_project:
        return f"Message {mid} sent, but the project's information-request limit is reached, so no task was created."
    t = tasks.create(project_id=ctx.pid, kind="info_request", assignee=to, created_by=ctx.agent["id"],
                     parent_id=ctx.task["id"], priority=ctx.task["priority"], milestone=ctx.task["milestone"],
                     title=f"Answer {ctx.agent['id']}: {inp['subject']}"[:200],
                     description=f"{ctx.agent['role']} asks (for task {ctx.task['id']}):\n\n{inp['body']}\n\n"
                                 "Answer from the project's records and your expertise. Your complete_task summary "
                                 "is sent back as the answer.",
                     deliverables=[], completion_criteria=["The question is answered"])
    if inp.get("wait"):
        deps = list(dict.fromkeys((ctx.task["depends_on"] or []) + [t["id"]]))
        db.update("tasks", ctx.task["id"], {"depends_on": deps})
        ctx.stop_reason = f"waiting for answer {t['id']}"
        return f"Request {t['id']} created for {to}. Your task waits for the answer; end your turn now."
    return f"Request {t['id']} created for {to}; the answer will arrive in your messages."


@tool("read_inbox", "Read unread messages addressed to you or your department in this project.", {}, [])
def _inbox(ctx: Ctx, inp: dict):
    dept = "dept:" + ctx.agent["department"]
    msgs = db.q("SELECT * FROM messages WHERE project_id = ? AND to_agent IN (?, ?, 'all') AND read = 0 "
                "AND from_agent != ? ORDER BY ts", (ctx.pid, ctx.agent["id"], dept, ctx.agent["id"]))
    with db.tx() as c:
        c.executemany("UPDATE messages SET read = 1 WHERE id = ?", [(m["id"],) for m in msgs])
    return [{k: m[k] for k in ("id", "from_agent", "kind", "subject", "body", "task_id", "ts")} for m in msgs] \
        or "No unread messages."


@tool("record_decision", "Record a decision you made within your authority, with its rationale.",
      {"title": S, "decision": S, "rationale": S}, ["title", "decision", "rationale"], action="decision.record")
def _decision(ctx: Ctx, inp: dict):
    did = db.next_id("D")
    db.insert("decisions", {"id": did, "project_id": ctx.pid, "task_id": ctx.task["id"], "agent": ctx.agent["id"],
                            "title": inp["title"][:300], "decision": inp["decision"], "rationale": inp["rationale"],
                            "mode": "autonomous", "ts": db.now()})
    return f"Decision {did} recorded."


@tool("raise_blocker", "Stop work on your task because you cannot proceed. The Project Manager (or the CEO) is "
      "assigned to resolve it and your task resumes with their answer.",
      {"reason": S, "needed": {"type": "string", "description": "what would unblock you"}}, ["reason"],
      action="task.block")
def _blocker(ctx: Ctx, inp: dict):
    reason = inp["reason"] + (f"\nNeeded: {inp['needed']}" if inp.get("needed") else "")
    workflow.escalate_to_pm({**ctx.task}, reason)
    ctx.stop_reason = "blocked: " + inp["reason"][:200]
    return "Blocker raised. Your task is paused until it is resolved. End your turn now."


@tool("raise_conflict", "Escalate a disagreement with another agent's decision or work to the CEO for resolution.",
      {"title": S, "description": S, "parties": SL}, ["title", "description", "parties"], action="conflict.raise")
def _conflict(ctx: Ctx, inp: dict):
    t = tasks.create(project_id=ctx.pid, kind="conflict", assignee="ceo", created_by=ctx.agent["id"],
                     priority="high", parent_id=ctx.task["id"], milestone=ctx.task["milestone"],
                     title=f"Resolve conflict: {inp['title']}"[:200],
                     description=f"Raised by {ctx.agent['role']} during {ctx.task['id']}. Parties: "
                                 f"{', '.join(inp['parties'])}.\n\n{inp['description']}\n\nHear the positions, "
                                 "decide, record the decision, and message the parties.",
                     deliverables=[], completion_criteria=["Decision recorded", "Parties informed"])
    workflow.notify(ctx.pid, ctx.agent["id"], "human", f"Conflict raised: {inp['title']}", inp["description"],
                    kind="escalation", task_id=ctx.task["id"])
    return f"Conflict escalated to the CEO as {t['id']}. Continue with work the conflict does not affect."


@tool("request_approval", "Ask for approval of something outside your authority that no other tool covers. "
      "Your task pauses until it is decided.",
      {"title": S, "details": S, "approver": {"type": "string", "enum": ["ceo", "human"]}},
      ["title", "details"], action="approval.request")
def _req_approval(ctx: Ctx, inp: dict):
    return create_approval(ctx, approver=inp.get("approver") or "human", action="approval.request",
                           title=inp["title"], details=inp["details"], payload={})


# ================================================================ tasks

def _task_brief(t: dict) -> dict:
    return {k: t[k] for k in ("id", "title", "kind", "assignee", "status", "priority", "milestone", "depends_on",
                              "blocked_reason")}


@tool("list_tasks", "List this project's tasks, optionally filtered by status or assignee.",
      {"status": S, "assignee": S}, [])
def _list_tasks(ctx: Ctx, inp: dict):
    ts = tasks.project_tasks(ctx.pid)
    if inp.get("status"):
        ts = [t for t in ts if t["status"] == inp["status"]]
    if inp.get("assignee"):
        ts = [t for t in ts if t["assignee"] == inp["assignee"]]
    return [_task_brief(t) for t in ts] or "No tasks match."


@tool("get_task", "Full details of a task: description, deliverables, criteria, result, feedback and history.",
      {"task_id": S}, ["task_id"])
def _get_task(ctx: Ctx, inp: dict):
    t = tasks.get(inp["task_id"])
    if not t or t["project_id"] != ctx.pid:
        raise ToolFail(f"No task {inp['task_id']} in this project.")
    hist = db.q("SELECT ts, actor, from_status, to_status, note FROM task_events WHERE task_id = ? "
                "ORDER BY id DESC LIMIT 12", (t["id"],))
    keep = {k: t[k] for k in ("id", "title", "kind", "description", "assignee", "status", "priority", "milestone",
                              "depends_on", "deliverables", "completion_criteria", "parent_id", "result_summary",
                              "outputs", "blocked_reason", "review_cycles", "attempts")}
    keep["feedback"] = [f["note"] for f in (t["feedback"] or [])][-5:]
    keep["history"] = hist
    return keep


TASK_PROPS = {
    "title": S, "description": S,
    "kind": {"type": "string", "enum": sorted(tasks.PLAN_KINDS | {"bugfix", "capacity_review"})},
    "assignee": S, "priority": {"type": "string", "enum": ["critical", "high", "medium", "low"]},
    "depends_on": {**SL, "description": "ids of tasks that must complete first"},
    "deliverables": {**SL, "description": "'doc:<kind>' or 'file:<path>' (or 'file:<dir>/') entries are checked "
                                          "automatically; other text is informational"},
    "completion_criteria": {**SL, "description": "measurable conditions for acceptance"},
    "milestone": S,
}


@tool("create_task", "Create a task in this project and assign it.", TASK_PROPS,
      ["title", "description", "kind", "assignee", "deliverables", "completion_criteria"], action="task.create")
def _create_task(ctx: Ctx, inp: dict):
    allowed = KIND_ASSIGNEES.get(inp["kind"])
    if not db.q1("SELECT id FROM agents WHERE id = ?", (inp["assignee"],)):
        raise ToolFail(f"Unknown agent '{inp['assignee']}'.")
    if allowed and inp["assignee"] not in allowed:
        raise ToolFail(f"A '{inp['kind']}' task must be assigned to one of: {', '.join(sorted(allowed))}.")
    for d in inp.get("depends_on") or []:
        dt = tasks.get(d)
        if not dt or dt["project_id"] != ctx.pid:
            raise ToolFail(f"Dependency {d} is not a task in this project.")
    t = tasks.create(project_id=ctx.pid, created_by=ctx.agent["id"], **{
        k: inp.get(k) for k in ("title", "description", "kind", "assignee", "depends_on", "deliverables",
                                "completion_criteria")}, priority=inp.get("priority") or "medium",
        milestone=inp.get("milestone") or "")
    return f"Created {t['id']} ({t['kind']}) for {t['assignee']}."


@tool("update_task", "Change a task: reassign it, change its priority or dependencies, put a blocked/failed task "
      "back to 'assigned' with a note for its owner, or cancel it.",
      {"task_id": S, "assignee": S, "priority": {"type": "string", "enum": ["critical", "high", "medium", "low"]},
       "status": {"type": "string", "enum": ["assigned", "cancelled"]}, "add_depends_on": SL, "note": S},
      ["task_id"], action="task.update")
def _update_task(ctx: Ctx, inp: dict):
    t = tasks.get(inp["task_id"])
    if not t or t["project_id"] != ctx.pid:
        raise ToolFail(f"No task {inp['task_id']} in this project.")
    if t["id"] == ctx.task["id"]:
        raise ToolFail("You cannot update the task you are running; use complete_task or raise_blocker.")
    changes, aid = [], ctx.agent["id"]
    if inp.get("assignee") and inp["assignee"] != t["assignee"]:
        allowed = KIND_ASSIGNEES.get(t["kind"])
        if allowed and inp["assignee"] not in allowed:
            raise ToolFail(f"A '{t['kind']}' task can only go to: {', '.join(sorted(allowed))}.")
        if t["status"] == "in_progress":
            raise ToolFail("The task is running; wait for it to stop before reassigning.")
        db.update("tasks", t["id"], {"assignee": inp["assignee"], "resume_run_id": None})
        tasks.event(t["id"], aid, t["status"], t["status"], f"reassigned {t['assignee']} → {inp['assignee']}")
        changes.append(f"reassigned to {inp['assignee']}")
    if inp.get("priority"):
        db.update("tasks", t["id"], {"priority": inp["priority"]})
        changes.append(f"priority {inp['priority']}")
    if inp.get("add_depends_on"):
        deps = list(dict.fromkeys((t["depends_on"] or []) + inp["add_depends_on"]))
        db.update("tasks", t["id"], {"depends_on": deps})
        if tasks.has_cycle(ctx.pid):
            db.update("tasks", t["id"], {"depends_on": t["depends_on"]})
            raise ToolFail("That dependency would create a cycle.")
        changes.append("dependencies updated")
    if inp.get("note"):
        tasks.add_feedback(t["id"], aid, inp["note"])
        changes.append("note added")
    if inp.get("status") == "cancelled":
        tasks.transition(t["id"], "cancelled", aid, inp.get("note", ""))
        changes.append("cancelled")
    elif inp.get("status") == "assigned":
        if t["status"] in ("blocked", "failed", "waiting", "created"):
            tasks.transition(t["id"], "assigned", aid, inp.get("note", "")[:300])
            changes.append("set to assigned")
        else:
            changes.append(f"status left as {t['status']}")
    return f"{t['id']}: " + (", ".join(changes) or "no changes")


@tool("complete_task", "Finish your task. Lists the deliverables you produced; they are checked against the "
      "task's expected deliverables and stage rules. If the check reports problems, fix them and call again.",
      {"summary": {"type": "string", "description": "what you did, results, and anything the next person needs"},
       "deliverables": SL}, ["summary"], action="task.complete")
def _complete(ctx: Ctx, inp: dict):
    t = tasks.get(ctx.task["id"])
    errors = workflow.validate_completion(t, ctx.agent["id"])
    if not errors:
        errors = workflow.judge_if_needed(t, ctx.run_id, ctx.routing)
    if errors:
        raise ToolFail("Not accepted yet:\n" + "\n".join(f"- {e}" for e in errors))
    ctx.finished = True
    ctx.summary = inp["summary"]
    ctx.deliverables = inp.get("deliverables") or []
    return "Accepted. Your task is complete; end your turn."


# ================================================================ workspace

@tool("list_files", "List files in the project workspace.", {"prefix": S}, [])
def _list_files(ctx: Ctx, inp: dict):
    return workspace.list_files(ctx.pid, inp.get("prefix") or "") or "The workspace is empty."


@tool("read_file", "Read a file from the project workspace.", {"path": S}, ["path"])
def _read_file(ctx: Ctx, inp: dict):
    return workspace.read_file(ctx.pid, inp["path"])


@tool("write_file", "Create or overwrite a file in the project workspace with its complete contents.",
      {"path": S, "content": S}, ["path", "content"], action="file.write")
def _write_file(ctx: Ctx, inp: dict):
    r = workspace.write_file(ctx.pid, inp["path"], inp["content"])
    return f"{'Created' if r['created'] else 'Updated'} {r['path']} ({r['bytes']} bytes)."


@tool("delete_file", "Delete a file from the project workspace.", {"path": S}, ["path"], action="file.write")
def _delete_file(ctx: Ctx, inp: dict):
    workspace.delete_file(ctx.pid, inp["path"])
    return f"Deleted {inp['path']}."


@tool("run_command", "Run one allowlisted command in the workspace (tests, compile checks, scripts): e.g. "
      "'python -m pytest -q', 'python -m py_compile app/main.py', 'node --test', 'ls -R'. No shell operators.",
      {"command": S, "cwd": {"type": "string", "description": "subdirectory to run in"}}, ["command"],
      action="command.run")
def _run(ctx: Ctx, inp: dict):
    r = workspace.run_command(ctx.pid, inp["command"], inp.get("cwd") or "")
    return f"exit code {r['exit_code']}\n{r['output']}"


# ================================================================ role-specific

@tool("ask_client", "Ask the client clarifying questions (all at once). The task pauses until they answer.",
      {"questions": SL}, ["questions"], action="client.ask")
def _ask_client(ctx: Ctx, inp: dict):
    rounds = db.scalar("SELECT COUNT(DISTINCT ts) FROM clarifications WHERE project_id = ?", (ctx.pid,)) or 0
    if rounds >= 2:
        raise ToolFail("The client has already been asked twice. Proceed with documented assumptions.")
    ts = db.now()
    for q in inp["questions"][:15]:
        db.insert("clarifications", {"id": db.next_id("Q"), "project_id": ctx.pid, "task_id": ctx.task["id"],
                                     "question": q, "ts": ts})
    workflow.set_project(ctx.pid, ctx.agent["id"], status="awaiting_client")
    workflow.notify(ctx.pid, ctx.agent["id"], "human", f"Client clarification needed for {ctx.project['name']}",
                    "\n".join(f"- {q}" for q in inp["questions"]), kind="clarification", task_id=ctx.task["id"])
    ctx.stop_reason = "awaiting client answers"
    return "Questions sent to the client. Your task pauses until they answer. End your turn now."


@tool("decide_project", "CEO decision on whether the organisation undertakes the project.",
      {"decision": {"type": "string", "enum": ["approve", "reject"]}, "rationale": S, "departments": SL},
      ["decision", "rationale"], action="project.decide")
def _decide_project(ctx: Ctx, inp: dict):
    if ctx.task["kind"] != "evaluation":
        raise ToolFail("decide_project is only used in the executive evaluation task.")
    approve = inp["decision"] == "approve"
    did = db.next_id("D")
    db.insert("decisions", {"id": did, "project_id": ctx.pid, "task_id": ctx.task["id"], "agent": "ceo",
                            "title": f"Project {'approved' if approve else 'rejected'}",
                            "decision": inp["decision"] + (f" · departments: {', '.join(inp.get('departments') or [])}"
                                                           if inp.get("departments") else ""),
                            "rationale": inp["rationale"], "mode": "autonomous", "ts": db.now()})
    workflow.set_project(ctx.pid, "ceo", status="planning" if approve else "rejected",
                         summary="" if approve else inp["rationale"][:2000])
    workflow.notify(ctx.pid, "ceo", "human", f"Project {ctx.pid} {'approved' if approve else 'rejected'}",
                    inp["rationale"], kind="decision", task_id=ctx.task["id"])
    return f"Project {'approved for planning' if approve else 'rejected'} ({did})."


@tool("decide_approval", "CEO decision on an approval request escalated to the CEO.",
      {"approval_id": S, "decision": {"type": "string", "enum": ["approve", "reject"]}, "note": S},
      ["approval_id", "decision", "note"], action="approval.decide")
def _decide_approval(ctx: Ctx, inp: dict):
    a = db.q1("SELECT * FROM approvals WHERE id = ?", (inp["approval_id"],))
    if not a or a["approver"] != "ceo":
        raise ToolFail(f"{inp['approval_id']} is not an approval request addressed to the CEO.")
    if a["status"] != "pending":
        return f"{a['id']} was already {a['status']}."
    from .control import decide_approval
    return decide_approval(a["id"], inp["decision"] == "approve", "ceo", inp["note"])


@tool("approve_delivery", "CEO final approval (or rejection) of the project deliverable.",
      {"decision": {"type": "string", "enum": ["approve", "reject"]}, "notes": S}, ["decision", "notes"],
      action="delivery.approve")
def _approve_delivery(ctx: Ctx, inp: dict):
    if ctx.task["kind"] != "final_approval":
        raise ToolFail("approve_delivery is only used in the final approval task.")
    approve = inp["decision"] == "approve"
    db.insert("decisions", {"id": db.next_id("D"), "project_id": ctx.pid, "task_id": ctx.task["id"],
                            "agent": "ceo", "title": f"Delivery {'approved' if approve else 'rejected'}",
                            "decision": inp["decision"], "rationale": inp["notes"], "mode": "autonomous",
                            "ts": db.now()})
    if approve:
        workflow.set_project(ctx.pid, "ceo", status="delivered", delivered_at=db.now(), summary=inp["notes"][:2000])
        return "Delivery approved; the project is delivered. Complete your task."
    rejections = db.scalar("SELECT COUNT(*) FROM decisions WHERE project_id = ? AND title = 'Delivery rejected'",
                           (ctx.pid,))
    fix = tasks.create(project_id=ctx.pid, kind="blocker_resolution", assignee="pm", created_by="ceo",
                       parent_id=ctx.task["id"], priority="critical", milestone="M6 Delivery",
                       title="Address the CEO's delivery rejection",
                       description=f"The CEO rejected the delivery:\n{inp['notes']}\n\nCreate and track the tasks "
                                   "needed to close these gaps, update the delivery report, then complete this task.",
                       deliverables=["doc:delivery"], completion_criteria=["Every gap the CEO listed is addressed"])
    deps = list(dict.fromkeys((ctx.task["depends_on"] or []) + [fix["id"]]))
    db.update("tasks", ctx.task["id"], {"depends_on": deps})
    if rejections >= 2:
        workflow.notify(ctx.pid, "ceo", "human", f"Delivery of {ctx.pid} rejected {rejections} times", inp["notes"],
                        kind="escalation", task_id=ctx.task["id"])
    ctx.stop_reason = f"waiting for {fix['id']}"
    return f"Delivery rejected; {fix['id']} assigned to the PM. This task resumes when it is done. End your turn."


@tool("review_work", "Code reviewer verdict on the task under review.",
      {"verdict": {"type": "string", "enum": ["approve", "request_changes"]}, "summary": S, "issues": SL},
      ["verdict", "summary"], action="review.verdict")
def _review(ctx: Ctx, inp: dict):
    if ctx.task["kind"] != "review":
        raise ToolFail("review_work is only used in a code review task.")
    parent = tasks.get(ctx.task["parent_id"])
    if parent["status"] != "under_review":
        return f"{parent['id']} is no longer under review (status {parent['status']})."
    if inp["verdict"] == "request_changes" and not inp.get("issues"):
        raise ToolFail("List the concrete issues to fix when requesting changes.")
    return workflow.review_verdict(ctx.task, ctx.agent["id"], inp["verdict"], inp["summary"], inp.get("issues") or [])


@tool("report_defect", "QA: report a defect to the developer responsible. Creates a bug-fix task for them.",
      {"title": S, "assignee": {"type": "string", "enum": ["backend", "frontend", "dba", "devops"]},
       "severity": {"type": "string", "enum": ["critical", "high", "medium", "low"]},
       "steps_to_reproduce": S, "expected": S, "actual": S},
      ["title", "assignee", "severity", "steps_to_reproduce", "expected", "actual"], action="defect.report")
def _defect(ctx: Ctx, inp: dict):
    if ctx.task["kind"] not in ("qa", "final_qa"):
        raise ToolFail("Defects are reported from QA tasks.")
    details = (f"Steps to reproduce:\n{inp['steps_to_reproduce']}\n\nExpected:\n{inp['expected']}\n\n"
               f"Actual:\n{inp['actual']}")
    bug = workflow.report_defect(ctx.task, title=inp["title"], assignee=inp["assignee"], severity=inp["severity"],
                                 details=details)
    return f"Defect {bug['id']} assigned to {inp['assignee']}."


def _deploy_action(ctx: Ctx, inp: dict) -> str:
    return f"deploy.{inp.get('environment', 'staging')}"


@tool("deploy", "Release the current workspace to an environment: packages it, installs it, runs the smoke "
      "command from deploy.json, and rolls back automatically if unhealthy.",
      {"environment": {"type": "string", "enum": ["staging", "production"]}, "version": S, "notes": S},
      ["environment", "version"], action=_deploy_action)
def _deploy(ctx: Ctx, inp: dict):
    env = inp["environment"]
    if env == "production":
        st = db.q1("SELECT * FROM deployments WHERE project_id = ? AND environment = 'staging' AND version = ? "
                   "AND status = 'healthy'", (ctx.pid, inp["version"]))
        if not st:
            raise ToolFail(f"Version {inp['version']} has no healthy staging deployment; deploy it to staging first.")
    r = workspace.deploy(ctx.pid, env, inp["version"])
    status = "healthy" if r["healthy"] else ("rolled_back" if r.get("rolled_back") else "unhealthy")
    did = db.next_id("DEP")
    db.insert("deployments", {"id": did, "project_id": ctx.pid, "environment": env, "version": inp["version"],
                              "status": status, "path": r["path"], "health": r["detail"],
                              "deployed_by": ctx.agent["id"], "ts": db.now()})
    memory.write(project_id=ctx.pid, kind="deployment_record", title=f"{env} {inp['version']}",
                 content=f"Deployment {did}: {status}\n{r['detail']}\nRelease: {r['release']}\n"
                         f"Notes: {inp.get('notes', '')}\n\n```\n{r.get('output', '')[-3000:]}\n```",
                 author=ctx.agent["id"], task_id=ctx.task["id"])
    workflow.notify(ctx.pid, ctx.agent["id"], "pm", f"Deployment {did} to {env}: {status}", r["detail"],
                    kind="report", task_id=ctx.task["id"])
    return {"deployment": did, "status": status, "detail": r["detail"], "output": r.get("output", "")[-4000:]}


@tool("check_health", "Run the smoke check against what is deployed in an environment.",
      {"environment": {"type": "string", "enum": ["staging", "production"]}}, ["environment"], action="health.check")
def _health(ctx: Ctx, inp: dict):
    return workspace.health_check(ctx.pid, inp["environment"])


@tool("cost_report", "Actual AI spend: per project, per agent and per model, with budgets.",
      {"project_id": S}, [])
def _cost(ctx: Ctx, inp: dict):
    pid = inp.get("project_id") or ctx.pid
    by_agent = db.q("SELECT agent, ROUND(SUM(cost_usd),4) AS usd, COUNT(*) AS calls FROM llm_calls "
                    "WHERE project_id = ? GROUP BY agent ORDER BY usd DESC", (pid,))
    by_model = db.q("SELECT model_id, ROUND(SUM(cost_usd),4) AS usd, COUNT(*) AS calls FROM llm_calls "
                    "WHERE project_id = ? GROUP BY model_id ORDER BY usd DESC", (pid,))
    projects = db.q("SELECT p.id, p.name, p.status, p.budget_usd, ROUND(COALESCE(SUM(c.cost_usd),0),4) AS spent, "
                    "COUNT(DISTINCT t.id) AS tasks FROM projects p LEFT JOIN llm_calls c ON c.project_id = p.id "
                    "LEFT JOIN tasks t ON t.project_id = p.id GROUP BY p.id")
    return {"project": pid, "by_agent": by_agent, "by_model": by_model, "all_projects": projects}


@tool("workload_report", "Each agent's open, running, completed and failed tasks, and cost.", {}, [])
def _workload(ctx: Ctx, inp: dict):
    from .control import workloads
    return workloads()

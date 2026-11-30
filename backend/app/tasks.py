"""Tasks and their lifecycle.

Main path:  created → assigned → in_progress → under_review → approved → completed
Side states: waiting (on defects / dependencies added mid-task), blocked (needs a
decision, an approval, the client, or a human), failed (retries exhausted),
cancelled. Every transition is written to task_events (execution history).
"""

from . import db

TRANSITIONS = {
    "created": {"assigned", "cancelled"},
    "assigned": {"in_progress", "blocked", "cancelled", "assigned"},
    "in_progress": {"under_review", "completed", "waiting", "blocked", "failed", "assigned", "cancelled"},
    "under_review": {"approved", "assigned", "blocked", "cancelled"},
    "approved": {"completed"},
    "waiting": {"assigned", "blocked", "cancelled"},
    "blocked": {"assigned", "cancelled", "failed"},
    "failed": {"assigned", "cancelled"},
    "completed": {"assigned"},
    "cancelled": {"assigned"},
}
OPEN_STATUSES = ("created", "assigned", "in_progress", "under_review", "approved", "waiting", "blocked")
DONE_STATUSES = ("completed", "cancelled")

# Which agents may own which kind of task. The PM's plan is validated against it.
KIND_ASSIGNEES = {
    "intake": {"pm"}, "estimate": {"finance"}, "evaluation": {"ceo"}, "planning": {"pm"},
    "architecture": {"architect"}, "data_model": {"dba"},
    "backend": {"backend", "dba"}, "frontend": {"frontend"}, "bugfix": {"backend", "frontend", "dba", "devops"},
    "review": {"reviewer"}, "qa": {"qa"}, "deployment": {"devops"}, "marketing": {"marketing"},
    "delivery_verify": {"pm"}, "final_qa": {"qa"}, "final_arch_review": {"architect"},
    "final_approval": {"ceo"}, "conflict": {"ceo"}, "blocker_resolution": {"pm", "ceo"},
    "info_request": None, "approval_review": {"ceo"}, "capacity_review": {"hr"}, "other": None,
}
PLAN_KINDS = {"architecture", "data_model", "backend", "frontend", "qa", "deployment", "marketing", "other"}
REVIEWED_KINDS = {"data_model", "backend", "frontend", "bugfix"}


class TaskError(Exception):
    pass


def get(task_id: str) -> dict | None:
    return db.q1("SELECT * FROM tasks WHERE id = ?", (task_id,))


def create(*, project_id: str, title: str, description: str, kind: str, assignee: str | None,
           created_by: str, priority: str = "medium", depends_on: list[str] | None = None,
           deliverables: list[str] | None = None, completion_criteria: list[str] | None = None,
           milestone: str = "", parent_id: str | None = None) -> dict:
    from .config import settings
    if (db.scalar("SELECT COUNT(*) FROM tasks WHERE project_id = ?", (project_id,)) or 0) >= settings.max_tasks_per_project:
        raise TaskError(f"Project {project_id} reached the limit of {settings.max_tasks_per_project} tasks")
    tid = db.next_id("T")
    ts = db.now()
    status = "assigned" if assignee else "created"
    db.insert("tasks", {
        "id": tid, "project_id": project_id, "title": title, "description": description, "kind": kind,
        "assignee": assignee, "priority": priority, "status": status, "depends_on": depends_on or [],
        "deliverables": deliverables or [], "completion_criteria": completion_criteria or [],
        "milestone": milestone, "parent_id": parent_id, "created_by": created_by,
        "created_at": ts, "updated_at": ts,
    })
    event(tid, created_by, None, "created", f"{kind}: {title}")
    if assignee:
        event(tid, created_by, "created", "assigned", f"assigned to {assignee}")
    return get(tid)


def event(task_id: str, actor: str, from_status: str | None, to_status: str | None, note: str = "") -> None:
    db.insert("task_events", {"task_id": task_id, "ts": db.now(), "actor": actor,
                              "from_status": from_status, "to_status": to_status, "note": note[:2000]})


def transition(task_id: str, to_status: str, actor: str, note: str = "", *, force: bool = False,
               **fields) -> dict:
    t = get(task_id)
    if t is None:
        raise TaskError(f"Unknown task {task_id}")
    frm = t["status"]
    if to_status not in TRANSITIONS.get(frm, set()) and not force and frm != to_status:
        raise TaskError(f"Task {task_id} cannot move from {frm} to {to_status}")
    vals = {"status": to_status, "updated_at": db.now(), **fields}
    if to_status == "in_progress" and not t["started_at"]:
        vals["started_at"] = db.now()
    if to_status in ("completed",):
        vals["completed_at"] = db.now()
    if to_status not in ("blocked", "waiting") and "blocked_reason" not in fields:
        vals["blocked_reason"] = ""
    db.update("tasks", task_id, vals)
    event(task_id, actor, frm, to_status, note)
    return get(task_id)


def add_feedback(task_id: str, source: str, note: str) -> None:
    t = get(task_id)
    fb = t["feedback"] or []
    fb.append({"ts": db.now(), "from": source, "note": note, "delivered": False})
    db.update("tasks", task_id, {"feedback": fb, "updated_at": db.now()})


def take_undelivered_feedback(task_id: str) -> list[dict]:
    t = get(task_id)
    fb = t["feedback"] or []
    new = [f for f in fb if not f.get("delivered")]
    for f in fb:
        f["delivered"] = True
    db.update("tasks", task_id, {"feedback": fb})
    return new


def project_tasks(project_id: str) -> list[dict]:
    return db.q("SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at, id", (project_id,))


def deps_satisfied(t: dict) -> bool:
    deps = t["depends_on"] or []
    if not deps:
        return True
    marks = ",".join("?" * len(deps))
    n = db.scalar(f"SELECT COUNT(*) FROM tasks WHERE id IN ({marks}) AND status IN ('completed','cancelled')", deps)
    return n == len(deps)


def has_cycle(project_id: str) -> list[str] | None:
    graph = {t["id"]: t["depends_on"] or [] for t in project_tasks(project_id)}
    state: dict[str, int] = {}
    path: list[str] = []

    def visit(n: str) -> list[str] | None:
        state[n] = 1
        path.append(n)
        for m in graph.get(n, []):
            if state.get(m) == 1:
                return path[path.index(m):] + [m]
            if state.get(m) is None and m in graph:
                found = visit(m)
                if found:
                    return found
        state[n] = 2
        path.pop()
        return None

    for n in graph:
        if state.get(n) is None:
            found = visit(n)
            if found:
                return found
    return None

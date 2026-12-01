"""Human supervision and organisation-level operations.

Everything the administrator can do from the dashboard goes through here, and
every action is written to the audit log as actor 'human'.
"""

from . import db, memory, tasks, workflow, workspace
from .config import settings
from .roles import BASE_PERMISSIONS, ROLES

VALID_MODES = {"autonomous", "approval:ceo", "approval:human", "prohibited"}


class ControlError(Exception):
    pass


# ---------------------------------------------------------------- setup

def seed_agents() -> None:
    ts = db.now()
    for r in ROLES:
        if db.q1("SELECT id FROM agents WHERE id = ?", (r["id"],)):
            continue
        db.insert("agents", {"id": r["id"], "name": r["name"], "department": r["department"], "role": r["role"],
                             "responsibilities": r["responsibilities"], "tools": r["tools"],
                             "permissions": {**BASE_PERMISSIONS, **r["permissions"]}, "effort": r["effort"],
                             "status": "active", "capacity": 1, "created_at": ts, "updated_at": ts})


def recover_interrupted_runs() -> int:
    """After a restart: runs that were mid-flight are parked and their tasks requeued;
    they resume from the last saved turn."""
    n = 0
    for r in db.q("SELECT id, task_id FROM runs WHERE status = 'running'"):
        db.update("runs", r["id"], {"status": "paused", "error": "interrupted by restart", "ended_at": db.now()})
        t = tasks.get(r["task_id"])
        if t and t["status"] == "in_progress":
            tasks.transition(t["id"], "assigned", "system", "recovered after restart; resuming", force=True,
                             resume_run_id=r["id"])
        n += 1
    if n:
        db.audit("system", "recovery", mode="system", details=f"requeued {n} interrupted run(s)")
    return n


# ---------------------------------------------------------------- projects

def create_project(*, name: str, client_name: str, request: str, budget_usd: float | None = None,
                   client_contact: str = "", directory: str = "") -> dict:
    folder = workspace.choose_folder(name, directory)      # raises WorkspaceError before anything is written
    folder.mkdir(parents=True, exist_ok=True)
    pid = db.next_id("P", 3)
    ts = db.now()
    db.insert("projects", {"id": pid, "name": name, "client_name": client_name, "client_contact": client_contact,
                           "request": request, "status": "intake", "workspace_dir": str(folder),
                           "budget_usd": budget_usd or settings.default_budget_usd, "created_at": ts, "updated_at": ts})
    if not memory.search(client_name, pid, kind="client_info", limit=1):
        memory.write(project_id=pid, kind="client_info", title=f"Client: {client_name}",
                     content=f"Client {client_name}. Contact: {client_contact or 'n/a'}. First project: {name} ({pid}).",
                     author="system", scope="organisation")
    db.audit("human", "project.create", project_id=pid, mode="human", details=name)
    workflow.start_project(pid)
    return workflow.project(pid)


def set_project_paused(pid: str, paused: bool, reason: str = "") -> None:
    workflow.set_project(pid, "human", paused=1 if paused else 0,
                         pause_reason=(reason or "Paused by the administrator") if paused else "")
    db.audit("human", "project.pause" if paused else "project.resume", project_id=pid, mode="human", details=reason)


def cancel_project(pid: str) -> None:
    from .runtime import request_terminate
    for t in tasks.project_tasks(pid):
        if t["status"] in tasks.OPEN_STATUSES:
            tasks.transition(t["id"], "cancelled", "human", "project cancelled", force=True)
    # Running agents stop at their next turn boundary.
    for r in db.q("SELECT id FROM runs WHERE project_id = ? AND status = 'running'", (pid,)):
        request_terminate(r["id"])
    workflow.set_project(pid, "human", status="cancelled")
    db.audit("human", "project.cancel", project_id=pid, mode="human")


def set_budget(pid: str, budget: float) -> None:
    p = workflow.project(pid)
    fields = {"budget_usd": budget}
    if p["paused"] and p["pause_reason"].startswith("Budget"):
        fields.update(paused=0, pause_reason="")
    workflow.set_project(pid, "human", **fields)
    db.audit("human", "project.budget", project_id=pid, mode="human", details=f"${budget:.2f}")


def answer_clarifications(pid: str, answers: dict[str, str], proceed_with_assumptions: bool = False) -> None:
    open_qs = db.q("SELECT * FROM clarifications WHERE project_id = ? AND status = 'open'", (pid,))
    for q in open_qs:
        a = answers.get(q["id"])
        if a is None and proceed_with_assumptions:
            a = "(No answer from the client: proceed with a reasonable, documented assumption.)"
        if a is not None:
            db.update("clarifications", q["id"], {"answer": a, "status": "answered", "answered_at": db.now()})
    remaining = db.scalar("SELECT COUNT(*) FROM clarifications WHERE project_id = ? AND status = 'open'", (pid,))
    db.audit("human", "client.answer", project_id=pid, mode="human", details=f"{len(answers)} answer(s)")
    if remaining == 0:
        qa = db.q("SELECT question, answer FROM clarifications WHERE project_id = ? ORDER BY ts DESC", (pid,))
        note = "The client answered:\n" + "\n".join(f"Q: {x['question']}\nA: {x['answer']}" for x in qa[:15])
        memory.write(project_id=pid, kind="client_info", title="Clarification answers", content=note, author="human")
        workflow.set_project(pid, "human", status="intake")
        for t in tasks.project_tasks(pid):
            if t["kind"] == "intake" and t["status"] == "blocked":
                workflow.resume(t["id"], "client", note)


# ---------------------------------------------------------------- approvals

def decide_approval(aid: str, approve: bool, decided_by: str, note: str = "") -> str:
    a = db.q1("SELECT * FROM approvals WHERE id = ?", (aid,))
    if not a:
        raise ControlError(f"No approval {aid}")
    if a["status"] != "pending":
        return f"{aid} was already {a['status']}."
    result = ""
    db.update("approvals", aid, {"status": "approved" if approve else "rejected", "decided_by": decided_by,
                                 "decision_note": note, "decided_at": db.now()})
    if approve:
        from .tools import execute_approved
        result = execute_approved(db.q1("SELECT * FROM approvals WHERE id = ?", (aid,)))
        db.update("approvals", aid, {"result": result[:8000]})
    db.insert("decisions", {"id": db.next_id("D"), "project_id": a["project_id"], "task_id": a["task_id"],
                            "agent": decided_by, "title": f"{aid}: {a['title']}"[:300],
                            "decision": "approved" if approve else "rejected", "rationale": note or "(no note)",
                            "mode": "human" if decided_by == "human" else ("approved" if approve else "rejected"),
                            "ts": db.now()})
    db.audit(decided_by, "approval.decide", project_id=a["project_id"], task_id=a["task_id"],
             mode="human" if decided_by == "human" else "autonomous", details=f"{aid} {'approved' if approve else 'rejected'}: {note}")
    if decided_by == "human":
        for t in db.q("SELECT id, status FROM tasks WHERE kind = 'approval_review' AND title LIKE ?", (f"%{aid}%",)):
            if t["status"] not in tasks.DONE_STATUSES and t["status"] != "in_progress":
                tasks.transition(t["id"], "cancelled", "human", f"{aid} decided by the administrator", force=True)
    msg = (f"Approval {aid} ({a['action']}) was {'APPROVED' if approve else 'REJECTED'} by "
           f"{'the administrator' if decided_by == 'human' else 'the CEO'}."
           + (f" Note: {note}" if note else "")
           + (f"\nThe approved action was executed. Result:\n{result[:6000]}" if approve and result and result != "approved" else "")
           + ("" if approve else "\nDo not perform that action; adjust your approach or raise a blocker."))
    workflow.resume(a["task_id"], decided_by, msg)
    return f"{aid} {'approved' if approve else 'rejected'}." + (f" Result: {result[:500]}" if approve and result else "")


# ---------------------------------------------------------------- agents

def set_agent_status(agent_id: str, status: str) -> None:
    if status not in ("active", "paused", "terminated"):
        raise ControlError("status must be active, paused or terminated")
    db.update("agents", agent_id, {"status": status, "updated_at": db.now()})
    db.audit("human", f"agent.{status}", mode="human", details=agent_id)
    if status == "active":
        for t in db.q("SELECT id FROM tasks WHERE assignee = ? AND status = 'blocked' AND blocked_reason LIKE "
                      "'Run terminated%'", (agent_id,)):
            workflow.resume(t["id"], "human", "The administrator reactivated you; continue.")


def update_agent(agent_id: str, *, responsibilities: list[str] | None = None, permissions: dict | None = None,
                 tools: list[str] | None = None, effort: str | None = None, capacity: int | None = None) -> dict:
    from .tools import REGISTRY
    a = db.q1("SELECT * FROM agents WHERE id = ?", (agent_id,))
    if not a:
        raise ControlError(f"No agent {agent_id}")
    vals: dict = {"updated_at": db.now()}
    if responsibilities is not None:
        vals["responsibilities"] = [r for r in responsibilities if r.strip()]
    if permissions is not None:
        bad = {k: v for k, v in permissions.items() if v not in VALID_MODES}
        if bad:
            raise ControlError(f"Invalid permission modes: {bad}. Use one of {sorted(VALID_MODES)}")
        vals["permissions"] = permissions
    if tools is not None:
        unknown = [x for x in tools if x not in REGISTRY]
        if unknown:
            raise ControlError(f"Unknown tools: {unknown}")
        vals["tools"] = tools
    if effort is not None:
        if effort not in ("low", "medium", "high", "xhigh", "max"):
            raise ControlError("effort must be low, medium, high, xhigh or max")
        vals["effort"] = effort
    if capacity is not None:
        vals["capacity"] = max(1, min(int(capacity), 4))
    db.update("agents", agent_id, vals)
    db.audit("human", "agent.update", mode="human", details=f"{agent_id}: {', '.join(k for k in vals if k != 'updated_at')}")
    return db.q1("SELECT * FROM agents WHERE id = ?", (agent_id,))


def message_agent(agent_id: str, project_id: str, body: str) -> None:
    """Human intervention: a note the agent sees on its next turn or run."""
    workflow.notify(project_id, "human", agent_id, "Message from the administrator", body, kind="intervention")
    for t in db.q("SELECT id FROM tasks WHERE project_id = ? AND assignee = ? AND status IN "
                  "('assigned','in_progress','blocked','waiting')", (project_id, agent_id)):
        tasks.add_feedback(t["id"], "human", body)
    db.audit("human", "agent.message", project_id=project_id, mode="human", details=f"{agent_id}: {body[:300]}")


# ---------------------------------------------------------------- tasks

def retry_task(task_id: str, note: str = "") -> None:
    t = tasks.get(task_id)
    if t["status"] not in ("failed", "blocked", "cancelled", "waiting"):
        raise ControlError(f"{task_id} is {t['status']}; only failed, blocked, waiting or cancelled tasks can be retried")
    db.update("tasks", task_id, {"attempts": 0})
    workflow.resume(task_id, "human", note or "The administrator asked you to retry this task.")
    if tasks.get(task_id)["status"] == "cancelled":
        tasks.transition(task_id, "assigned", "human", "reopened")
    db.audit("human", "task.retry", project_id=t["project_id"], task_id=task_id, mode="human", details=note)


def reassign_task(task_id: str, assignee: str) -> None:
    t = tasks.get(task_id)
    if t["status"] == "in_progress":
        raise ControlError("The task is running; pause or terminate it first")
    if not db.q1("SELECT id FROM agents WHERE id = ?", (assignee,)):
        raise ControlError(f"No agent {assignee}")
    db.update("tasks", task_id, {"assignee": assignee, "resume_run_id": None})
    tasks.event(task_id, "human", t["status"], t["status"], f"reassigned {t['assignee']} → {assignee}")
    if t["status"] in ("failed", "blocked", "created"):
        tasks.transition(task_id, "assigned", "human", f"reassigned to {assignee}", force=True)
    db.audit("human", "task.reassign", project_id=t["project_id"], task_id=task_id, mode="human",
             details=f"→ {assignee}")


def cancel_task(task_id: str) -> None:
    t = tasks.get(task_id)
    tasks.transition(task_id, "cancelled", "human", "cancelled by the administrator", force=True)
    db.audit("human", "task.cancel", project_id=t["project_id"], task_id=task_id, mode="human")


def terminate_run(run_id: str) -> None:
    from .runtime import request_terminate
    request_terminate(run_id)
    db.audit("human", "run.terminate", mode="human", details=run_id)


# ---------------------------------------------------------------- reporting

def workloads() -> list[dict]:
    out = []
    for a in db.q("SELECT id, name, role, department, status, capacity FROM agents ORDER BY rowid"):
        c = {r["status"]: r["n"] for r in db.q("SELECT status, COUNT(*) AS n FROM tasks WHERE assignee = ? "
                                               "GROUP BY status", (a["id"],))}
        cost = db.scalar("SELECT COALESCE(SUM(cost_usd),0) FROM llm_calls WHERE agent = ?", (a["id"],)) or 0
        rejected = db.scalar("SELECT COALESCE(SUM(review_cycles),0) FROM tasks WHERE assignee = ?", (a["id"],)) or 0
        done, failed = c.get("completed", 0), c.get("failed", 0)
        out.append({**a, "queued": c.get("assigned", 0) + c.get("created", 0),
                    "running": c.get("in_progress", 0), "waiting": c.get("waiting", 0) + c.get("under_review", 0),
                    "blocked": c.get("blocked", 0), "completed": done, "failed": failed,
                    "review_rejections": rejected, "cost_usd": round(cost, 4),
                    "success_rate": round(done / (done + failed), 3) if done + failed else None,
                    "at_capacity": c.get("in_progress", 0) >= a["capacity"]})
    return out


def overview() -> dict:
    s = lambda sql, p=(): db.scalar(sql, p) or 0  # noqa: E731
    spend = s("SELECT COALESCE(SUM(cost_usd),0) FROM llm_calls")
    baseline = s("SELECT COALESCE(SUM(baseline_usd),0) FROM llm_calls WHERE outcome IN ('ok','bad_output')")
    return {
        "agents": s("SELECT COUNT(*) FROM agents"),
        "active_agents": s("SELECT COUNT(*) FROM agents WHERE status = 'active'"),
        "departments": s("SELECT COUNT(DISTINCT department) FROM agents WHERE status = 'active'"),
        "ongoing_projects": s("SELECT COUNT(*) FROM projects WHERE status NOT IN ('delivered','rejected','cancelled','failed')"),
        "completed_projects": s("SELECT COUNT(*) FROM projects WHERE status = 'delivered'"),
        "pending_approvals": s("SELECT COUNT(*) FROM approvals WHERE status = 'pending'"),
        "open_clarifications": s("SELECT COUNT(*) FROM clarifications WHERE status = 'open'"),
        "active_tasks": s("SELECT COUNT(*) FROM tasks WHERE status IN ('assigned','in_progress','under_review','approved','waiting')"),
        "running_tasks": s("SELECT COUNT(*) FROM tasks WHERE status = 'in_progress'"),
        "blocked_tasks": s("SELECT COUNT(*) FROM tasks WHERE status = 'blocked'"),
        "failed_tasks": s("SELECT COUNT(*) FROM tasks WHERE status = 'failed'"),
        "completed_tasks": s("SELECT COUNT(*) FROM tasks WHERE status = 'completed'"),
        "spend_usd": round(spend, 4),
        "baseline_usd": round(baseline, 4),
        "llm_calls": s("SELECT COUNT(*) FROM llm_calls"),
        "unread_for_human": s("SELECT COUNT(*) FROM messages WHERE to_agent = 'human' AND read = 0"),
        "unread_escalations": s("SELECT COUNT(*) FROM messages WHERE to_agent = 'human' AND read = 0 "
                                "AND kind = 'escalation'"),
    }

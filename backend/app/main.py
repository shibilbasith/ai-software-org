"""HTTP API for the supervision dashboard."""

import logging
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import control, db, memory, quickbuild, tasks, workflow, workspace
from .config import BACKEND_DIR, settings
from .router import get_router
from .scheduler import scheduler

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("org")


def boot(start_scheduler: bool = True) -> None:
    db.init()
    control.seed_agents()
    router = get_router()
    control.recover_interrupted_runs()
    quickbuild.init()
    if start_scheduler:
        scheduler.start()
        threading.Thread(target=router.refresh_availability, daemon=True, name="model-discovery").start()


@asynccontextmanager
async def lifespan(_: FastAPI):
    boot(start_scheduler=os.environ.get("ORG_NO_SCHEDULER") != "1")
    yield
    scheduler.stop()


app = FastAPI(title="AI Software Organisation", lifespan=lifespan)


def _404(what: str):
    raise HTTPException(404, f"{what} not found")


def _need(table: str, key: str, what: str) -> dict:
    return db.q1(f"SELECT * FROM {table} WHERE id = ?", (key,)) or _404(what)


def _wrap(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except (control.ControlError, tasks.TaskError, workspace.WorkspaceError) as e:
        raise HTTPException(400, str(e))


# ---------------------------------------------------------------- organisation

@app.get("/api/status")
def status():
    r = get_router()
    models = r.status()
    return {"llm_mode": settings.llm_mode, "command_sandbox": workspace.sandbox_mode(),
            "projects_dir": str(settings.projects_dir.expanduser()), "overview": control.overview(),
            "models_available": sum(1 for m in models if m["available"]), "models_total": len(models),
            "providers_with_keys": sorted({m["provider"] for m in models if m["keys"]}),
            "running_tasks": scheduler.busy()}


@app.get("/api/agents")
def agents():
    loads = {w["id"]: w for w in control.workloads()}
    current = {r["assignee"]: r for r in db.q(
        "SELECT assignee, id, project_id, title, kind, status FROM tasks WHERE status IN ('in_progress','blocked',"
        "'waiting','assigned') ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 "
        "WHEN 'waiting' THEN 2 ELSE 3 END DESC, updated_at")}
    return [{**a, "workload": loads.get(a["id"]), "current_task": current.get(a["id"])}
            for a in db.q("SELECT * FROM agents ORDER BY rowid")]


@app.get("/api/agents/{agent_id}")
def agent(agent_id: str):
    a = db.q1("SELECT * FROM agents WHERE id = ?", (agent_id,)) or _404("agent")
    from .tools import agent_tool_names
    return {**a, "all_tools": agent_tool_names(a),
            "workload": next((w for w in control.workloads() if w["id"] == agent_id), None),
            "tasks": db.q("SELECT id, project_id, title, kind, status, priority, updated_at FROM tasks "
                          "WHERE assignee = ? ORDER BY updated_at DESC LIMIT 100", (agent_id,)),
            "runs": db.q("SELECT id, task_id, project_id, status, turns, cost_usd, last_activity, error, started_at, "
                         "ended_at FROM runs WHERE agent = ? ORDER BY started_at DESC LIMIT 50", (agent_id,)),
            "models": db.q("SELECT model_id, COUNT(*) AS calls, ROUND(SUM(cost_usd),4) AS usd FROM llm_calls "
                           "WHERE agent = ? AND outcome = 'ok' GROUP BY model_id ORDER BY calls DESC", (agent_id,))}


class AgentPatch(BaseModel):
    responsibilities: list[str] | None = None
    permissions: dict[str, str] | None = None
    tools: list[str] | None = None
    effort: str | None = None
    capacity: int | None = None


@app.patch("/api/agents/{agent_id}")
def patch_agent(agent_id: str, body: AgentPatch):
    return _wrap(control.update_agent, agent_id, **body.model_dump(exclude_none=True))


class AgentStatus(BaseModel):
    status: str


@app.post("/api/agents/{agent_id}/status")
def agent_status(agent_id: str, body: AgentStatus):
    _need("agents", agent_id, "agent")
    _wrap(control.set_agent_status, agent_id, body.status)
    return {"ok": True}


class AgentMessage(BaseModel):
    project_id: str
    body: str


@app.post("/api/agents/{agent_id}/message")
def agent_message(agent_id: str, body: AgentMessage):
    _need("agents", agent_id, "agent")
    _need("projects", body.project_id, "project")
    control.message_agent(agent_id, body.project_id, body.body)
    return {"ok": True}


@app.get("/api/tools")
def tool_registry():
    """Every tool, the action(s) it is gated by, and every permission action in use."""
    from .roles import BASE_PERMISSIONS
    from .tools import REGISTRY
    known = {"deploy.staging", "deploy.production", "requirements.change", "architecture.change", "document.write"}
    known |= set(BASE_PERMISSIONS)
    for a in db.q("SELECT permissions FROM agents"):
        known |= set(a["permissions"] or {})
    tools = []
    for t in REGISTRY.values():
        action = t.action if isinstance(t.action, str) else {
            "write_document": "document.write | requirements.change | architecture.change",
            "deploy": "deploy.staging | deploy.production"}.get(t.name, t.name)
        tools.append({"name": t.name, "description": t.description, "action": action})
    known |= {t["action"] for t in tools if "|" not in t["action"]}
    return {"tools": tools, "actions": sorted(known),
            "modes": ["autonomous", "approval:ceo", "approval:human", "prohibited"]}


@app.get("/api/performance")
def performance():
    return {"agents": control.workloads(),
            "projects": db.q("SELECT p.id, p.name, p.status, p.budget_usd, p.created_at, p.delivered_at, "
                             "ROUND(COALESCE((SELECT SUM(cost_usd) FROM llm_calls c WHERE c.project_id = p.id),0),4) AS spent, "
                             "(SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS tasks, "
                             "(SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'completed') AS done, "
                             "(SELECT COALESCE(SUM(review_cycles),0) FROM tasks t WHERE t.project_id = p.id) AS review_rejections, "
                             "(SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.kind = 'bugfix') AS defects "
                             "FROM projects p ORDER BY p.created_at DESC")}


# ---------------------------------------------------------------- live team view

PEOPLE_WAIT = ("awaiting approval", "awaiting client")


@app.get("/api/live")
def live():
    """Everything the live team view needs, for every agent, in one call."""
    order = ("CASE t.status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 WHEN 'waiting' THEN 2 "
             "WHEN 'assigned' THEN 3 ELSE 4 END, CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 "
             "WHEN 'medium' THEN 2 ELSE 3 END, t.created_at")
    out = []
    for a in db.q("SELECT id, name, role, department, status, responsibilities, effort, capacity FROM agents "
                  "ORDER BY rowid"):
        open_tasks = db.q(
            "SELECT t.id, t.title, t.kind, t.status, t.priority, t.project_id, t.description, t.deliverables, "
            "t.completion_criteria, t.blocked_reason, t.milestone, t.started_at, t.updated_at, t.review_cycles, "
            "t.attempts, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id "
            f"WHERE t.assignee = ? AND t.status IN ('in_progress','blocked','waiting','assigned') ORDER BY {order}",
            (a["id"],))
        in_review = db.q("SELECT t.id, t.title, t.project_id, p.name AS project_name FROM tasks t JOIN projects p "
                         "ON p.id = t.project_id WHERE t.assignee = ? AND t.status IN ('under_review','approved')",
                         (a["id"],))
        run = db.q1("SELECT id, task_id, status, turns, started_at, last_activity, cost_usd, routing FROM runs "
                    "WHERE agent = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1", (a["id"],))
        if run:
            run["model"] = (run.pop("routing") or {}).get("sticky")
        current = open_tasks[0] if open_tasks else None
        if run:
            current = next((t for t in open_tasks if t["id"] == run["task_id"]), current)
        waiting_on: list[dict] = []
        if a["status"] != "active":
            state, reason = a["status"], ""
        elif run:
            state, reason = "working", ""
        elif current and current["status"] == "blocked":
            waiting_on_people = current["blocked_reason"].lower().startswith(PEOPLE_WAIT)
            state, reason = ("needs_you" if waiting_on_people else "blocked"), current["blocked_reason"]
        elif current and current["status"] == "waiting":
            state, reason = "waiting", current["blocked_reason"]
        elif current and current["status"] in ("assigned", "in_progress"):
            state, reason = "queued", ""
            full = tasks.get(current["id"])
            pending_deps = [d for d in (tasks.get(x) for x in full["depends_on"] or [])
                            if d and d["status"] not in tasks.DONE_STATUSES]
            if pending_deps:
                state = "waiting"
                reason = f"waiting for {len(pending_deps)} earlier task{'s' if len(pending_deps) > 1 else ''}"
                waiting_on = [{"id": d["id"], "title": d["title"], "assignee": d["assignee"], "status": d["status"]}
                              for d in pending_deps]
        elif in_review:
            state, reason = "in_review", ""
        else:
            state, reason = "idle", ""
        done = db.q("SELECT t.id, t.title, t.kind, t.completed_at, p.name AS project_name FROM tasks t "
                    "JOIN projects p ON p.id = t.project_id WHERE t.assignee = ? AND t.status = 'completed' "
                    "ORDER BY t.completed_at DESC LIMIT 6", (a["id"],))
        out.append({
            **a, "state": state, "state_reason": reason, "waiting_on": waiting_on, "current": current,
            "queue": [t for t in open_tasks if not current or t["id"] != current["id"]],
            "in_review": in_review, "run": run, "done": done,
            "recent": db.q("SELECT id, ts, action, mode, outcome, details, task_id, project_id FROM audit_log "
                           "WHERE actor = ? ORDER BY id DESC LIMIT 12", (a["id"],)),
            "completed_count": db.scalar("SELECT COUNT(*) FROM tasks WHERE assignee = ? AND status = 'completed'",
                                         (a["id"],)) or 0,
            "cost_usd": round(db.scalar("SELECT COALESCE(SUM(cost_usd),0) FROM llm_calls WHERE agent = ?",
                                        (a["id"],)) or 0, 4),
        })
    return {"ts": db.now(), "llm_mode": settings.llm_mode, "agents": out}


# ---------------------------------------------------------------- projects

class NewProject(BaseModel):
    name: str = Field(min_length=1)
    client_name: str = Field(min_length=1)
    request: str = Field(min_length=10)
    budget_usd: float | None = None
    client_contact: str = ""
    directory: str = ""          # code folder; default <PROJECTS_DIR>/<project-name>


@app.post("/api/projects")
def new_project(body: NewProject):
    return _wrap(control.create_project, **body.model_dump())


def _completion(ts: list[dict]) -> float:
    live = [t for t in ts if t["status"] != "cancelled"]
    return round(100 * sum(t["status"] == "completed" for t in live) / len(live), 1) if live else 0.0


@app.get("/api/projects")
def projects():
    out = []
    for p in db.q("SELECT * FROM projects ORDER BY created_at DESC"):
        ts = tasks.project_tasks(p["id"])
        spent = db.scalar("SELECT COALESCE(SUM(cost_usd),0) FROM llm_calls WHERE project_id = ?", (p["id"],)) or 0
        out.append({**p, "completion": _completion(ts), "tasks": len(ts), "spent_usd": round(spent, 4),
                    "blocked": sum(t["status"] in ("blocked", "failed") for t in ts),
                    "running": sum(t["status"] == "in_progress" for t in ts)})
    return out


@app.get("/api/projects/{pid}")
def project(pid: str):
    p = workflow.project(pid) or _404("project")
    ts = tasks.project_tasks(pid)
    milestones: dict[str, dict] = {}
    for t in ts:
        m = milestones.setdefault(t["milestone"] or "Unassigned", {"name": t["milestone"] or "Unassigned",
                                                                   "tasks": 0, "completed": 0})
        if t["status"] != "cancelled":
            m["tasks"] += 1
            m["completed"] += t["status"] == "completed"
    spent = db.scalar("SELECT COALESCE(SUM(cost_usd),0) FROM llm_calls WHERE project_id = ?", (pid,)) or 0
    return {**p, "completion": _completion(ts), "spent_usd": round(spent, 4),
            "tasks": [{k: v for k, v in t.items() if k != "feedback"} | {"feedback_count": len(t["feedback"] or [])}
                      for t in ts],
            "milestones": sorted(milestones.values(), key=lambda m: m["name"]),
            "documents": memory.listing(pid, include_org=False),
            "clarifications": db.q("SELECT * FROM clarifications WHERE project_id = ? ORDER BY ts", (pid,)),
            "deployments": db.q("SELECT * FROM deployments WHERE project_id = ? ORDER BY ts DESC", (pid,)),
            "approvals": db.q("SELECT * FROM approvals WHERE project_id = ? ORDER BY ts DESC", (pid,)),
            "decisions": db.q("SELECT * FROM decisions WHERE project_id = ? ORDER BY ts DESC", (pid,))}


class ProjectPatch(BaseModel):
    budget_usd: float | None = None


@app.patch("/api/projects/{pid}")
def patch_project(pid: str, body: ProjectPatch):
    _need("projects", pid, "project")
    if body.budget_usd is not None:
        control.set_budget(pid, body.budget_usd)
    return workflow.project(pid)


class PauseBody(BaseModel):
    reason: str = ""


@app.post("/api/projects/{pid}/pause")
def pause_project(pid: str, body: PauseBody | None = None):
    _need("projects", pid, "project")
    control.set_project_paused(pid, True, body.reason if body else "")
    return {"ok": True}


@app.post("/api/projects/{pid}/resume")
def resume_project(pid: str):
    _need("projects", pid, "project")
    control.set_project_paused(pid, False)
    return {"ok": True}


@app.post("/api/projects/{pid}/cancel")
def cancel_project(pid: str):
    _need("projects", pid, "project")
    control.cancel_project(pid)
    return {"ok": True}


class Answers(BaseModel):
    answers: dict[str, str] = {}
    proceed_with_assumptions: bool = False


@app.post("/api/projects/{pid}/clarifications")
def answer(pid: str, body: Answers):
    _need("projects", pid, "project")
    control.answer_clarifications(pid, body.answers, body.proceed_with_assumptions)
    return {"ok": True}


@app.get("/api/projects/{pid}/timeline")
def timeline(pid: str, limit: int = 300):
    ev = db.q("SELECT e.ts, e.actor, 'task' AS type, e.task_id AS ref, "
              "CASE WHEN e.from_status IS NULL THEN COALESCE(e.to_status,'') "
              "WHEN e.from_status = e.to_status THEN e.to_status || ' (updated)' "
              "ELSE e.from_status || ' → ' || COALESCE(e.to_status,'') END AS title, e.note AS detail "
              "FROM task_events e JOIN tasks t ON t.id = e.task_id WHERE t.project_id = ? "
              "ORDER BY e.id DESC LIMIT ?", (pid, limit))
    msgs = db.q("SELECT ts, from_agent AS actor, 'message' AS type, id AS ref, "
                "kind || ' → ' || to_agent || ': ' || subject AS title, substr(body,1,500) AS detail "
                "FROM messages WHERE project_id = ? ORDER BY ts DESC LIMIT ?", (pid, limit))
    decs = db.q("SELECT ts, agent AS actor, 'decision' AS type, id AS ref, title, decision || ' — ' || rationale "
                "AS detail FROM decisions WHERE project_id = ? ORDER BY ts DESC LIMIT ?", (pid, limit))
    return sorted(ev + msgs + decs, key=lambda x: x["ts"], reverse=True)[:limit]


@app.get("/api/projects/{pid}/files")
def files(pid: str):
    return workspace.list_files(pid)


@app.get("/api/projects/{pid}/files/content")
def file_content(pid: str, path: str):
    return {"path": path, "content": _wrap(workspace.read_file, pid, path)}


@app.get("/api/projects/{pid}/package")
def package(pid: str):
    p = workflow.project(pid) or _404("project")
    docs = [memory.get(d["id"]) for d in memory.listing(pid, include_org=False)]
    data = workspace.package(pid, docs)
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{pid}-deliverable.zip"'})


# ---------------------------------------------------------------- tasks & runs

@app.get("/api/tasks/{tid}")
def task(tid: str):
    t = tasks.get(tid) or _404("task")
    return {**t, "events": db.q("SELECT * FROM task_events WHERE task_id = ? ORDER BY id", (tid,)),
            "runs": db.q("SELECT id, agent, status, turns, cost_usd, input_tokens, output_tokens, cache_read_tokens, "
                         "routing, last_activity, error, started_at, ended_at FROM runs WHERE task_id = ? "
                         "ORDER BY started_at", (tid,)),
            "children": db.q("SELECT id, kind, title, status, assignee FROM tasks WHERE parent_id = ?", (tid,)),
            "llm_calls": db.q("SELECT ts, model_id, outcome, cost_usd, latency_ms, reason, error FROM llm_calls "
                              "WHERE task_id = ? ORDER BY id DESC LIMIT 100", (tid,))}


@app.post("/api/tasks/{tid}/retry")
def retry(tid: str, body: PauseBody | None = None):
    _need("tasks", tid, "task")
    _wrap(control.retry_task, tid, body.reason if body else "")
    return {"ok": True}


@app.post("/api/tasks/{tid}/cancel")
def cancel(tid: str):
    _need("tasks", tid, "task")
    _wrap(control.cancel_task, tid)
    return {"ok": True}


class Reassign(BaseModel):
    assignee: str


@app.post("/api/tasks/{tid}/reassign")
def reassign(tid: str, body: Reassign):
    _need("tasks", tid, "task")
    _wrap(control.reassign_task, tid, body.assignee)
    return {"ok": True}


@app.get("/api/runs")
def runs(status: str | None = None, limit: int = 100):
    sql = ("SELECT r.id, r.task_id, r.agent, r.project_id, r.status, r.turns, r.cost_usd, r.last_activity, r.error, "
           "r.started_at, r.ended_at, t.title AS task_title FROM runs r JOIN tasks t ON t.id = r.task_id")
    params: list = []
    if status:
        sql += " WHERE r.status = ?"
        params.append(status)
    return db.q(sql + " ORDER BY r.started_at DESC LIMIT ?", [*params, limit])


@app.get("/api/runs/{rid}")
def run(rid: str):
    return db.q1("SELECT * FROM runs WHERE id = ?", (rid,), keep_messages=True) or _404("run")


@app.post("/api/runs/{rid}/terminate")
def terminate(rid: str):
    r = _need("runs", rid, "run")
    if r["status"] != "running":
        raise HTTPException(400, f"{rid} is not running (status {r['status']})")
    control.terminate_run(rid)
    return {"ok": True}


# ---------------------------------------------------------------- knowledge & communication

@app.get("/api/documents")
def documents(project_id: str | None = None, kind: str | None = None, q: str | None = None):
    if q:
        return memory.search(q, project_id, limit=30, kind=kind)
    if project_id:
        return memory.listing(project_id, kind)
    return db.q("SELECT id, project_id, kind, title, author, version, status, ts FROM documents "
                "WHERE status != 'superseded' ORDER BY ts DESC LIMIT 300")


@app.get("/api/documents/{doc_id}")
def document(doc_id: str):
    d = memory.get(doc_id) or _404("document")
    d["versions"] = db.q("SELECT id, version, status, author, ts FROM documents WHERE kind = ? AND title = ? AND "
                         "(project_id IS ? OR project_id = ?) ORDER BY version", (d["kind"], d["title"],
                                                                                 d["project_id"], d["project_id"]))
    return d


@app.get("/api/messages")
def messages(project_id: str | None = None, agent: str | None = None, kind: str | None = None,
             to: str | None = None, limit: int = Query(200, le=1000)):
    sql, params = "SELECT * FROM messages WHERE 1=1", []
    if project_id:
        sql += " AND project_id = ?"
        params.append(project_id)
    if agent:
        sql += " AND (from_agent = ? OR to_agent = ?)"
        params += [agent, agent]
    if kind:
        sql += " AND kind = ?"
        params.append(kind)
    if to:
        sql += " AND to_agent = ?"
        params.append(to)
    return db.q(sql + " ORDER BY ts DESC, id DESC LIMIT ?", [*params, limit])


@app.post("/api/messages/{mid}/read")
def read_message(mid: str):
    _need("messages", mid, "message")
    db.update("messages", mid, {"read": 1})
    return {"ok": True}


@app.post("/api/messages/read-all")
def read_all():
    with db.tx() as c:
        c.execute("UPDATE messages SET read = 1 WHERE to_agent = 'human'")
    return {"ok": True}


@app.get("/api/decisions")
def decisions(project_id: str | None = None, limit: int = 300):
    if project_id:
        return db.q("SELECT * FROM decisions WHERE project_id = ? ORDER BY ts DESC LIMIT ?", (project_id, limit))
    return db.q("SELECT * FROM decisions ORDER BY ts DESC LIMIT ?", (limit,))


@app.get("/api/approvals")
def approvals(status: str | None = None):
    if status:
        return db.q("SELECT * FROM approvals WHERE status = ? ORDER BY ts DESC", (status,))
    return db.q("SELECT * FROM approvals ORDER BY ts DESC LIMIT 300")


class Decide(BaseModel):
    approve: bool
    note: str = ""


@app.post("/api/approvals/{aid}/decide")
def decide(aid: str, body: Decide):
    return {"result": _wrap(control.decide_approval, aid, body.approve, "human", body.note)}


@app.get("/api/clarifications")
def clarifications(status: str = "open"):
    return db.q("SELECT c.*, p.name AS project_name FROM clarifications c JOIN projects p ON p.id = c.project_id "
                "WHERE c.status = ? ORDER BY c.ts", (status,))


@app.get("/api/audit")
def audit(project_id: str | None = None, actor: str | None = None, outcome: str | None = None,
          mode: str | None = None, limit: int = Query(300, le=2000)):
    sql, params = "SELECT * FROM audit_log WHERE 1=1", []
    for col, val in (("project_id", project_id), ("actor", actor), ("outcome", outcome)):
        if val:
            sql += f" AND {col} = ?"
            params.append(val)
    if mode:  # "approval" matches approval:ceo and approval:human
        sql += " AND (mode = ? OR mode LIKE ?)"
        params += [mode, mode + ":%"]
    return db.q(sql + " ORDER BY id DESC LIMIT ?", [*params, limit])


@app.get("/api/activity")
def activity():
    """Live view: what every agent is doing right now, plus the latest events."""
    live = db.q("SELECT r.id, r.agent, r.task_id, r.project_id, r.turns, r.cost_usd, r.last_activity, r.started_at, "
                "t.title AS task_title, t.kind FROM runs r JOIN tasks t ON t.id = r.task_id WHERE r.status = 'running'")
    errors = db.q("SELECT r.id, r.agent, r.task_id, r.project_id, r.error, r.ended_at FROM runs r "
                  "WHERE r.status = 'failed' ORDER BY r.ended_at DESC LIMIT 30")
    return {"running": live, "recent": db.q("SELECT * FROM audit_log ORDER BY id DESC LIMIT 80"), "errors": errors}


# ---------------------------------------------------------------- quick build

class NewBuild(BaseModel):
    prompt: str = Field(min_length=5)
    name: str = ""
    directory: str = ""
    mode: str = "auto"            # auto | single | parallel


class BuildMessage(BaseModel):
    prompt: str = Field(min_length=2)


def _qb(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except (quickbuild.BuildError, workspace.WorkspaceError) as e:
        raise HTTPException(400, str(e))


def _need_build(bid: str) -> dict:
    return quickbuild.get(bid) or _404("build")


@app.get("/api/builds")
def builds():
    return quickbuild.listing()


@app.post("/api/builds")
def new_build(body: NewBuild):
    return _qb(quickbuild.start, **body.model_dump())


@app.get("/api/builds/{bid}")
def build_detail(bid: str, after: int = 0):
    b = _need_build(bid)
    folder = Path(b["folder"])
    fs = quickbuild.files(folder)
    entry = next((f["path"] for f in fs if f["path"] == "index.html"), None) or \
        next((f["path"] for f in fs if f["path"].endswith("/index.html")), None) or \
        next((f["path"] for f in fs if f["path"].endswith(".html")), None)
    calls = db.q("SELECT model_id, COUNT(*) AS calls FROM llm_calls WHERE project_id = ? AND outcome = 'ok' "
                 "GROUP BY model_id ORDER BY calls DESC", (bid,))
    return {**b, "files": fs, "preview_entry": entry, "events": quickbuild.events(bid, after), "models": calls}


@app.post("/api/builds/{bid}/messages")
def build_message(bid: str, body: BuildMessage):
    _need_build(bid)
    return _qb(quickbuild.follow_up, bid, body.prompt)


@app.post("/api/builds/{bid}/cancel")
def build_cancel(bid: str):
    _need_build(bid)
    quickbuild.cancel(bid)
    return {"ok": True}


@app.delete("/api/builds/{bid}")
def build_delete(bid: str):
    _need_build(bid)
    _qb(quickbuild.delete, bid)
    return {"ok": True}


@app.get("/api/builds/{bid}/file")
def build_file(bid: str, path: str):
    b = _need_build(bid)
    p = _qb(quickbuild.resolve, Path(b["folder"]), path)
    if not p.is_file():
        _404("file")
    if p.stat().st_size > workspace.MAX_FILE_BYTES:
        raise HTTPException(400, "file too large to show")
    return {"path": path, "content": p.read_bytes().decode("utf-8", errors="replace")}


@app.get("/api/builds/{bid}/preview/{path:path}")
def build_preview(bid: str, path: str = ""):
    """Serve the build's folder so the dashboard can show the site live in a frame."""
    b = _need_build(bid)
    p = _qb(quickbuild.resolve, Path(b["folder"]), path or "index.html")
    if p.is_dir():
        p = p / "index.html"
    if not p.is_file():
        _404("file")
    return FileResponse(p, headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------- model router

@app.get("/api/router/models")
def router_models():
    return get_router().status()


@app.get("/api/router/catalog")
def router_catalog():
    return get_router().catalog()


@app.put("/api/router/catalog")
def put_catalog(body: dict):
    if "providers" not in body or "models" not in body:
        raise HTTPException(400, "catalog needs 'providers' and 'models'")
    get_router().save_catalog(body)
    db.audit("human", "router.catalog", mode="human", details=f"{len(body['models'])} models")
    return {"ok": True}


@app.get("/api/router/keys")
def router_keys():
    """Per provider, per API key (account): health and today's calls. Keys are masked."""
    return get_router().key_status()


@app.post("/api/router/refresh")
def router_refresh():
    r = get_router()
    r.reload()                      # re-read backend/.env so newly added API keys take effect
    return r.refresh_availability()


@app.get("/api/router/preview")
def router_preview(kind: str = "backend", est_input_tokens: int = 20000, escalation: float = 0):
    """Explain how the router would choose a model for a kind of task right now."""
    rows = get_router().rank(kind=kind, est_input_tokens=est_input_tokens, escalation=escalation)
    return [{k: v for k, v in r.items() if k != "entry"} for r in rows]


@app.get("/api/router/summary")
def router_summary():
    by_model = db.q("SELECT model_id, provider, COUNT(*) AS calls, "
                    "SUM(outcome = 'ok') AS ok, SUM(outcome = 'bad_output') AS bad_output, "
                    "SUM(outcome IN ('rate_limited','unavailable','rejected','auth_failed')) AS failures, "
                    "ROUND(SUM(cost_usd),4) AS cost_usd, ROUND(SUM(baseline_usd),4) AS baseline_usd, "
                    "SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, "
                    "SUM(cached_tokens) AS cached_tokens, CAST(AVG(NULLIF(latency_ms,0)) AS INTEGER) AS avg_latency_ms "
                    "FROM llm_calls GROUP BY model_id ORDER BY calls DESC")
    by_kind = db.q("SELECT kind, model_id, COUNT(*) AS calls, ROUND(SUM(cost_usd),4) AS cost_usd FROM llm_calls "
                   "WHERE outcome IN ('ok','bad_output') GROUP BY kind, model_id ORDER BY kind, calls DESC")
    tot = db.q1("SELECT ROUND(COALESCE(SUM(cost_usd),0),4) AS cost, ROUND(COALESCE(SUM(baseline_usd),0),4) AS baseline, "
                "COUNT(*) AS calls FROM llm_calls")
    return {"by_model": by_model, "by_kind": by_kind, "total_cost_usd": tot["cost"],
            "baseline_cost_usd": tot["baseline"], "calls": tot["calls"],
            "baseline_model": get_router().baseline_model_id(),
            "savings_usd": round((tot["baseline"] or 0) - (tot["cost"] or 0), 4)}


@app.get("/api/router/calls")
def router_calls(limit: int = Query(200, le=2000), outcome: str | None = None):
    if outcome:
        return db.q("SELECT * FROM llm_calls WHERE outcome = ? ORDER BY id DESC LIMIT ?", (outcome, limit))
    return db.q("SELECT * FROM llm_calls ORDER BY id DESC LIMIT ?", (limit,))


@app.get("/api/router/requirements")
def router_requirements():
    return {k: {"dimension": v[0], "min_quality": v[1], "importance": v[2], "est_output_tokens": v[3]}
            for k, v in get_router().requirements.items()}


# ---------------------------------------------------------------- dashboard (built frontend)

DIST = BACKEND_DIR.parent / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        f = DIST / path
        return FileResponse(f if path and f.is_file() else DIST / "index.html")

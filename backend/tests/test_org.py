"""End-to-end and unit tests, run against the scripted (no-AI) model provider.

    .venv/bin/python -m pytest -q
"""

import io
import json
import zipfile

import pytest

from app import control, db, memory, tasks, workspace
from app.config import BACKEND_DIR, settings
from app.router import Router, set_router
from app.scheduler import Scheduler
from app.scripted import reset_once


@pytest.fixture
def org(tmp_path, monkeypatch):
    db.close_thread_connection()
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(settings, "projects_dir", tmp_path / "projects")
    monkeypatch.setattr(settings, "command_sandbox", "local")
    monkeypatch.setattr(workspace, "_sandbox_mode", None)
    monkeypatch.setattr(settings, "llm_mode", "scripted")
    monkeypatch.setattr(settings, "max_parallel_runs", 3)
    db.init()
    control.seed_agents()
    router = Router(BACKEND_DIR / "models.scripted.json", env={})
    set_router(router)
    reset_once()
    sched = Scheduler()
    yield sched, router
    sched.stop()
    set_router(None)
    db.close_thread_connection()


def statuses(pid):
    return {t["id"]: (t["kind"], t["status"]) for t in tasks.project_tasks(pid)}


def test_full_project_lifecycle(org):
    sched, router = org
    p = control.create_project(name="Shop", client_name="Acme Retail", budget_usd=50,
                               request="Build an e-commerce platform with customer registration, product "
                                       "management, shopping cart, payment processing and an admin dashboard.")
    pid = p["id"]

    # Stage 1: the PM asks the client before writing requirements.
    sched.run_until_idle()
    proj = db.q1("SELECT * FROM projects WHERE id = ?", (pid,))
    assert proj["status"] == "awaiting_client"
    qs = db.q("SELECT * FROM clarifications WHERE project_id = ? AND status = 'open'", (pid,))
    assert len(qs) == 2
    control.answer_clarifications(pid, {qs[0]["id"]: "Stripe, sandbox keys later", qs[1]["id"]: "500 products"})

    # Stages 2-7 run until production deployment needs a human.
    sched.run_until_idle()
    pending = db.q("SELECT * FROM approvals WHERE status = 'pending'")
    assert [a["action"] for a in pending] == ["deploy.production"], statuses(pid)
    assert db.q1("SELECT status FROM projects WHERE id = ?", (pid,))["status"] == "executing"
    control.decide_approval(pending[0]["id"], True, "human", "Go live")

    # Stage 8: delivery.
    sched.run_until_idle()
    proj = db.q1("SELECT * FROM projects WHERE id = ?", (pid,))
    assert proj["status"] == "delivered", statuses(pid)
    all_tasks = tasks.project_tasks(pid)
    assert all(t["status"] in ("completed", "cancelled") for t in all_tasks), statuses(pid)

    kinds = [t["kind"] for t in all_tasks]
    for k in ("intake", "estimate", "evaluation", "planning", "architecture", "data_model", "backend",
              "frontend", "review", "qa", "bugfix", "deployment", "marketing", "final_qa", "final_arch_review",
              "delivery_verify", "final_approval"):
        assert k in kinds, k

    # Code review rejected the first frontend submission and the developer fixed it.
    fe = next(t for t in all_tasks if t["kind"] == "frontend")
    assert fe["review_cycles"] == 1
    assert "textContent" in workspace.read_file(pid, "web/app.js")

    # QA found a real defect with a failing test; backend fixed it; QA verified.
    qa = next(t for t in all_tasks if t["kind"] == "qa")
    assert qa["qa_cycles"] == 1
    bug = next(t for t in all_tasks if t["kind"] == "bugfix")
    assert bug["assignee"] == "backend" and bug["status"] == "completed"
    assert workspace.run_command(pid, "python -m pytest -q")["exit_code"] == 0

    # Production is deployed and healthy, and was approved by the human.
    prod = db.q1("SELECT * FROM deployments WHERE project_id = ? AND environment = 'production'", (pid,))
    assert prod["status"] == "healthy"
    assert db.q1("SELECT * FROM audit_log WHERE action = 'deploy.production' AND mode = 'approved'")

    # Router: the malformed turn escalated the backend task to a stronger model;
    # architecture work only ever ran on the premium model.
    bad = db.q("SELECT * FROM llm_calls WHERE outcome = 'bad_output'")
    assert any(c["kind"] == "backend" and c["model_id"] == "scripted/cheap-mid" for c in bad)
    be = next(t for t in all_tasks if t["kind"] == "backend")
    be_models = {c["model_id"] for c in db.q("SELECT model_id FROM llm_calls WHERE task_id = ? AND outcome = 'ok'",
                                             (be["id"],))}
    assert "scripted/premium" in be_models
    arch_models = {c["model_id"] for c in db.q("SELECT model_id FROM llm_calls WHERE kind = 'architecture'")}
    assert arch_models == {"scripted/premium"}
    used = {c["model_id"] for c in db.q("SELECT DISTINCT model_id FROM llm_calls WHERE outcome = 'ok'")}
    assert "scripted/cheap-mid" in used, "cheaper model should carry routine work"
    total = db.scalar("SELECT SUM(cost_usd) FROM llm_calls")
    baseline = db.scalar("SELECT SUM(baseline_usd) FROM llm_calls")
    assert total < baseline

    # Memory: lessons learned are organisation-wide and searchable for the next project.
    lessons = memory.search("quantities", None, kind="lessons")
    assert lessons and lessons[0]["project_id"] is None

    # Client deliverable package has code and documents.
    docs = [memory.get(d["id"]) for d in memory.listing(pid, include_org=False)]
    z = zipfile.ZipFile(io.BytesIO(workspace.package(pid, docs)))
    names = z.namelist()
    assert "source/shop/store.py" in names and any(n.startswith("docs/requirements") for n in names)

    # Every task has an execution history.
    for t in all_tasks:
        assert db.q("SELECT 1 FROM task_events WHERE task_id = ?", (t["id"],))


def _ctx(agent_id, kind, pid):
    from app.tools import Ctx
    t = tasks.create(project_id=pid, kind=kind, assignee=agent_id, created_by="test", title="t", description="d")
    return Ctx(agent=db.q1("SELECT * FROM agents WHERE id = ?", (agent_id,)), task=t,
               project=db.q1("SELECT * FROM projects WHERE id = ?", (pid,)), run_id="R-test")


def test_permission_gate(org):
    from app.tools import execute
    p = control.create_project(name="X", client_name="C", request="Build a todo app please.")
    pid = p["id"]
    # Developers may not redefine requirements.
    out = execute(_ctx("backend", "backend", pid), "write_document",
                  {"kind": "requirements", "title": "Requirements", "content": "new scope"})
    assert out.is_error and "not permitted" in out.text
    assert db.q1("SELECT * FROM audit_log WHERE action = 'requirements.change' AND outcome = 'denied'")
    # Tools outside a role are not available at all.
    out = execute(_ctx("marketing", "marketing", pid), "deploy", {"environment": "production", "version": "1"})
    assert out.is_error and "not available" in out.text
    # Changing a published architecture needs the CEO.
    memory.write(project_id=pid, kind="architecture", title="Architecture", content="v1", author="architect",
                 task_id="T-other")
    ctx = _ctx("architect", "architecture", pid)
    out = execute(ctx, "write_document", {"kind": "architecture", "title": "Architecture", "content": "v2"})
    assert "Approval" in out.text and ctx.stop_reason
    a = db.q1("SELECT * FROM approvals WHERE action = 'architecture.change'")
    assert a["approver"] == "ceo"
    assert db.q1("SELECT * FROM tasks WHERE kind = 'approval_review' AND assignee = 'ceo'")
    # Approving executes exactly the requested change.
    control.decide_approval(a["id"], True, "ceo", "ok")
    assert memory.current(pid, "architecture")[0]["content"] == "v2"
    # The human administrator can tighten permissions at runtime.
    control.update_agent("devops", permissions={"deploy.staging": "prohibited"})
    out = execute(_ctx("devops", "deployment", pid), "deploy", {"environment": "staging", "version": "1"})
    assert out.is_error and "not permitted" in out.text


def _catalog(tmp_path, models):
    path = tmp_path / "cat.json"
    path.write_text(json.dumps({"providers": {"scripted": {"api_style": "scripted", "keyless": True}},
                                "models": models}))
    return path


def _model(id, q, i, o, **kw):
    return {"id": id, "provider": "scripted", "model": id, "input_per_mtok": i, "output_per_mtok": o,
            "context_window": 200000, "supports_tools": True, "speed_tps": 100,
            "quality": {"reasoning": q, "coding": q, "writing": q, "tool_use": 8}, **kw}


def test_router_balances_cost_and_quality(org, tmp_path):
    r = Router(_catalog(tmp_path, [_model("free", 6.5, 0, 0), _model("mid", 8.2, 0.3, 1.2),
                                   _model("top", 9.6, 4, 20)]), env={})
    pick = lambda kind, esc=0: r.rank(kind=kind, est_input_tokens=8000, escalation=esc)[0]["model_id"]  # noqa
    assert pick("marketing") in ("free", "mid")            # low stakes: a cheap model
    assert pick("architecture") == "top"                   # needs 8.5: only top qualifies
    assert pick("backend") == "mid"                        # cheapest that clearly qualifies
    assert pick("backend", esc=2) == "top"                 # after failures the bar rises
    # The cheapest model is not automatically chosen: "free" barely clears
    # marketing's bar while "mid" is much more likely to succeed.
    ranked = r.rank(kind="marketing", est_input_tokens=8000, escalation=0)
    free = next(x for x in ranked if x["model_id"] == "free")
    mid = next(x for x in ranked if x["model_id"] == "mid")
    assert mid["p_success"] > free["p_success"]
    # Observed failures lower a model's standing for that kind of work.
    before = next(x for x in r.rank(kind="backend", est_input_tokens=8000, escalation=0) if x["model_id"] == "mid")
    r.record_outcome(["mid"], "backend", success=False, weight=10)
    after = next(x for x in r.rank(kind="backend", est_input_tokens=8000, escalation=0) if x["model_id"] == "mid")
    assert after["p_success"] < before["p_success"]


def test_router_falls_back_on_provider_failure(org, tmp_path):
    r = Router(_catalog(tmp_path, [_model("cheap-down", 8.5, 0.1, 0.4, fail="unavailable"),
                                   _model("cheap-limited", 8.5, 0.12, 0.5, fail="rate_limit"),
                                   _model("backup", 9.0, 2, 10)]), env={})
    set_router(r)
    p = control.create_project(name="X", client_name="C", request="Build a todo app please. [no-questions]")
    routing = {}
    resp = r.complete(system=[{"type": "text", "text": "s"}], tools=[], kind="backend", effort="medium",
                      messages=[{"role": "user", "content": "YOUR TASK T-0001 (other, priority"}],
                      routing=routing, ctx={"project_id": p["id"]})
    assert resp.model_id == "backup"
    outcomes = [c["outcome"] for c in db.q("SELECT outcome FROM llm_calls ORDER BY id")]
    assert outcomes == ["unavailable", "rate_limited", "ok"]
    ok, why = r.model_status(r.entry("cheap-down"))
    assert not ok and "cooling down" in why


def test_recovery_resumes_interrupted_run(org):
    p = control.create_project(name="X", client_name="C", request="Build a todo app please.")
    t = tasks.project_tasks(p["id"])[0]
    tasks.transition(t["id"], "in_progress", "pm")
    db.insert("runs", {"id": "R-x", "task_id": t["id"], "agent": "pm", "project_id": p["id"], "status": "running",
                       "messages": [{"role": "user", "content": "hi"}], "started_at": db.now()})
    assert control.recover_interrupted_runs() == 1
    t = tasks.get(t["id"])
    assert t["status"] == "assigned" and t["resume_run_id"] == "R-x"


def test_pause_stops_dispatch(org):
    sched, _ = org
    p = control.create_project(name="X", client_name="C", request="Build a todo app please.")
    control.set_project_paused(p["id"], True)
    assert sched.tick() == 0
    control.set_project_paused(p["id"], False)
    assert sched.tick() == 1
    sched.run_until_idle()


def test_workspace_sandbox(org):
    with pytest.raises(workspace.WorkspaceError):
        workspace.write_file("P-001", "../../etc/evil", "x")
    with pytest.raises(workspace.WorkspaceError):
        workspace.run_command("P-001", "rm -rf /")
    with pytest.raises(workspace.WorkspaceError):
        workspace.run_command("P-001", "python -c 'import os'")
    with pytest.raises(workspace.WorkspaceError):
        workspace.run_command("P-001", "find . -delete")
    with pytest.raises(workspace.WorkspaceError):
        workspace.run_command("P-001", "ls | sh")


def test_plan_validation_catches_gaps(org):
    from app.workflow import validate_plan
    p = control.create_project(name="X", client_name="C", request="Build a todo app please.")
    pid = p["id"]
    a = tasks.create(project_id=pid, kind="architecture", assignee="architect", created_by="pm", title="a",
                     description="d", deliverables=["doc:architecture"], completion_criteria=["c"])
    tasks.create(project_id=pid, kind="backend", assignee="backend", created_by="pm", title="b", description="d",
                 deliverables=["file:x.py"], completion_criteria=["c"])
    errs = validate_plan(pid)
    assert any("no 'qa' task" in e for e in errs)
    assert any("must depend on the architecture" in e for e in errs)
    assert a["id"]


def test_repeated_blockers_go_to_the_human(org):
    from app.workflow import escalate_to_pm
    p = control.create_project(name="X", client_name="C", request="Build a todo app please.")
    t = tasks.project_tasks(p["id"])[0]
    for i in range(5):
        tasks.transition(t["id"], "blocked", "pm", "stuck", force=True, blocked_reason="stuck")
        escalate_to_pm(tasks.get(t["id"]), f"stuck {i}")
        for b in db.q("SELECT id FROM tasks WHERE kind = 'blocker_resolution' AND status = 'assigned'"):
            tasks.transition(b["id"], "cancelled", "test", force=True)
    assert db.scalar("SELECT COUNT(*) FROM tasks WHERE kind = 'blocker_resolution'") == settings.max_blocker_resolutions
    assert "Needs human intervention" in tasks.get(t["id"])["blocked_reason"]
    assert db.q1("SELECT * FROM messages WHERE to_agent = 'human' AND subject LIKE '%needs your intervention%'")


def test_live_view_states(org):
    from app.main import live
    sched, _ = org
    p = control.create_project(name="X", client_name="C", request="Build a todo app please.")
    sched.run_until_idle()                      # PM asks the client and waits
    agents = {a["id"]: a for a in live()["agents"]}
    pm = agents["pm"]
    assert pm["state"] == "needs_you" and "client" in pm["state_reason"]
    assert pm["current"]["project_name"] == "X"
    assert any(r["action"] == "client.ask" for r in pm["recent"])
    assert agents["backend"]["state"] == "idle"
    control.set_agent_status("hr", "paused")
    assert {a["id"]: a for a in live()["agents"]}["hr"]["state"] == "paused"
    assert p["id"]


def test_router_handles_credit_and_size_refusals(org, tmp_path):
    path = _catalog(tmp_path, [_model("broke", 8.5, 0.1, 0.4, fail="no_credit", provider="broke-co"),
                               _model("tight", 8.5, 0.11, 0.45, fail="afford"),
                               _model("small-tier", 8.5, 0.105, 0.42, fail="too_large"),
                               _model("backup", 9.0, 2, 10)])
    data = json.loads(path.read_text())
    data["providers"]["broke-co"] = {"api_style": "scripted", "keyless": True}   # its own account
    path.write_text(json.dumps(data))
    r = Router(path, env={})
    set_router(r)
    p = control.create_project(name="X", client_name="C", request="Build a todo app please. [no-questions]")
    call = lambda: r.complete(system=[{"type": "text", "text": "s"}], tools=[], kind="backend",  # noqa: E731
                              effort="medium", messages=[{"role": "user", "content": "YOUR TASK T-0001 (other, " + "x" * 4000}],
                              routing={}, ctx={"project_id": p["id"]})
    # "tight" can pay for a smaller reply: it is retried with fewer max_tokens and succeeds.
    assert call().model_id == "tight"
    # A provider with no credit is skipped until Refresh; the size cap is learned, not cooled.
    ok, why = r.model_status(r.entry("broke"))
    assert not ok and "out of credit" in why
    small = next(x for x in r.rank(kind="backend", est_input_tokens=2000, escalation=0) if x["model_id"] == "small-tier")
    assert not small["eligible"] and "too large" in small["why"]
    fits = next(x for x in r.rank(kind="backend", est_input_tokens=200, escalation=0) if x["model_id"] == "small-tier")
    assert fits["eligible"]
    r.reload()
    assert r.model_status(r.entry("broke"))[0]


def test_compact_history_trims_old_turns_only():
    from app.runtime import KEEP_RECENT_TURNS, compact_history
    big = "x" * 5000
    msgs = [{"role": "user", "content": [{"type": "text", "text": "PACKET " + big}]}]
    for i in range(12):
        msgs.append({"role": "assistant", "content": [{"type": "tool_use", "id": f"c{i}", "name": "write_file",
                                                       "input": {"path": f"f{i}.py", "content": big}}]})
        msgs.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": f"c{i}", "content": big}]})
    out = compact_history(msgs)
    assert len(out) == len(msgs) and out[0] is msgs[0]                       # packet untouched
    assert out[-2 * KEEP_RECENT_TURNS:] == msgs[-2 * KEEP_RECENT_TURNS:]     # recent turns in full
    assert len(out[1]["content"][0]["input"]["content"]) < 500               # old write trimmed
    assert out[1]["content"][0]["input"]["path"] == "f0.py"
    assert len(out[2]["content"][0]["content"]) < 800                        # old output trimmed
    assert len(msgs[1]["content"][0]["input"]["content"]) == 5000            # persisted history unchanged
    assert compact_history(msgs[:5]) == msgs[:5]                             # short runs are left alone


def _keyed_router(tmp_path, env, models):
    path = tmp_path / "keyed.json"
    path.write_text(json.dumps({"providers": {"acme": {"api_style": "openai", "key_env": "ACME_KEY",
                                                       "base_url": "https://acme.test/v1"}},
                                "models": [{**_model(m.pop("id"), 8.5, 0, 0), "provider": "acme",
                                            "free_tier": True, **m} for m in models]}))
    return Router(path, env=env)


class _FakeClient:
    """Answers per key: a callable(key) that raises or returns."""
    def __init__(self, key, behaviour, calls):
        self.key, self.behaviour, self.calls = key, behaviour, calls

    def complete(self, **kw):
        from app.llm import Block, LLMResponse, Usage
        self.calls.append(self.key)
        err = self.behaviour(self.key)
        if err:
            raise err
        return LLMResponse(content=[Block("text", text="ok")], stop_reason="end_turn", usage=Usage(10, 5))


def _one_turn(r, p):
    return r.complete(system=[{"type": "text", "text": "s"}], tools=[], kind="backend", effort="low",
                      messages=[{"role": "user", "content": "go"}], routing={}, ctx={"project_id": p["id"]})


def test_keys_load_from_lists_and_numbered_vars():
    from app.router import keys_from_env
    env = {"X_KEY": "a, b;c", "X_KEY_3": "d", "X_KEY_2": "b e", "X_KEYS": "nope"}
    assert keys_from_env(env, "X_KEY") == ["a", "b", "c", "e", "d"]


def test_rate_limits_are_per_key_and_load_spreads(org, tmp_path):
    from app.llm import NoModelAvailable
    r = _keyed_router(tmp_path, {"ACME_KEY": "k1,k2", "ACME_KEY_3": "k3"}, [{"id": "m", "rpd": 2}])
    calls: list[str] = []
    r._client = lambda m, key: _FakeClient(key, lambda k: None, calls)
    set_router(r)
    p = control.create_project(name="X", client_name="C", request="Build a todo app please. [no-questions]")
    for _ in range(6):                      # a 2/day model gives 6/day with three accounts
        _one_turn(r, p)
    assert sorted(calls) == ["k1", "k1", "k2", "k2", "k3", "k3"]
    ok, why = r.model_status(r.entry("m"))
    assert not ok and "requests-per-day" in why
    with pytest.raises(NoModelAvailable):
        _one_turn(r, p)
    # Counts survive a restart (they are rebuilt from the call log).
    r2 = _keyed_router(tmp_path, {"ACME_KEY": "k1,k2,k3"}, [{"id": "m", "rpd": 2}])
    assert not r2.model_status(r2.entry("m"))[0]


def test_key_failures_move_to_the_next_key(org, tmp_path):
    from app.llm import AuthFailed, OutOfCredit, RateLimited
    r = _keyed_router(tmp_path, {"ACME_KEY": "k1,k2,k3,k4"}, [{"id": "m"}])
    errors = {"k1": RateLimited("429 quota exceeded per day", quota=True),
              "k2": AuthFailed("403 not allowed", 403),
              "k3": OutOfCredit("402 add credits")}
    calls: list[str] = []
    r._client = lambda m, key: _FakeClient(key, lambda k: errors.get(k), calls)
    set_router(r)
    p = control.create_project(name="X", client_name="C", request="Build a todo app please. [no-questions]")
    _one_turn(r, p)                          # one turn: three bad keys, then k4 answers
    assert sorted(calls) == ["k1", "k2", "k3", "k4"] and calls[-1] == "k4"
    assert r._usable_keys("acme", "m") == ["k4"]
    ok, why = r.model_status(r.entry("m"))
    assert ok and "1/4" in why
    states = {k["index"]: k for k in r.key_status()[0]["keys"]}
    assert "quota used up" in states[1]["limited_models"]["m"]
    assert states[4]["state"] == "ok" and states[4]["calls_today"] == 1
    # A 401 rejects the key for every model.
    errors["k4"] = AuthFailed("401 bad key", 401)
    with pytest.raises(Exception):
        _one_turn(r, p)
    assert r.key_status()[0]["keys"][3]["state"] == "rejected"


def test_projects_get_named_folders(org, tmp_path):
    p = control.create_project(name="Simple Todo!", client_name="C", request="Build a todo app please.")
    assert p["workspace_dir"] == str((tmp_path / "projects" / "simple-todo").resolve())
    workspace.write_file(p["id"], "app.py", "print('hi')")
    assert (tmp_path / "projects" / "simple-todo" / "app.py").read_text() == "print('hi')"
    # The same name again gets a numbered folder instead of mixing into the first one.
    q = control.create_project(name="Simple Todo", client_name="C", request="Build a todo app please.")
    assert q["workspace_dir"].endswith("simple-todo-2")
    # A folder chosen in the form is used as given.
    mine = tmp_path / "elsewhere" / "shop"
    r = control.create_project(name="Shop", client_name="C", request="Build a shop app please.", directory=str(mine))
    assert r["workspace_dir"] == str(mine.resolve()) and mine.is_dir()
    # Never the app itself, a parent of it, or a system folder.
    for bad in (str(BACKEND_DIR), str(BACKEND_DIR.parent.parent), "/etc/x", "~"):
        with pytest.raises(workspace.WorkspaceError):
            control.create_project(name="Bad", client_name="C", request="Build something bad.", directory=bad)
    # Commands run in the project folder, with tool caches kept out of it.
    out = workspace.run_command(p["id"], "python app.py")
    assert out["exit_code"] == 0 and "hi" in out["output"]

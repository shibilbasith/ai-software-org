"""The project workflow: how finished work moves a project through its stages.

Stage 1 intake (PM) → 2 cost estimate (Finance) + executive evaluation (CEO) →
3 planning (PM creates the task graph, validated here) → 4-7 architecture,
development, review, QA, deployment run as that task graph → 8 delivery
(PM verification, QA final report, architecture review, CEO approval).

Nothing is accepted on an agent's word: completion is validated against the
task's deliverables and stage-specific checks, build work goes through code
review, QA defects loop back to the responsible developer, and documents from
weaker models get an independent quality check. Each rejection raises the
task's escalation level, which moves its next attempt to a more capable model.
"""

import logging

from . import db, memory, tasks, workspace
from .config import settings
from .tasks import KIND_ASSIGNEES, PLAN_KINDS, REVIEWED_KINDS

log = logging.getLogger(__name__)

JUDGED_KINDS = {"intake", "architecture", "estimate", "marketing", "delivery_verify", "final_arch_review"}
BUILD_KINDS = {"data_model", "backend", "frontend"}


# ---------------------------------------------------------------- helpers

def project(pid: str) -> dict:
    return db.q1("SELECT * FROM projects WHERE id = ?", (pid,))


def set_project(pid: str, actor: str, **fields) -> None:
    old = project(pid)
    db.update("projects", pid, {**fields, "updated_at": db.now()})
    if "status" in fields and old and old["status"] != fields["status"]:
        db.audit(actor, "project.status", project_id=pid, mode="system",
                 details=f"{old['status']} → {fields['status']}")


def notify(project_id: str | None, frm: str, to: str, subject: str, body: str, kind: str = "notification",
           task_id: str | None = None) -> str:
    mid = db.next_id("MSG", 5)
    db.insert("messages", {"id": mid, "project_id": project_id, "task_id": task_id, "from_agent": frm,
                           "to_agent": to, "kind": kind, "subject": subject[:300], "body": body[:20000],
                           "ts": db.now()})
    return mid


def models_used_for(task_id: str) -> list[str]:
    used: list[str] = []
    for r in db.q("SELECT routing FROM runs WHERE task_id = ?", (task_id,)):
        for m in (r["routing"] or {}).get("models_used", []):
            if m not in used:
                used.append(m)
    return used


def record_quality(task: dict, success: bool, weight: float = 1.0) -> None:
    from .router import get_router
    used = models_used_for(task["id"])
    if used:
        get_router().record_outcome(used, task["kind"], success, weight)


def escalate_task(task_id: str, amount: float, why: str) -> None:
    t = tasks.get(task_id)
    db.update("tasks", task_id, {"escalation": (t["escalation"] or 0) + amount})
    tasks.event(task_id, "router", t["status"], t["status"], f"model escalation +{amount}: {why}")


def resume(task_id: str, source: str, note: str) -> None:
    """Hand a note to a blocked/waiting task and put it back in the queue."""
    t = tasks.get(task_id)
    if t is None or t["status"] in ("completed", "cancelled"):
        return
    tasks.add_feedback(task_id, source, note)
    if t["status"] in ("blocked", "waiting", "failed"):
        tasks.transition(task_id, "assigned", source, note[:300])


def transitive_deps(task_id: str, by_id: dict[str, dict]) -> set[str]:
    seen: set[str] = set()
    stack = list(by_id[task_id]["depends_on"] or [])
    while stack:
        d = stack.pop()
        if d in seen or d not in by_id:
            continue
        seen.add(d)
        stack.extend(by_id[d]["depends_on"] or [])
    return seen


# ---------------------------------------------------------------- stage 1

def start_project(pid: str) -> dict:
    p = project(pid)
    return tasks.create(
        project_id=pid, kind="intake", assignee="pm", created_by="system", priority="high",
        milestone="M0 Initiation",
        title="Requirement intake and analysis",
        description=(
            "Analyse the client's request. Identify business objectives, functional and non-functional "
            "requirements, constraints and acceptance criteria. If essential information is missing or "
            "ambiguous, ask the client (ask_client) once with all questions together. Then write the "
            "structured requirements document."),
        deliverables=["doc:requirements"],
        completion_criteria=[
            "Requirements document lists numbered functional (FR-n) and non-functional (NFR-n) requirements",
            "Every requirement has testable acceptance criteria (AC-n)",
            "Assumptions and out-of-scope items are stated",
        ],
    )


# ---------------------------------------------------------------- validation

def check_deliverables(t: dict) -> list[str]:
    missing = []
    for d in t["deliverables"] or []:
        d = d.strip()
        if d.startswith("doc:"):
            kind = d[4:].strip()
            if not memory.current(t["project_id"], kind) and not (
                    kind == "lessons" and db.q1("SELECT id FROM documents WHERE kind = 'lessons' AND task_id = ?",
                                                (t["id"],))):
                missing.append(f"document of kind '{kind}' (write_document)")
        elif d.startswith("file:"):
            path = d[5:].strip()
            if not workspace.exists(t["project_id"], path):
                missing.append(f"workspace file '{path}' (write_file)")
    return missing


def validate_completion(t: dict, agent_id: str) -> list[str]:
    """Return what is still wrong; an empty list means the work can be accepted."""
    errors = [f"Missing deliverable: {m}" for m in check_deliverables(t)]
    k, pid = t["kind"], t["project_id"]
    if k == "evaluation" and project(pid)["status"] == "evaluation":
        errors.append("Record your decision with decide_project before completing.")
    if k == "planning":
        errors += validate_plan(pid)
    if k == "review":
        parent = tasks.get(t["parent_id"])
        if parent and parent["status"] == "under_review":
            errors.append(f"Give your verdict on {parent['id']} with review_work before completing.")
    if k in ("qa", "final_qa"):
        if not memory.current(pid, "test_report"):
            errors.append("Write a 'test_report' document with the results of every test run.")
    if k == "deployment":
        prod = db.q1("SELECT * FROM deployments WHERE project_id = ? AND environment = 'production' "
                     "ORDER BY ts DESC LIMIT 1", (pid,))
        if not prod or prod["status"] != "healthy":
            errors.append("Production is not deployed and healthy yet: deploy to staging, then production "
                          "(production requires approval), and confirm health.")
    if k == "final_approval" and project(pid)["status"] != "delivered":
        last = db.q1("SELECT * FROM decisions WHERE task_id = ? AND title LIKE 'Delivery%' ORDER BY ts DESC LIMIT 1",
                     (t["id"],))
        if not last:
            errors.append("Approve or reject the delivery with approve_delivery before completing.")
    if k == "conflict" and not db.q1("SELECT id FROM decisions WHERE task_id = ?", (t["id"],)):
        errors.append("Record how the conflict is resolved with record_decision before completing.")
    return errors


def validate_plan(pid: str) -> list[str]:
    ts = [t for t in tasks.project_tasks(pid) if t["kind"] in PLAN_KINDS and t["status"] != "cancelled"]
    by_id = {t["id"]: t for t in tasks.project_tasks(pid)}
    errors = []
    kinds = {t["kind"] for t in ts}
    for need in ("architecture", "data_model", "backend", "frontend", "qa", "deployment", "marketing"):
        if need not in kinds:
            errors.append(f"The plan has no '{need}' task.")
    for t in ts:
        allowed = KIND_ASSIGNEES.get(t["kind"])
        if allowed and t["assignee"] not in allowed:
            errors.append(f"{t['id']} ({t['kind']}) is assigned to {t['assignee']}; allowed: {', '.join(sorted(allowed))}.")
        if not t["deliverables"]:
            errors.append(f"{t['id']} has no deliverables.")
        if not t["completion_criteria"]:
            errors.append(f"{t['id']} has no completion criteria.")
        for d in t["depends_on"] or []:
            if d not in by_id:
                errors.append(f"{t['id']} depends on unknown task {d}.")
    cycle = tasks.has_cycle(pid)
    if cycle:
        errors.append("Dependency cycle: " + " → ".join(cycle))
        return errors
    arch = {t["id"] for t in ts if t["kind"] == "architecture"}
    builds = [t for t in ts if t["kind"] in BUILD_KINDS]
    for b in builds:
        if not (transitive_deps(b["id"], by_id) & arch):
            errors.append(f"{b['id']} ({b['kind']}) must depend on the architecture task.")
    for q in (t for t in ts if t["kind"] == "qa"):
        deps = transitive_deps(q["id"], by_id)
        missing = [b["id"] for b in builds if b["id"] not in deps]
        if missing:
            errors.append(f"QA task {q['id']} must depend on every build task; missing: {', '.join(missing)}.")
    qa_ids = {t["id"] for t in ts if t["kind"] == "qa"}
    for d in (t for t in ts if t["kind"] == "deployment"):
        if not (transitive_deps(d["id"], by_id) & qa_ids):
            errors.append(f"Deployment task {d['id']} must depend on the QA task.")
    return errors


def judge_if_needed(t: dict, run_id: str, routing: dict) -> list[str]:
    """Independent quality check of document deliverables produced by a
    less-than-top-tier model. Returns issues (empty = passed or skipped)."""
    if t["kind"] not in JUDGED_KINDS or t["judge_failures"] >= 2:
        return []
    from .judge import judge_documents
    docs = []
    for d in t["deliverables"] or []:
        if d.startswith("doc:"):
            kind = d[4:].strip()
            docs += memory.current(t["project_id"], kind) or db.q(
                "SELECT * FROM documents WHERE kind = ? AND task_id = ? AND status = 'current'", (kind, t["id"]))
    if not docs:
        return []
    passed, issues = judge_documents(t, docs, routing.get("models_used", []), run_id)
    if passed:
        return []
    db.update("tasks", t["id"], {"judge_failures": t["judge_failures"] + 1})
    record_quality(t, success=False, weight=0.5)
    routing["floor"] = float(routing.get("floor", 0)) + 1
    routing["sticky"] = None
    return [f"Quality check failed: {i}" for i in issues] or ["Quality check failed."]


# ---------------------------------------------------------------- completion

def finish(t: dict, agent_id: str, summary: str, deliverables: list[str]) -> None:
    """Accept validated work and advance the workflow."""
    pid, k = t["project_id"], t["kind"]
    db.update("tasks", t["id"], {"result_summary": summary[:8000], "outputs": deliverables})
    db.audit(agent_id, "task.submit", project_id=pid, task_id=t["id"], mode="autonomous", details=summary[:500])

    if k in REVIEWED_KINDS:
        tasks.transition(t["id"], "under_review", agent_id, "submitted for code review")
        tasks.create(
            project_id=pid, kind="review", assignee="reviewer", created_by="system", priority=t["priority"],
            parent_id=t["id"], milestone=t["milestone"], depends_on=[],
            title=f"Code review: {t['title']}"[:200],
            description=(f"Review the work submitted for {t['id']} ({t['kind']}) by {agent_id}.\n"
                         f"Developer's summary: {summary}\nDeliverables: {', '.join(deliverables)}\n"
                         "Check it against the task's completion criteria and the architecture, run the tests, "
                         "then call review_work with your verdict."),
            deliverables=[], completion_criteria=["review_work verdict recorded"],
        )
        return

    if k in ("qa", "final_qa"):
        open_defects = [d for d in tasks.project_tasks(pid)
                        if d["kind"] == "bugfix" and d["parent_id"] == t["id"] and d["status"] not in tasks.DONE_STATUSES]
        if open_defects:
            # Hold QA until the defects are fixed and reviewed, then re-run it to verify.
            cycles = t["qa_cycles"] + 1
            if cycles > settings.max_qa_cycles:
                tasks.transition(t["id"], "blocked", "system", "QA defect cycles exhausted",
                                 blocked_reason=f"Defects still open after {settings.max_qa_cycles} QA cycles")
                escalate_to_pm(t, f"QA has found defects in {settings.max_qa_cycles} consecutive cycles; "
                                  "decide whether to change approach, reassign, or escalate to the human.")
                return
            deps = list(dict.fromkeys((t["depends_on"] or []) + [d["id"] for d in open_defects]))
            tasks.transition(t["id"], "waiting", agent_id, f"waiting for {len(open_defects)} defect fix(es)",
                             depends_on=deps, qa_cycles=cycles, resume_run_id=None,
                             blocked_reason="Waiting for defect fixes: " + ", ".join(d["id"] for d in open_defects))
            tasks.add_feedback(t["id"], "system",
                               f"QA cycle {cycles}: you reported {len(open_defects)} defect(s) "
                               f"({', '.join(d['id'] for d in open_defects)}). They are now fixed and reviewed. "
                               "Verify each fix, rerun the full test suite (regression), and update the test report.")
            return

    tasks.transition(t["id"], "completed", agent_id, summary[:300])
    record_quality(t, success=True)
    after_completed(tasks.get(t["id"]), agent_id, summary)


def after_completed(t: dict, agent_id: str, summary: str) -> None:
    pid, k = t["project_id"], t["kind"]
    p = project(pid)
    if k == "intake":
        set_project(pid, "system", status="evaluation")
        est = tasks.create(
            project_id=pid, kind="estimate", assignee="finance", created_by="system", milestone="M0 Initiation",
            title="Project cost estimate",
            description=f"Estimate the cost of delivering this project. The client's budget is ${p['budget_usd']:.2f}.",
            deliverables=["doc:estimate"],
            completion_criteria=["Estimate gives a cost range with assumptions", "States whether it fits the budget"])
        tasks.create(
            project_id=pid, kind="evaluation", assignee="ceo", created_by="system", milestone="M0 Initiation",
            depends_on=[est["id"]], priority="high",
            title="Executive evaluation",
            description=("Evaluate whether the organisation should undertake this project, using the requirements "
                         "and the cost estimate. Decide with decide_project."),
            deliverables=[], completion_criteria=["Decision recorded with rationale and required departments"])
    elif k == "evaluation":
        if project(pid)["status"] == "planning":
            tasks.create(
                project_id=pid, kind="planning", assignee="pm", created_by="system", milestone="M0 Initiation",
                priority="high", title="Project planning",
                description=("Create the complete task plan for this project with create_task, following your "
                             "planning instructions. Then write a 'plan' document summarising milestones, tasks, "
                             "owners and dependencies, and complete this task. Completion validates the plan."),
                deliverables=["doc:plan"],
                completion_criteria=["Plan covers architecture, data model, backend, frontend, QA, deployment "
                                     "and marketing", "Dependencies are acyclic and complete",
                                     "Every task has deliverables and completion criteria"])
    elif k == "planning":
        add_delivery_tasks(pid)
        set_project(pid, "system", status="executing")
    elif k == "deployment":
        set_project(pid, "system", status="delivering")
    elif k == "info_request" and t["parent_id"]:
        parent = tasks.get(t["parent_id"])
        notify(pid, agent_id, parent["assignee"], f"Re: {t['title']}", summary, kind="report", task_id=parent["id"])
        if parent["status"] not in tasks.DONE_STATUSES:
            tasks.add_feedback(parent["id"], agent_id, f"Answer to your information request {t['id']}: {summary}")
    elif k == "blocker_resolution" and t["parent_id"]:
        parent = tasks.get(t["parent_id"])
        if parent and parent["status"] == "blocked":
            resume(parent["id"], agent_id, f"Blocker resolved by {agent_id}: {summary}")
    elif k == "conflict":
        notify(pid, "ceo", "all", f"Conflict resolved: {t['title']}", summary, kind="decision", task_id=t["id"])
    elif k == "capacity_review":
        notify(pid, "hr", "pm", "Capacity review", summary, kind="report", task_id=t["id"])
        notify(pid, "hr", "human", "Capacity review", summary, kind="report", task_id=t["id"])
    # Completion of anything may unblock the final delivery.
    if k == "final_approval" and project(pid)["status"] == "delivered":
        notify(pid, "ceo", "human", f"Project {pid} delivered",
               f"{p['name']} has been delivered to {p['client_name']}. The package (source code, documentation "
               "and project report) is available on the project page.", kind="notification")


def add_delivery_tasks(pid: str) -> None:
    plan = [t for t in tasks.project_tasks(pid) if t["kind"] in PLAN_KINDS and t["status"] != "cancelled"]
    all_ids = [t["id"] for t in plan]
    m = "M6 Delivery"
    fqa = tasks.create(project_id=pid, kind="final_qa", assignee="qa", created_by="system", milestone=m,
                       depends_on=all_ids, priority="high", title="Final quality report",
                       description=("Run the complete test suite against the production deployment's code and "
                                    "write the final quality report (kind 'test_report', title 'Final quality "
                                    "report'): every acceptance criterion with pass/fail and evidence."),
                       deliverables=["doc:test_report"],
                       completion_criteria=["Every acceptance criterion reported with evidence"])
    arch = tasks.create(project_id=pid, kind="final_arch_review", assignee="architect", created_by="system",
                        milestone=m, depends_on=all_ids, title="Final architecture review",
                        description="Review the completed system against the architecture and write an "
                                    "'architecture_review' document.",
                        deliverables=["doc:architecture_review"],
                        completion_criteria=["Conformance to the architecture assessed", "Deviations listed"])
    ver = tasks.create(project_id=pid, kind="delivery_verify", assignee="pm", created_by="system", milestone=m,
                       depends_on=[fqa["id"], arch["id"]], priority="high",
                       title="Verify milestones and prepare delivery",
                       description=("Verify every milestone is complete. Write the delivery report (kind "
                                    "'delivery') and the lessons learned document (kind 'lessons', scope "
                                    "'organisation')."),
                       deliverables=["doc:delivery", "doc:lessons"],
                       completion_criteria=["All milestones verified", "Delivery report written",
                                            "Lessons learned recorded for future projects"])
    tasks.create(project_id=pid, kind="final_approval", assignee="ceo", created_by="system", milestone=m,
                 depends_on=[ver["id"]], priority="critical", title="Final approval of the deliverable",
                 description=("Review the delivery report, the final quality report and the architecture review. "
                              "Approve or reject the delivery with approve_delivery."),
                 deliverables=[], completion_criteria=["Delivery approved or rejected with reasons"])


# ---------------------------------------------------------------- reviews, defects, escalation

def review_verdict(review_task: dict, reviewer: str, verdict: str, summary: str, issues: list[str]) -> str:
    parent = tasks.get(review_task["parent_id"])
    pid = parent["project_id"]
    if verdict == "approve":
        tasks.transition(parent["id"], "approved", reviewer, f"review approved: {summary[:200]}")
        tasks.transition(parent["id"], "completed", "system", "approved work accepted")
        record_quality(parent, success=True)
        after_completed(tasks.get(parent["id"]), parent["assignee"], parent["result_summary"])
        notify(pid, reviewer, parent["assignee"], f"Approved: {parent['title']}", summary, kind="review",
               task_id=parent["id"])
        return f"{parent['id']} approved and completed."
    cycles = parent["review_cycles"] + 1
    record_quality(parent, success=False)
    feedback = summary + ("\nIssues to fix:\n" + "\n".join(f"- {i}" for i in issues) if issues else "")
    notify(pid, reviewer, parent["assignee"], f"Changes requested: {parent['title']}", feedback, kind="review",
           task_id=parent["id"])
    if cycles > settings.max_review_cycles:
        tasks.transition(parent["id"], "blocked", reviewer, "review cycles exhausted", review_cycles=cycles,
                         blocked_reason=f"Rejected in {cycles} reviews")
        escalate_to_pm(parent, f"Code review rejected {parent['id']} {cycles} times. Latest feedback:\n{feedback}")
        return f"Changes requested. {parent['id']} has been rejected {cycles} times and is escalated to the PM."
    tasks.add_feedback(parent["id"], reviewer, f"Code review (cycle {cycles}) requested changes:\n{feedback}")
    tasks.transition(parent["id"], "assigned", reviewer, "changes requested", review_cycles=cycles,
                     resume_run_id=None)
    escalate_task(parent["id"], 1, "code review requested changes")
    return f"Changes requested; {parent['id']} goes back to {parent['assignee']} (review cycle {cycles})."


def report_defect(qa_task: dict, *, title: str, assignee: str, severity: str, details: str) -> dict:
    pid = qa_task["project_id"]
    bug = tasks.create(
        project_id=pid, kind="bugfix", assignee=assignee, created_by="qa", parent_id=qa_task["id"],
        priority={"critical": "critical", "high": "high"}.get(severity, "medium"), milestone="M4 Quality",
        title=f"Fix defect: {title}"[:200],
        description=f"Defect reported by QA in {qa_task['id']} (severity {severity}).\n\n{details}\n\n"
                    "Fix the root cause, add or update a test that reproduces it, and run the tests.",
        deliverables=[], completion_criteria=["The reproduction steps no longer fail",
                                              "A regression test covers the defect", "All tests pass"])
    memory.write(project_id=pid, kind="defect", title=f"{bug['id']}: {title}", content=details, author="qa",
                 task_id=qa_task["id"])
    notify(pid, "qa", assignee, f"Defect {bug['id']}: {title}", details, kind="defect", task_id=bug["id"])
    # The developer's earlier work had this defect: count it against the models that wrote it.
    for t in tasks.project_tasks(pid):
        if t["assignee"] == assignee and t["kind"] in BUILD_KINDS | {"bugfix"} and t["status"] == "completed":
            record_quality(t, success=False, weight=0.3)
    return bug


def escalate_to_pm(t: dict, reason: str) -> None:
    pid = t["project_id"]
    if t["kind"] == "blocker_resolution":
        # Never open a blocker task for a blocker task: each would get a fresh parent,
        # dodge max_blocker_resolutions and chain forever. The human was already told.
        db.audit("system", "escalate.human", project_id=pid, task_id=t["id"], mode="system", details=reason[:500])
        return
    owner = "ceo" if t["assignee"] == "pm" else "pm"
    existing = db.q1("SELECT id FROM tasks WHERE kind = 'blocker_resolution' AND parent_id = ? AND status NOT IN "
                     "('completed','cancelled')", (t["id"],))
    if existing:
        return
    earlier = db.scalar("SELECT COUNT(*) FROM tasks WHERE kind = 'blocker_resolution' AND parent_id = ?", (t["id"],))
    if earlier >= settings.max_blocker_resolutions:
        # The organisation has tried; stop the loop and hand it to the human.
        cur = tasks.get(t["id"])
        if cur["status"] == "blocked":
            db.update("tasks", t["id"], {"blocked_reason": f"Needs human intervention (blocked {earlier + 1} times): "
                                                           f"{reason[:400]}"})
        notify(pid, "system", "human", f"{t['id']} needs your intervention",
               f"{t['title']} has been blocked {earlier + 1} times and the agents could not resolve it.\n"
               f"Latest reason: {reason}\nRetry it with a note, reassign it, or cancel it.",
               kind="escalation", task_id=t["id"])
        db.audit("system", "escalate.human", project_id=pid, task_id=t["id"], mode="system", details=reason[:500])
        return
    tasks.create(
        project_id=pid, kind="blocker_resolution", assignee=owner, created_by="system", parent_id=t["id"],
        priority="high", milestone=t["milestone"], title=f"Resolve blocker on {t['id']}: {t['title']}"[:200],
        description=(f"Task {t['id']} ({t['kind']}, assigned to {t['assignee']}) is blocked.\nReason: {reason}\n"
                     "Investigate (get_task, messages, documents) and unblock it: clarify, reassign, adjust within "
                     "the approved requirements, or request human approval. Use update_task to set it back to "
                     "'assigned' with a note, or cancel it if it is no longer needed."),
        deliverables=[], completion_criteria=["The blocked task is unblocked, reassigned or cancelled"])
    notify(pid, "system", owner, f"Blocker on {t['id']}", reason, kind="escalation", task_id=t["id"])
    notify(pid, "system", "human", f"Escalation: {t['id']} is blocked", reason, kind="escalation", task_id=t["id"])


def models_unavailable(t: dict, error: str) -> None:
    """No model could serve the run. Requeue the task untouched and pause the project
    until a human fixes keys or waits out the rate limits, then resumes it."""
    pid = t["project_id"]
    tasks.transition(t["id"], "assigned", "system", f"no model available; requeued: {error[:200]}")
    p = project(pid)
    if p["paused"]:
        return                            # another run already paused it and told the human
    set_project(pid, "system", paused=1,
                pause_reason="No AI model is reachable (missing API keys or every provider rate-limited). "
                             "Check the Model Router page, then resume the project.")
    notify(pid, "system", "human", f"{pid} paused: no AI model available",
           f"Work on {p['name']} is paused because no model could serve {t['id']}.\nLast error: {error[:1000]}\n"
           "Add or fix API keys (then restart the backend or press Refresh on the Model Router page), or wait for "
           "rate limits to reset, then resume the project.", kind="escalation", task_id=t["id"])
    db.audit("system", "project.pause", project_id=pid, task_id=t["id"], mode="system", details=error[:500])


def task_failed(t: dict, error: str) -> None:
    """A run failed. Retry (with a stronger model) or give up and escalate."""
    attempts = t["attempts"] + 1
    if attempts < settings.max_task_attempts:
        tasks.transition(t["id"], "assigned", "system", f"attempt {attempts} failed; retrying: {error[:200]}",
                         attempts=attempts)
        escalate_task(t["id"], 1, f"run failed: {error[:120]}")
        return
    tasks.transition(t["id"], "failed", "system", f"failed after {attempts} attempts: {error[:300]}",
                     attempts=attempts, blocked_reason=error[:500])
    notify(t["project_id"], "system", "human", f"Task {t['id']} failed",
           f"{t['title']} failed {attempts} times. Last error: {error}\nRetry it from the dashboard, reassign it, "
           "or cancel it.", kind="escalation", task_id=t["id"])
    escalate_to_pm(t, f"Task failed {attempts} times. Last error: {error[:1000]}")


def check_project_progress(pid: str) -> None:
    """Housekeeping the scheduler runs each tick."""
    p = project(pid)
    if p["status"] in ("delivered", "rejected", "cancelled", "failed") or p["paused"]:
        return
    backed_up = db.q("SELECT assignee, COUNT(*) AS n FROM tasks WHERE project_id = ? AND status = 'assigned' "
                     "GROUP BY assignee HAVING n >= 5", (pid,))
    if backed_up and not db.q1("SELECT id FROM tasks WHERE project_id = ? AND kind = 'capacity_review' AND "
                               "created_at > datetime('now', '-1 hour')", (pid,)):
        queues = ", ".join(f"{r['assignee']} ({r['n']} queued)" for r in backed_up)
        tasks.create(project_id=pid, kind="capacity_review", assignee="hr", created_by="system", priority="medium",
                     title="Capacity review: work is queuing", description=(
                         f"These agents have a backlog in {pid}: {queues}. Use workload_report, identify the capacity "
                         "limitation, reassign tasks to another agent whose role covers the work if one exists, and "
                         "summarise your findings and recommendations (for example raising an agent's capacity)."),
                     deliverables=[], completion_criteria=["Backlog explained", "Reassignments or recommendations made"])
    spent = db.scalar("SELECT COALESCE(SUM(cost_usd),0) FROM llm_calls WHERE project_id = ?", (pid,)) or 0
    if spent >= p["budget_usd"]:
        set_project(pid, "finance", paused=1, pause_reason=f"Budget of ${p['budget_usd']:.2f} reached "
                                                           f"(spent ${spent:.2f}). Raise the budget to continue.")
        notify(pid, "finance", "human", f"Budget reached on {pid}",
               f"{p['name']} has spent ${spent:.2f} of its ${p['budget_usd']:.2f} budget and is paused. "
               "Raise the budget on the project page to resume.", kind="escalation")

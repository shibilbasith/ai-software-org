"""The scheduler: dispatches ready tasks to agents.

Every tick it (1) releases 'waiting' tasks whose dependencies are now done,
(2) runs housekeeping per project (budget), and (3) starts runs for tasks that
are assigned, whose dependencies are satisfied, whose project is not paused,
and whose agent is active and has spare capacity — highest priority first,
bounded by max_parallel_runs.
"""

import logging
import threading
from concurrent.futures import ThreadPoolExecutor

from . import db, tasks, workflow
from .config import settings

log = logging.getLogger(__name__)
PRIORITY = {"critical": 0, "high": 1, "medium": 2, "low": 3}
KIND_ORDER = {"review": 0, "bugfix": 1, "approval_review": 1, "blocker_resolution": 1, "conflict": 1}


class Scheduler:
    def __init__(self) -> None:
        self.pool = ThreadPoolExecutor(max_workers=settings.max_parallel_runs, thread_name_prefix="agent")
        self.running: dict[str, object] = {}      # task id -> future
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None

    def start(self) -> None:
        self.thread = threading.Thread(target=self._loop, name="scheduler", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        self.pool.shutdown(wait=False, cancel_futures=True)

    def _loop(self) -> None:
        while not self.stop_event.wait(settings.scheduler_interval_s):
            try:
                self.tick()
            except Exception:  # keep scheduling even if one tick fails
                log.exception("scheduler tick failed")

    def busy(self) -> list[str]:
        with self.lock:
            return [t for t, f in self.running.items() if not f.done()]

    def tick(self) -> int:
        with self.lock:
            self.running = {t: f for t, f in self.running.items() if not f.done()}
        for t in db.q("SELECT * FROM tasks WHERE status = 'waiting'"):
            if tasks.deps_satisfied(t):
                tasks.transition(t["id"], "assigned", "system", "dependencies complete")
        live = db.q("SELECT id FROM projects WHERE status NOT IN ('delivered','rejected','cancelled','failed')")
        for p in live:
            workflow.check_project_progress(p["id"])

        ready = db.q(
            "SELECT t.* FROM tasks t JOIN projects p ON p.id = t.project_id JOIN agents a ON a.id = t.assignee "
            "WHERE t.status = 'assigned' AND p.paused = 0 AND a.status = 'active' "
            "AND p.status NOT IN ('delivered','rejected','cancelled','failed')")
        ready = [t for t in ready if tasks.deps_satisfied(t)]
        ready.sort(key=lambda t: (KIND_ORDER.get(t["kind"], 2), PRIORITY.get(t["priority"], 2), t["created_at"]))
        load = {r["assignee"]: r["n"] for r in db.q(
            "SELECT assignee, COUNT(*) AS n FROM tasks WHERE status = 'in_progress' GROUP BY assignee")}
        caps = {a["id"]: a["capacity"] for a in db.q("SELECT id, capacity FROM agents")}
        started = 0
        for t in ready:
            with self.lock:
                if len(self.running) >= settings.max_parallel_runs:
                    break
                if t["id"] in self.running:
                    continue
                if load.get(t["assignee"], 0) >= caps.get(t["assignee"], 1):
                    continue
                load[t["assignee"]] = load.get(t["assignee"], 0) + 1
                self.running[t["id"]] = self.pool.submit(self._run, t["id"])
                started += 1
        return started

    def _run(self, task_id: str) -> None:
        from .runtime import run_task
        try:
            run_task(task_id)
        except Exception as e:  # a crash in one run must not take down the organisation
            log.exception("run for %s crashed", task_id)
            t = tasks.get(task_id)
            if t and t["status"] == "in_progress":
                for r in db.q("SELECT id FROM runs WHERE task_id = ? AND status = 'running'", (task_id,)):
                    db.update("runs", r["id"], {"status": "failed", "error": f"crash: {e}"[:2000], "ended_at": db.now()})
                workflow.task_failed(t, f"internal error: {e}")
        finally:
            db.close_thread_connection()

    def run_until_idle(self, max_ticks: int = 10_000) -> None:
        """Synchronous driver for tests and scripts."""
        import time
        for _ in range(max_ticks):
            started = self.tick()
            if not started and not self.busy():
                return
            time.sleep(0.01)


scheduler = Scheduler()

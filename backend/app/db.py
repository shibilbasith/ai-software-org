"""SQLite persistence: schema, connection handling and small query helpers.

Everything the organisation knows lives here, so a restart loses nothing:
agents, projects, tasks and their history, messages, documents (organisational
memory, full-text indexed), decisions, approvals, agent runs (including the
full model conversation, so interrupted work resumes instead of restarting),
and the audit log.
"""

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

from .config import settings

_local = threading.local()
_write_lock = threading.RLock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    department TEXT NOT NULL,
    role TEXT NOT NULL,
    responsibilities TEXT NOT NULL,      -- JSON list
    tools TEXT NOT NULL,                 -- JSON list of tool names
    permissions TEXT NOT NULL,           -- JSON {action: mode}
    status TEXT NOT NULL DEFAULT 'active',  -- active | paused | terminated
    capacity INTEGER NOT NULL DEFAULT 1,
    effort TEXT NOT NULL DEFAULT 'medium',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    client_name TEXT NOT NULL,
    client_contact TEXT NOT NULL DEFAULT '',
    request TEXT NOT NULL,
    status TEXT NOT NULL,                -- intake | awaiting_client | evaluation | planning |
                                         -- executing | delivering | delivered | rejected |
                                         -- failed | cancelled
    paused INTEGER NOT NULL DEFAULT 0,
    pause_reason TEXT NOT NULL DEFAULT '',
    budget_usd REAL NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    workspace_dir TEXT NOT NULL DEFAULT '',   -- absolute path of the project's code folder
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    delivered_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    kind TEXT NOT NULL,
    assignee TEXT REFERENCES agents(id),
    priority TEXT NOT NULL DEFAULT 'medium',
    status TEXT NOT NULL,                -- created | assigned | in_progress | under_review |
                                         -- approved | completed | waiting | blocked | failed | cancelled
    depends_on TEXT NOT NULL DEFAULT '[]',
    deliverables TEXT NOT NULL DEFAULT '[]',
    completion_criteria TEXT NOT NULL DEFAULT '[]',
    milestone TEXT NOT NULL DEFAULT '',
    parent_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    review_cycles INTEGER NOT NULL DEFAULT 0,
    qa_cycles INTEGER NOT NULL DEFAULT 0,
    escalation REAL NOT NULL DEFAULT 0,  -- raises the model-capability bar for this task
    judge_failures INTEGER NOT NULL DEFAULT 0,
    feedback TEXT NOT NULL DEFAULT '[]', -- JSON list of notes the next attempt must see
    result_summary TEXT NOT NULL DEFAULT '',
    outputs TEXT NOT NULL DEFAULT '[]',
    blocked_reason TEXT NOT NULL DEFAULT '',
    resume_run_id TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS ix_tasks_status ON tasks(status);

CREATE TABLE IF NOT EXISTS task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    actor TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT,
    note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_task_events_task ON task_events(task_id);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    task_id TEXT,
    from_agent TEXT NOT NULL,
    to_agent TEXT NOT NULL,              -- agent id, 'human', or 'dept:<department>'
    kind TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_messages_to ON messages(to_agent, read);

CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    project_id TEXT,                     -- NULL = organisation-wide knowledge
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'current',  -- current | superseded | proposed
    task_id TEXT,
    ts TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
    title, content, kind UNINDEXED, doc_id UNINDEXED, project_id UNINDEXED
);

CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    task_id TEXT,
    agent TEXT NOT NULL,
    title TEXT NOT NULL,
    decision TEXT NOT NULL,
    rationale TEXT NOT NULL,
    mode TEXT NOT NULL,                  -- autonomous | approved | rejected | human
    ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    task_id TEXT,
    run_id TEXT,
    requested_by TEXT NOT NULL,
    approver TEXT NOT NULL,              -- human | ceo
    action TEXT NOT NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',  -- the exact tool call to execute if approved
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decision_note TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL DEFAULT '',
    ts TEXT NOT NULL,
    decided_at TEXT
);

CREATE TABLE IF NOT EXISTS clarifications (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT,
    question TEXT NOT NULL,
    answer TEXT,
    status TEXT NOT NULL DEFAULT 'open', -- open | answered
    ts TEXT NOT NULL,
    answered_at TEXT
);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    project_id TEXT,
    status TEXT NOT NULL,                -- running | completed | waiting | paused | failed | terminated
    turns INTEGER NOT NULL DEFAULT 0,
    messages TEXT NOT NULL DEFAULT '[]', -- the full model conversation (JSON)
    routing TEXT NOT NULL DEFAULT '{}',  -- router state: sticky model, escalation floor, models used
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    last_activity TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    ended_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_runs_task ON runs(task_id);

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    project_id TEXT,
    task_id TEXT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT '',       -- autonomous | approval:ceo | approval:human | approved | prohibited | system | human
    outcome TEXT NOT NULL DEFAULT 'ok',  -- ok | denied | pending | error
    details TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_audit_project ON audit_log(project_id);

CREATE TABLE IF NOT EXISTS deployments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    environment TEXT NOT NULL,
    version TEXT NOT NULL,
    status TEXT NOT NULL,
    path TEXT NOT NULL,
    health TEXT NOT NULL DEFAULT '',
    deployed_by TEXT NOT NULL,
    ts TEXT NOT NULL
);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def conn() -> sqlite3.Connection:
    c = getattr(_local, "conn", None)
    if c is None:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(settings.db_path, timeout=30, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA busy_timeout=30000")
        c.execute("PRAGMA foreign_keys=ON")
        _local.conn = c
    return c


def close_thread_connection() -> None:
    c = getattr(_local, "conn", None)
    if c is not None:
        c.close()
        _local.conn = None


def init() -> None:
    with _write_lock:
        conn().executescript(SCHEMA)
        cols = {r[1] for r in conn().execute("PRAGMA table_info(projects)").fetchall()}
        if "workspace_dir" not in cols:
            conn().execute("ALTER TABLE projects ADD COLUMN workspace_dir TEXT NOT NULL DEFAULT ''")
        # Projects from before folders were configurable live in <data>/workspaces/<id>.
        conn().execute("UPDATE projects SET workspace_dir = ? || '/' || id WHERE workspace_dir = ''",
                       (str(settings.workspaces_dir),))
        conn().commit()


@contextmanager
def tx():
    """Serialise writes across threads; commit on success, roll back on error."""
    with _write_lock:
        c = conn()
        try:
            yield c
            c.commit()
        except Exception:
            c.rollback()
            raise


JSON_COLUMNS = {
    "responsibilities", "tools", "permissions", "depends_on", "deliverables",
    "completion_criteria", "feedback", "outputs", "payload", "messages", "routing",
}


def row(r: sqlite3.Row | None, *, keep_messages: bool = False) -> dict | None:
    if r is None:
        return None
    d = dict(r)
    for k in list(d):
        if k in JSON_COLUMNS and isinstance(d[k], str):
            if k == "messages" and not keep_messages:
                d.pop(k)
                continue
            try:
                d[k] = json.loads(d[k])
            except json.JSONDecodeError:
                pass
    return d


def q(sql: str, params: tuple | list = (), **kw) -> list[dict]:
    return [row(r, **kw) for r in conn().execute(sql, params).fetchall()]


def q1(sql: str, params: tuple | list = (), **kw) -> dict | None:
    return row(conn().execute(sql, params).fetchone(), **kw)


def scalar(sql: str, params: tuple | list = ()) -> Any:
    r = conn().execute(sql, params).fetchone()
    return None if r is None else r[0]


def dumps(v: Any) -> str:
    return json.dumps(v, ensure_ascii=False, default=str)


def next_id(prefix: str, width: int = 4) -> str:
    with tx() as c:
        c.execute(
            "INSERT INTO counters(name, value) VALUES (?, 1) "
            "ON CONFLICT(name) DO UPDATE SET value = value + 1",
            (prefix,),
        )
        n = c.execute("SELECT value FROM counters WHERE name = ?", (prefix,)).fetchone()[0]
    return f"{prefix}-{n:0{width}d}"


def insert(table: str, values: dict) -> None:
    cols = list(values)
    vals = [dumps(v) if isinstance(v, (list, dict)) else v for v in values.values()]
    with tx() as c:
        c.execute(
            f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
            vals,
        )


def update(table: str, key: str, values: dict, key_col: str = "id") -> None:
    if not values:
        return
    sets = ", ".join(f"{k} = ?" for k in values)
    vals = [dumps(v) if isinstance(v, (list, dict)) else v for v in values.values()]
    with tx() as c:
        c.execute(f"UPDATE {table} SET {sets} WHERE {key_col} = ?", [*vals, key])


def audit(actor: str, action: str, *, project_id: str | None = None, task_id: str | None = None,
          mode: str = "", outcome: str = "ok", details: str = "") -> None:
    insert("audit_log", {
        "ts": now(), "project_id": project_id, "task_id": task_id, "actor": actor,
        "action": action, "mode": mode, "outcome": outcome, "details": details[:4000],
    })

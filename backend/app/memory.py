"""Organisational memory: versioned documents with full-text search.

Project documents (requirements, architecture, test reports ...) are scoped to
a project. Organisation-wide knowledge (lessons learned, client profiles) has
project_id NULL and is visible to every project.
"""

import re

from . import db

ORG_KINDS = {"lessons", "client_info", "policy"}


def write(*, project_id: str | None, kind: str, title: str, content: str, author: str,
          task_id: str | None = None, scope: str = "project", status: str = "current") -> dict:
    pid = None if scope == "organisation" else project_id
    prev = db.q1(
        "SELECT * FROM documents WHERE kind = ? AND title = ? AND status = 'current' AND "
        "(project_id IS ? OR project_id = ?) ORDER BY version DESC LIMIT 1",
        (kind, title, pid, pid),
    )
    version = (prev["version"] + 1) if prev else 1
    doc_id = db.next_id("DOC")
    with db.tx() as c:
        if prev and status == "current":
            c.execute("UPDATE documents SET status = 'superseded' WHERE id = ?", (prev["id"],))
        c.execute(
            "INSERT INTO documents (id, project_id, kind, title, content, author, version, status, task_id, ts) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            (doc_id, pid, kind, title, content, author, version, status, task_id, db.now()),
        )
        c.execute(
            "INSERT INTO documents_fts (title, content, kind, doc_id, project_id) VALUES (?,?,?,?,?)",
            (title, content, kind, doc_id, pid),
        )
    return {"id": doc_id, "kind": kind, "title": title, "version": version, "project_id": pid}


def current(project_id: str, kind: str) -> list[dict]:
    return db.q("SELECT * FROM documents WHERE project_id = ? AND kind = ? AND status = 'current' ORDER BY ts",
                (project_id, kind))


def get(doc_id: str) -> dict | None:
    return db.q1("SELECT * FROM documents WHERE id = ?", (doc_id,))


def listing(project_id: str | None, kind: str | None = None, include_org: bool = True) -> list[dict]:
    sql = ("SELECT id, project_id, kind, title, author, version, status, task_id, ts, length(content) AS chars "
           "FROM documents WHERE status != 'superseded' AND (project_id = ?")
    params: list = [project_id]
    sql += " OR project_id IS NULL)" if include_org else ")"
    if kind:
        sql += " AND kind = ?"
        params.append(kind)
    return db.q(sql + " ORDER BY ts", params)


def _fts_query(text: str) -> str:
    words = [w for w in re.findall(r"[A-Za-z0-9_]{2,}", text.lower())][:12]
    return " OR ".join(f'"{w}"' for w in words)


def search(query: str, project_id: str | None, limit: int = 8, kind: str | None = None) -> list[dict]:
    fq = _fts_query(query)
    if not fq:
        return []
    sql = (
        "SELECT d.id, d.project_id, d.kind, d.title, d.author, d.version, d.ts, "
        "snippet(documents_fts, 1, '[', ']', ' … ', 24) AS snippet "
        "FROM documents_fts JOIN documents d ON d.id = documents_fts.doc_id "
        "WHERE documents_fts MATCH ? AND d.status != 'superseded' "
        "AND (d.project_id IS NULL OR d.project_id = ? OR d.kind IN ('lessons', 'client_info'))"
    )
    params: list = [fq, project_id]
    if kind:
        sql += " AND d.kind = ?"
        params.append(kind)
    sql += " ORDER BY bm25(documents_fts) LIMIT ?"
    params.append(limit)
    return db.q(sql, params)

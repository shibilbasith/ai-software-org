"""Quick Build: prompt in, working web app out, straight into a folder on this machine.

No organisation workflow (no intake, estimates, approvals, reviews or QA stages). A
build is:

  plan       one model call splits the request into parts that can be built at the
             same time and pins down everything they share (file names, ids, class
             names, design tokens, API routes, data shapes). Skipped in "single" mode.
  build      one builder per part, all running in parallel; each owns its files.
  integrate  (only when there were several parts) one short pass that checks the
             parts fit together and fixes mismatches.

Follow-up messages ("make the header sticky") run one builder on the existing folder.
Every model call goes through the cost-aware router, so free models are used first and
rate limits / outages fall through to the next model or key automatically.
"""

import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import db, workspace
from .config import settings
from .llm import LLMError, NoModelAvailable
from .router import get_router
from .runtime import compact_history

log = logging.getLogger(__name__)

MAX_PARTS = 4
BUILDER_TURNS = 30          # single builder / follow-ups
PART_TURNS = 14             # one part of a parallel build
INTEGRATOR_TURNS = 10
COMMAND_TIMEOUT_S = 60
NO_MODEL_WAITS_S = (10, 25, 45)   # waits before retrying a turn no model could take
ACTIVE = ("queued", "planning", "building", "integrating")

SCHEMA = """
CREATE TABLE IF NOT EXISTS builds (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    folder TEXT NOT NULL,
    mode TEXT NOT NULL,                 -- auto | single | parallel
    status TEXT NOT NULL,               -- queued | planning | building | integrating | done | failed | cancelled
    prompt TEXT NOT NULL,               -- the first request
    build_plan TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    cost_usd REAL NOT NULL DEFAULT 0,
    rounds INTEGER NOT NULL DEFAULT 1,  -- first request + follow-ups
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
);
CREATE TABLE IF NOT EXISTS build_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    build_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    worker TEXT NOT NULL,
    kind TEXT NOT NULL,                 -- request | plan | model | file | command | note | done | error
    text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_build_events ON build_events(build_id, id);
"""


class BuildError(Exception):
    pass


_cancel: set[str] = set()
_lock = threading.Lock()


def init() -> None:
    with db.tx() as c:
        c.executescript(SCHEMA)
    # Builds cut off by a restart cannot resume mid-turn; the folder keeps what was written.
    with db.tx() as c:
        c.execute("UPDATE builds SET status = 'failed', error = 'Interrupted by a restart. Send a follow-up to continue.', "
                  "finished_at = ? WHERE status IN ('queued', 'planning', 'building', 'integrating')", (db.now(),))


# ---------------------------------------------------------------- records

def get(build_id: str) -> dict | None:
    b = db.q1("SELECT * FROM builds WHERE id = ?", (build_id,))
    if b:
        try:
            b["build_plan"] = json.loads(b["build_plan"]) if b["build_plan"] else None
        except json.JSONDecodeError:
            b["build_plan"] = None
    return b


def listing(limit: int = 100) -> list[dict]:
    return db.q("SELECT id, name, folder, mode, status, prompt, summary, error, cost_usd, rounds, created_at, "
                "updated_at, finished_at FROM builds ORDER BY created_at DESC LIMIT ?", (limit,))


def events(build_id: str, after: int = 0) -> list[dict]:
    return db.q("SELECT * FROM build_events WHERE build_id = ? AND id > ? ORDER BY id LIMIT 2000", (build_id, after))


def event(build_id: str, worker: str, kind: str, text: str) -> None:
    db.insert("build_events", {"build_id": build_id, "ts": db.now(), "worker": worker, "kind": kind,
                               "text": text[:4000]})


def _set(build_id: str, **fields) -> None:
    db.update("builds", build_id, {**fields, "updated_at": db.now()})


def _add_cost(build_id: str, usd: float) -> None:
    if usd:
        with db.tx() as c:
            c.execute("UPDATE builds SET cost_usd = cost_usd + ? WHERE id = ?", (usd, build_id))


# ---------------------------------------------------------------- folder access

def files(folder: Path) -> list[dict]:
    out = []
    if not folder.exists():
        return out
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = sorted(d for d in dirnames if d not in workspace.IGNORED_DIRS and not d.startswith("."))
        for f in sorted(filenames):
            p = Path(dirpath) / f
            out.append({"path": str(p.relative_to(folder)), "bytes": p.stat().st_size})
        if len(out) > 2000:
            break
    return out


def resolve(folder: Path, rel: str) -> Path:
    base = folder.resolve()
    target = (base / (rel or "").strip().lstrip("/")).resolve()
    if target != base and base not in target.parents:
        raise BuildError(f"'{rel}' is outside the project folder")
    return target


# ---------------------------------------------------------------- prompts

BUILDER_SYSTEM = """You are a senior full-stack web developer and designer. You build directly in a folder on the user's machine, quickly and completely, using the tools. No meetings, no plans for later: write the real thing now.

How to build:
- Default stack: plain HTML + CSS + vanilla JavaScript with no build step, so it works by opening index.html. Front-end-only apps keep their data in localStorage.
- If the request needs a server (shared data, accounts, an API), write a dependency-free backend: Python standard library (http.server + sqlite3 or a JSON file) or Node's built-in http module, plus the frontend, and a README.md saying how to run it. Use a framework (React, Express, Flask, Tailwind build, ...) only if the user asked for it; then write package.json / requirements.txt and put the install command in the README, because you cannot install packages yourself. Loading a library or Google Font from a CDN with a <script>/<link> tag is fine.
- Use relative paths for every link, script, stylesheet and image ("styles.css", not "/styles.css") so the site works opened from disk and in the preview.
- Make it look professionally designed: a coherent colour palette and type scale, consistent spacing, real content written for this request (no lorem ipsum, no "TODO", no placeholders), hover/focus states, smooth but restrained motion, mobile-first responsive layout, semantic accessible HTML. Images: inline SVG, CSS gradients/shapes, or https://picsum.photos/<w>/<h> URLs.
- Complete, working code only. Keep each file under about 400 lines; split bigger things into more files so no response gets cut off.
- Commands: you may run checks such as `node --check app.js`, `python -m py_compile server.py`, `python -m pytest`, `node --test`, `ls`, `grep`. Never start a server or any long-running process.
- Speed matters: write each file once, completely, then move on. Do not create test pages, harnesses, scratch or check files, and do not re-read files you just wrote. One syntax check per script is enough.
- As soon as your files are written and checked, call finish with 2-4 sentences: what you built and how to open or run it."""

PLANNER_SYSTEM = """You are a tech lead splitting a small web-app request so several developers can build it AT THE SAME TIME without waiting for each other. Call submit_plan once.

Rules:
- Default stack: plain HTML/CSS/vanilla JS, no build step (localStorage for data). Add a dependency-free backend (Python stdlib or Node built-in http) only if the request needs a server. Use a framework only if the user asked for one.
- Every file belongs to exactly one part. Typical splits: a landing page -> (1) index.html structure and all copy, (2) styles.css, (3) script.js interactions; a multi-page site -> one part per page group plus one for the shared stylesheet; an app with a server -> frontend vs backend.
- shared_spec is the contract the parts build against, so it must pin down EVERYTHING they depend on each other for: every file name; page sections in order; the exact CSS class names and element ids each part will use; design tokens (colours as hex, fonts, spacing, radii); JS hooks (ids/data- attributes); data shapes and localStorage keys; API routes with request/response JSON. Be concrete and complete; nobody can ask questions later.
- Instructions per part: what to build and the quality bar, in a few sentences."""

PLAN_TOOL = {
    "name": "submit_plan",
    "description": "Submit the build plan.",
    "input_schema": {
        "type": "object",
        "properties": {
            "app_name": {"type": "string", "description": "Short name for the app."},
            "stack": {"type": "string", "description": "One line: the technologies used."},
            "shared_spec": {"type": "string", "description": "The full contract every part builds against."},
            "parts": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "files": {"type": "array", "items": {"type": "string"}},
                        "instructions": {"type": "string"},
                    },
                    "required": ["title", "files", "instructions"],
                },
            },
        },
        "required": ["app_name", "stack", "shared_spec", "parts"],
    },
}

S = {"type": "string"}
BUILDER_TOOLS = [
    {"name": "list_files", "description": "List the files in the project folder.",
     "input_schema": {"type": "object", "properties": {}}},
    {"name": "read_file", "description": "Read a text file from the project folder.",
     "input_schema": {"type": "object", "properties": {"path": S}, "required": ["path"]}},
    {"name": "write_file", "description": "Create or overwrite a file (complete contents) in the project folder.",
     "input_schema": {"type": "object", "properties": {"path": S, "content": S}, "required": ["path", "content"]}},
    {"name": "delete_file", "description": "Delete a file from the project folder.",
     "input_schema": {"type": "object", "properties": {"path": S}, "required": ["path"]}},
    {"name": "run_command", "description": "Run a check command in the project folder (no shell operators, "
                                           "never a server): node --check f.js, python -m py_compile f.py, "
                                           "python -m pytest, node --test, ls, grep ...",
     "input_schema": {"type": "object", "properties": {"command": S}, "required": ["command"]}},
    {"name": "finish", "description": "Call when the work is complete and checked.",
     "input_schema": {"type": "object", "properties": {"summary": S}, "required": ["summary"]}},
]


def _file_listing(folder: Path, limit: int = 200) -> str:
    fs = files(folder)
    if not fs:
        return "(empty)"
    return "\n".join(f"- {f['path']} ({f['bytes']} B)" for f in fs[:limit]) + (
        f"\n… and {len(fs) - limit} more" if len(fs) > limit else "")


# ---------------------------------------------------------------- one builder

class Builder:
    """One agent loop writing into the folder. `owned` / `foreign` enforce the part split."""

    def __init__(self, build_id: str, name: str, folder: Path, task: str, *, owned: set[str] | None = None,
                 foreign: dict[str, str] | None = None, max_turns: int = BUILDER_TURNS,
                 in_use: dict[str, str] | None = None):
        self.build_id, self.name, self.folder, self.task = build_id, name, folder, task
        # Shared between parallel builders: builder name -> model it is on. Each builder
        # prefers a model the others are not using, spreading load over providers' rate limits.
        self.in_use = in_use if in_use is not None else {}
        self.owned, self.foreign = owned or set(), foreign or {}
        self.max_turns = max_turns
        self.finished = False
        self.summary = ""
        self.written: set[str] = set()

    def _tool(self, name: str, inp: dict) -> tuple[str, bool]:
        try:
            if name == "list_files":
                return _file_listing(self.folder, 500), False
            if name == "read_file":
                p = resolve(self.folder, inp["path"])
                if not p.is_file():
                    return f"No such file: {inp['path']}", True
                data = p.read_bytes()
                if len(data) > workspace.MAX_FILE_BYTES:
                    return "File too large to read", True
                return data.decode("utf-8", errors="replace"), False
            if name == "write_file":
                rel = str(inp["path"]).strip().lstrip("/")
                owner = self.foreign.get(rel)
                if owner:
                    return (f"Not written: {rel} belongs to the '{owner}' builder, working at the same time. "
                            "Follow the shared spec for its names instead of editing it."), True
                content = inp.get("content", "")
                if len(content.encode()) > workspace.MAX_FILE_BYTES:
                    return "File too large; split it into several files", True
                p = resolve(self.folder, rel)
                if p == self.folder.resolve():
                    return "A file path is required", True
                existed = p.exists()
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding="utf-8")
                self.written.add(rel)
                event(self.build_id, self.name, "file", f"{'updated' if existed else 'created'} {rel} "
                                                        f"({len(content.encode()):,} B)")
                return f"Wrote {rel} ({len(content.encode())} bytes)", False
            if name == "delete_file":
                rel = str(inp["path"]).strip().lstrip("/")
                if rel in self.foreign:
                    return f"Not deleted: {rel} belongs to the '{self.foreign[rel]}' builder", True
                p = resolve(self.folder, rel)
                if not p.is_file():
                    return f"No such file: {rel}", True
                p.unlink()
                event(self.build_id, self.name, "file", f"deleted {rel}")
                return f"Deleted {rel}", False
            if name == "run_command":
                cmd = str(inp["command"])
                r = workspace._run_in(self.folder, cmd, COMMAND_TIMEOUT_S)
                event(self.build_id, self.name, "command", f"$ {cmd} → exit {r['exit_code']}")
                return f"exit code {r['exit_code']}\n{r['output']}", r["exit_code"] != 0
            if name == "finish":
                self.finished = True
                self.summary = str(inp.get("summary", "")).strip()
                return "Done.", False
            return f"Tool '{name}' does not exist", True
        except (BuildError, workspace.WorkspaceError) as e:
            return str(e), True
        except KeyError as e:
            return f"Invalid input: missing {e}", True
        except OSError as e:
            return f"{type(e).__name__}: {e}", True

    def _complete(self, router, system, messages, routing, ctx):
        """One model turn. When every model is momentarily busy or rate-limited (common when
        several builders share a few free models), wait for the cooldowns and try again."""
        for attempt, wait in enumerate((0, *NO_MODEL_WAITS_S)):
            if wait:
                event(self.build_id, self.name, "note", f"All models busy; retrying in {wait}s…")
                for _ in range(wait):
                    if self.build_id in _cancel:
                        return None
                    time.sleep(1)
            routing["avoid"] = sorted({m for n, m in self.in_use.items() if n != self.name and m})
            try:
                resp = router.complete(system=system, tools=BUILDER_TOOLS, messages=compact_history(messages),
                                       kind="quick_build", effort="medium", routing=routing, ctx=ctx)
                self.in_use[self.name] = resp.model_id
                return resp
            except NoModelAvailable as e:
                last = e
            except LLMError as e:
                last = e
                break
        event(self.build_id, self.name, "error", f"No model could continue: {last}")
        return None

    def run(self) -> bool:
        router = get_router()
        messages: list[dict] = [{"role": "user", "content": [{"type": "text", "text": self.task}]}]
        routing: dict = {}
        system = [{"type": "text", "text": BUILDER_SYSTEM}]
        ctx = {"run_id": f"{self.build_id}:{self.name}", "project_id": self.build_id, "agent": f"quick:{self.name}"}
        last_model = ""
        nudges = refusals = 0
        for turn in range(self.max_turns):
            if self.build_id in _cancel:
                return False
            b = get(self.build_id)
            if b and b["cost_usd"] >= settings.quick_build_budget_usd:
                event(self.build_id, self.name, "error", f"Stopped: the build reached its ${settings.quick_build_budget_usd:.2f} "
                                                         "budget (QUICK_BUILD_BUDGET_USD).")
                return False
            resp = self._complete(router, system, messages, routing, ctx)
            if resp is None:
                return False
            _add_cost(self.build_id, resp.cost_usd)
            if resp.model_id != last_model:
                event(self.build_id, self.name, "model", f"working on {resp.model_id}")
                last_model = resp.model_id
            if resp.stop_reason == "refusal":
                refusals += 1
                router.flag_bad_output(routing, resp.model_id, "quick_build", "refusal", ctx)
                if refusals > 2:
                    event(self.build_id, self.name, "error", "The models declined this request.")
                    return False
                continue
            assistant = [b.to_dict() for b in resp.content]
            calls = [b for b in resp.content if b.type == "tool_use"]
            results: list[dict] = []
            if resp.stop_reason == "max_tokens":
                router.flag_bad_output(routing, resp.model_id, "quick_build", "output truncated", ctx)
                results = [{"type": "tool_result", "tool_use_id": c.id, "is_error": True,
                            "content": "Not executed: your response was cut off."} for c in calls]
                results.append({"type": "text", "text": "Your response hit the output limit. Write smaller files "
                                                        "(split large ones) and one or two files per turn."})
            elif not calls:
                nudges += 1
                if nudges >= 2:
                    router.flag_bad_output(routing, resp.model_id, "quick_build", "turn without tool calls", ctx)
                if nudges > 3:
                    event(self.build_id, self.name, "error", "The model stopped using its tools.")
                    return False
                results = [{"type": "text", "text": "Work by calling tools: write the files with write_file, then "
                                                    "call finish."}]
            else:
                invalid = 0
                for c in calls:
                    inp = c.input or {}
                    if "__invalid_json__" in inp:
                        text, err = "Invalid input: arguments were not valid JSON. Try again.", True
                        invalid += 1
                    else:
                        text, err = self._tool(c.name, inp)
                    if len(text) > 30_000:
                        text = text[:30_000] + "\n…[truncated]"
                    results.append({"type": "tool_result", "tool_use_id": c.id, "content": text,
                                    **({"is_error": True} if err else {})})
                if invalid == len(calls):
                    router.flag_bad_output(routing, resp.model_id, "quick_build", "malformed tool calls", ctx)
            messages += [{"role": "assistant", "content": assistant}, {"role": "user", "content": results}]
            if self.finished:
                return True
        event(self.build_id, self.name, "error", f"Stopped after {self.max_turns} turns without finishing.")
        return bool(self.written)


# ---------------------------------------------------------------- planning

def _plan(build_id: str, prompt: str, mode: str, folder: Path) -> dict | None:
    router = get_router()
    want = "Use 2 to 4 parts." if mode == "parallel" else \
        "Use 1 part if the request is tiny (a single simple page), otherwise 2 to 4 parts."
    messages = [{"role": "user", "content": [{"type": "text", "text":
                 f"REQUEST:\n{prompt}\n\nFolder contents now:\n{_file_listing(folder)}\n\n{want}"}]}]
    routing: dict = {}
    ctx = {"run_id": f"{build_id}:planner", "project_id": build_id, "agent": "quick:planner"}
    for _ in range(3):
        try:
            resp = router.complete(system=[{"type": "text", "text": PLANNER_SYSTEM}], tools=[PLAN_TOOL],
                                   messages=messages, kind="quick_plan", effort="medium", routing=routing, ctx=ctx)
        except (NoModelAvailable, LLMError) as e:
            event(build_id, "planner", "error", f"Planning failed ({e}); building with one builder instead.")
            return None
        _add_cost(build_id, resp.cost_usd)
        call = next((b for b in resp.content if b.type == "tool_use" and b.name == "submit_plan"), None)
        plan = _valid_plan(call.input if call else None)
        if plan:
            event(build_id, "planner", "model", f"planned on {resp.model_id}")
            return plan
        router.flag_bad_output(routing, resp.model_id, "quick_plan", "no usable plan", ctx)
        messages = messages[:1]
    event(build_id, "planner", "note", "No usable plan came back; building with one builder instead.")
    return None


def _valid_plan(p) -> dict | None:
    if not isinstance(p, dict) or not isinstance(p.get("parts"), list) or not p.get("shared_spec"):
        return None
    seen: set[str] = set()
    parts = []
    for part in p["parts"][:MAX_PARTS]:
        if not isinstance(part, dict):
            continue
        fs = [str(f).strip().lstrip("/") for f in part.get("files") or [] if str(f).strip()]
        fs = [f for f in fs if f not in seen]
        seen.update(fs)
        if fs:
            parts.append({"title": str(part.get("title") or f"Part {len(parts) + 1}")[:80], "files": fs,
                          "instructions": str(part.get("instructions") or "")})
    if not parts:
        return None
    return {"app_name": str(p.get("app_name") or ""), "stack": str(p.get("stack") or ""),
            "shared_spec": str(p["shared_spec"]), "parts": parts}


# ---------------------------------------------------------------- running a build

def _history(build_id: str) -> str:
    reqs = db.q("SELECT text FROM build_events WHERE build_id = ? AND kind = 'request' ORDER BY id", (build_id,))
    return "\n".join(f"{i + 1}. {r['text']}" for i, r in enumerate(reqs))


def _run(build_id: str, prompt: str, followup: bool) -> None:
    try:
        b = get(build_id)
        folder = Path(b["folder"])
        folder.mkdir(parents=True, exist_ok=True)
        ok, summary = _run_inner(b, folder, prompt, followup)
        if build_id in _cancel:
            _set(build_id, status="cancelled", finished_at=db.now())
            event(build_id, "system", "note", "Cancelled.")
        elif ok:
            _set(build_id, status="done", summary=summary, error="", finished_at=db.now())
            event(build_id, "system", "done", summary or "Done.")
        else:
            _set(build_id, status="failed", error="The build stopped before finishing; see the log. "
                                                  "Send a follow-up to continue.", finished_at=db.now())
    except Exception as e:                  # never leave a build stuck in a running state
        log.exception("quick build %s crashed", build_id)
        _set(build_id, status="failed", error=f"{type(e).__name__}: {e}"[:2000], finished_at=db.now())
        event(build_id, "system", "error", f"Crashed: {type(e).__name__}: {e}")
    finally:
        with _lock:
            _cancel.discard(build_id)
        db.close_thread_connection()


def _run_inner(b: dict, folder: Path, prompt: str, followup: bool) -> tuple[bool, str]:
    bid = b["id"]
    if followup or b["mode"] == "single":
        _set(bid, status="building")
        task = (f"PROJECT FOLDER: {folder}\nFiles now:\n{_file_listing(folder)}\n\n" +
                (f"Requests so far (the last one is new):\n{_history(bid)}\n\nMake the latest change. Read the files "
                 "you need first, keep everything else working, then call finish."
                 if followup else f"REQUEST:\n{prompt}\n\nBuild it completely, then call finish."))
        w = Builder(bid, "builder", folder, task)
        ok = w.run()
        return ok and w.finished, w.summary

    _set(bid, status="planning")
    event(bid, "planner", "note", "Planning how to split the work…")
    plan = _plan(bid, prompt, b["mode"], folder)
    if bid in _cancel:
        return False, ""
    if not plan or len(plan["parts"]) == 1:
        if plan:
            _set(bid, build_plan=json.dumps(plan))
            event(bid, "planner", "plan", f"{plan['stack']} · one builder (small request)")
        _set(bid, status="building")
        spec = f"\n\nDesign notes:\n{plan['shared_spec']}" if plan else ""
        w = Builder(bid, "builder", folder, f"PROJECT FOLDER: {folder}\nFiles now:\n{_file_listing(folder)}\n\n"
                                            f"REQUEST:\n{prompt}{spec}\n\nBuild it completely, then call finish.")
        ok = w.run()
        return ok and w.finished, w.summary

    _set(bid, build_plan=json.dumps(plan), status="building",
         **({"name": plan["app_name"][:80]} if plan["app_name"] and b["name"] == "untitled" else {}))
    event(bid, "planner", "plan", f"{plan['stack']} · {len(plan['parts'])} builders in parallel: " +
          "; ".join(f"{p['title']} ({', '.join(p['files'])})" for p in plan["parts"]))
    owner = {f: p["title"] for p in plan["parts"] for f in p["files"]}
    in_use: dict[str, str] = {}
    builders = []
    for i, part in enumerate(plan["parts"]):
        mine = set(part["files"])
        others = {f: t for f, t in owner.items() if f not in mine}
        task = (f"PROJECT FOLDER: {folder}\nFiles now:\n{_file_listing(folder)}\n\nUSER REQUEST:\n{prompt}\n\n"
                f"STACK: {plan['stack']}\n\nSHARED SPEC (every builder follows it exactly):\n{plan['shared_spec']}\n\n"
                f"YOUR PART ({i + 1} of {len(plan['parts'])}): {part['title']}\n{part['instructions']}\n"
                f"Files you own and must write: {', '.join(part['files'])}\n"
                f"Being written at the same time by other builders (do not write them; use the names in the shared "
                f"spec): {', '.join(f'{f} ({t})' for f, t in others.items()) or 'none'}\n\n"
                "Write your files completely, check them, then call finish.")
        builders.append(Builder(bid, part["title"], folder, task, owned=mine, foreign=others, in_use=in_use,
                                max_turns=PART_TURNS))
    with ThreadPoolExecutor(max_workers=min(len(builders), settings.quick_build_parallel),
                            thread_name_prefix=f"qb-{bid}") as pool:
        results = list(pool.map(_run_builder, builders))
    if bid in _cancel:
        return False, ""
    if not any(results):
        return False, ""

    _set(bid, status="integrating")
    event(bid, "integrator", "note", "Checking the parts fit together…")
    done = "\n".join(f"- {w.name}: {'finished' if w.finished else 'did not finish'}. {w.summary}" for w in builders)
    integ = Builder(bid, "integrator", folder, (
        f"PROJECT FOLDER: {folder}\nFiles now:\n{_file_listing(folder)}\n\nUSER REQUEST:\n{prompt}\n\n"
        f"SHARED SPEC the parts were built against:\n{plan['shared_spec']}\n\nBuilder reports:\n{done}\n\n"
        "Several developers wrote these files at the same time. Read them and make the whole thing work as one: "
        "every referenced file exists; HTML links the right CSS/JS; every id/class/data- attribute the JS or CSS "
        "uses exists in the HTML; frontend API calls match the backend routes and JSON; anything a builder did not "
        "finish gets finished. Fix only what is wrong, run syntax checks, then call finish with a summary of the "
        "whole app and how to open or run it."), max_turns=INTEGRATOR_TURNS)
    ok = integ.run()
    summary = integ.summary or " ".join(w.summary for w in builders if w.summary)
    return ok or all(results), summary


def _run_builder(w: Builder) -> bool:
    try:
        return w.run()
    finally:
        db.close_thread_connection()


# ---------------------------------------------------------------- API entry points

def start(*, prompt: str, name: str = "", directory: str = "", mode: str = "auto") -> dict:
    prompt = prompt.strip()
    if len(prompt) < 5:
        raise BuildError("Describe what to build")
    if mode not in ("auto", "single", "parallel"):
        raise BuildError("mode must be auto, single or parallel")
    label = name.strip() or " ".join(prompt.split()[:5])
    folder = workspace.choose_folder(label, directory)
    folder.mkdir(parents=True, exist_ok=True)
    bid = db.next_id("B", 3)
    ts = db.now()
    db.insert("builds", {"id": bid, "name": (name.strip() or "untitled")[:80], "folder": str(folder), "mode": mode,
                         "status": "queued", "prompt": prompt, "created_at": ts, "updated_at": ts})
    event(bid, "you", "request", prompt)
    db.audit("human", "quickbuild.start", mode="human", details=f"{bid}: {prompt[:200]}")
    threading.Thread(target=_run, args=(bid, prompt, False), daemon=True, name=f"quickbuild-{bid}").start()
    return get(bid)


def follow_up(build_id: str, prompt: str) -> dict:
    b = get(build_id)
    if not b:
        raise BuildError("No such build")
    if b["status"] in ACTIVE:
        raise BuildError("This build is still running; wait for it to finish or cancel it")
    prompt = prompt.strip()
    if len(prompt) < 2:
        raise BuildError("Describe the change")
    _set(build_id, status="queued", error="", rounds=b["rounds"] + 1, finished_at=None)
    event(build_id, "you", "request", prompt)
    threading.Thread(target=_run, args=(build_id, prompt, True), daemon=True, name=f"quickbuild-{build_id}").start()
    return get(build_id)


def cancel(build_id: str) -> None:
    b = get(build_id)
    if b and b["status"] in ACTIVE:
        with _lock:
            _cancel.add(build_id)
        event(build_id, "you", "note", "Cancel requested; builders stop after their current step.")


def delete(build_id: str) -> None:
    """Forget the build (the folder and its files stay on disk)."""
    b = get(build_id)
    if b and b["status"] in ACTIVE:
        raise BuildError("Cancel the build before removing it")
    with db.tx() as c:
        c.execute("DELETE FROM build_events WHERE build_id = ?", (build_id,))
        c.execute("DELETE FROM builds WHERE id = ?", (build_id,))

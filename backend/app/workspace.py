"""Per-project workspace: file access, allowlisted commands, deployments.

Each project's code lives in an ordinary folder on this machine, by default
<PROJECTS_DIR>/<project-name>/ (chosen when the project is created). Agents only
ever touch paths inside that folder. Commands run without a shell, with a
scrubbed environment (no API keys), a timeout, and only from a small allowlist
of test / compile / script runners; by default directly on this machine
(COMMAND_SANDBOX=local), optionally in a Docker container.
"""

import io
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

from .config import settings

MAX_FILE_BYTES = 400_000
MAX_OUTPUT_CHARS = 12_000
IGNORED_DIRS = {"__pycache__", ".pytest_cache", "node_modules", ".venv", ".git"}


class WorkspaceError(Exception):
    pass


def root(project_id: str) -> Path:
    """The project's code folder: the one chosen at creation, or (projects created before
    folders were configurable) <data>/workspaces/<id>."""
    from . import db
    row = db.q1("SELECT workspace_dir FROM projects WHERE id = ?", (project_id,))
    p = Path(row["workspace_dir"]) if row and row.get("workspace_dir") else settings.workspaces_dir / project_id
    p.mkdir(parents=True, exist_ok=True)
    return p


def slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s[:60] or "project"


def choose_folder(name: str, requested: str = "") -> Path:
    """Where a new project's code goes. A requested folder is used as given (it may already
    hold code to work on); otherwise <projects_dir>/<slug>, numbered if that is taken."""
    from .config import BACKEND_DIR
    if requested.strip():
        target = Path(requested.strip()).expanduser()
        if not target.is_absolute():
            target = settings.projects_dir.expanduser() / target
    else:
        base = settings.projects_dir.expanduser() / slug(name)
        target, n = base, 2
        while target.exists() and any(target.iterdir()):
            target, n = base.with_name(f"{base.name}-{n}"), n + 1
    target = target.resolve()
    app_dir = BACKEND_DIR.parent.resolve()
    home = Path.home().resolve()
    forbidden = {Path("/"), home, *[Path(d) for d in ("/bin", "/boot", "/dev", "/etc", "/lib", "/proc", "/root",
                                                     "/sbin", "/sys", "/usr", "/var")]}
    if target in forbidden or any(target == f or f in target.parents for f in forbidden - {Path("/"), home}):
        raise WorkspaceError(f"{target} is a system folder; choose a project folder instead")
    if target == app_dir or app_dir in target.parents or target in app_dir.parents:
        raise WorkspaceError(f"{target} would contain or be inside the AI organisation app itself; choose another folder")
    if target.exists() and not target.is_dir():
        raise WorkspaceError(f"{target} exists and is not a folder")
    return target


def resolve(project_id: str, rel: str) -> Path:
    base = root(project_id).resolve()
    rel = (rel or "").strip().lstrip("/")
    target = (base / rel).resolve()
    if target != base and base not in target.parents:
        raise WorkspaceError(f"Path '{rel}' is outside the project workspace")
    return target


def write_file(project_id: str, path: str, content: str) -> dict:
    if len(content.encode()) > MAX_FILE_BYTES:
        raise WorkspaceError(f"File too large ({len(content.encode())} bytes; limit {MAX_FILE_BYTES})")
    target = resolve(project_id, path)
    if target == root(project_id).resolve():
        raise WorkspaceError("A file path is required")
    existed = target.exists()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return {"path": str(target.relative_to(root(project_id).resolve())), "bytes": len(content.encode()),
            "created": not existed}


def read_file(project_id: str, path: str) -> str:
    target = resolve(project_id, path)
    if not target.is_file():
        raise WorkspaceError(f"No such file: {path}")
    data = target.read_bytes()
    if len(data) > MAX_FILE_BYTES:
        raise WorkspaceError(f"File too large to read ({len(data)} bytes)")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        raise WorkspaceError(f"{path} is a binary file")


def delete_file(project_id: str, path: str) -> None:
    target = resolve(project_id, path)
    if not target.is_file():
        raise WorkspaceError(f"No such file: {path}")
    target.unlink()


def list_files(project_id: str, prefix: str = "") -> list[dict]:
    base = root(project_id).resolve()
    start = resolve(project_id, prefix)
    if not start.exists():
        return []
    out = []
    for dirpath, dirnames, filenames in os.walk(start):
        dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
        for f in sorted(filenames):
            p = Path(dirpath) / f
            out.append({"path": str(p.relative_to(base)), "bytes": p.stat().st_size})
    return out


def exists(project_id: str, path: str) -> bool:
    try:
        p = resolve(project_id, path)
    except WorkspaceError:
        return False
    if path.endswith("/"):
        return p.is_dir() and any(p.iterdir())
    return p.exists()


# ---------------------------------------------------------------- commands

PY_MODULES = {"pytest", "unittest", "py_compile", "compileall", "json.tool"}


def _check_command(argv: list[str], cwd: Path) -> list[str]:
    if not argv:
        raise WorkspaceError("Empty command")
    prog, args = argv[0], argv[1:]
    if prog in ("python", "python3"):
        if args[:1] == ["-m"] and len(args) >= 2 and args[1] in PY_MODULES:
            return [sys.executable, *args]
        if args and args[0].endswith(".py"):
            script = (cwd / args[0]).resolve()
            if cwd.resolve() not in script.parents:
                raise WorkspaceError("Scripts must be inside the workspace")
            return [sys.executable, *args]
        raise WorkspaceError("python is allowed only as: python -m pytest|unittest|py_compile|compileall, "
                             "or python <script>.py inside the workspace")
    if prog == "pytest":
        return [sys.executable, "-m", "pytest", *args]
    if prog == "node":
        if args[:1] == ["--check"] and len(args) == 2 and args[1].endswith((".js", ".mjs", ".cjs")):
            return [shutil.which("node") or "node", *args]
        if args and (args[0].endswith(".js") or args[0].endswith(".mjs") or args[0] == "--test"):
            return [shutil.which("node") or "node", *args]
        raise WorkspaceError("node is allowed only as: node <file>.js, node --check <file>.js or node --test")
    if prog == "npm" and args[:1] == ["test"]:
        return [shutil.which("npm") or "npm", *args]
    if prog in ("ls", "wc", "grep", "head", "tail", "find", "diff"):
        if prog == "find" and any(a in ("-exec", "-execdir", "-delete", "-ok", "-okdir", "-fprint") for a in args):
            raise WorkspaceError("find may not execute, delete or write files")
        return [prog, *args]
    raise WorkspaceError(
        f"Command '{prog}' is not allowed. Allowed: python -m pytest/unittest/py_compile/compileall, "
        "python <script>.py, pytest, node <file>.js, node --test, npm test, ls, wc, grep, head, tail, find, diff")


def run_command(project_id: str, command: str, cwd: str = "", timeout: int | None = None,
                extra_env: dict | None = None) -> dict:
    base = resolve(project_id, cwd) if cwd else root(project_id)
    return _run_in(base, command, timeout, extra_env)


_sandbox_mode: str | None = None


def sandbox_mode() -> str:
    """'docker' (isolated: no network, capped memory/CPU, only the workspace mounted) or 'local'."""
    global _sandbox_mode
    if _sandbox_mode is None:
        want = settings.command_sandbox
        if want in ("docker", "auto"):
            try:
                ok = subprocess.run(["docker", "image", "inspect", settings.sandbox_image], capture_output=True,
                                    timeout=20).returncode == 0
            except (OSError, subprocess.TimeoutExpired):
                ok = False
            if want == "docker" and not ok:
                raise WorkspaceError(f"COMMAND_SANDBOX=docker but image {settings.sandbox_image} is not available; "
                                     "build it with ./sandbox/build.sh")
            _sandbox_mode = "docker" if ok else "local"
        else:
            _sandbox_mode = "local"
    return _sandbox_mode


SECRET_PREFIXES = ("ANTHROPIC", "AWS", "GOOGLE", "GEMINI", "DEEPSEEK", "GROQ", "OPENROUTER", "CEREBRAS", "OPENAI",
                   "NVIDIA", "MISTRAL", "COHERE", "CLOUDFLARE", "SAMBANOVA", "ZAI", "SILICONFLOW", "OLLAMA",
                   "DEEPINFRA")


def _run_in(base: Path, command: str, timeout: int | None, extra_env: dict | None = None) -> dict:
    if any(tok in command for tok in ("|", ";", "&&", "||", "`", "$(", ">", "<")):
        raise WorkspaceError("Shell operators are not supported; run one command at a time")
    argv = _check_command(shlex.split(command), base)
    user_env = {str(k): str(v) for k, v in (extra_env or {}).items() if not str(k).upper().startswith(SECRET_PREFIXES)}
    if sandbox_mode() == "docker":
        # Inside the container the interpreter is plain `python`.
        if argv and argv[0] == sys.executable:
            argv = ["python", *argv[1:]]
        elif argv and argv[0].endswith(("/node", "/npm")):
            argv = [Path(argv[0]).name, *argv[1:]]
        envs = [x for k, v in {"PYTHONPATH": "/workspace", "PYTHONDONTWRITEBYTECODE": "1", "CI": "1", "HOME": "/tmp",
                                **user_env}.items() for x in ("-e", f"{k}={v}")]
        argv = ["docker", "run", "--rm", "--network", "none", "--memory", "1g", "--cpus", "1", "--pids-limit", "256",
                "--read-only", "--tmpfs", "/tmp:rw,size=256m", "--user", f"{os.getuid()}:{os.getgid()}",
                "-v", f"{base.resolve()}:/workspace:rw", "-w", "/workspace", *envs, settings.sandbox_image, *argv]
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin")}
    else:
        # HOME points outside the project folder so tool caches don't litter the user's code.
        home = settings.data_dir / "home"
        home.mkdir(parents=True, exist_ok=True)
        env = {
            "PATH": f"{Path(sys.executable).parent}:/usr/local/bin:/usr/bin:/bin",
            "HOME": str(home), "PYTHONPATH": str(base), "PYTHONDONTWRITEBYTECODE": "1",
            "LANG": "C.UTF-8", "CI": "1", **user_env,
        }
    try:
        p = subprocess.run(argv, cwd=base, env=env, capture_output=True, text=True,
                           timeout=timeout or settings.command_timeout_s)
        out = (p.stdout or "") + (("\n[stderr]\n" + p.stderr) if p.stderr else "")
        code = p.returncode
    except subprocess.TimeoutExpired as e:
        out = f"{e.stdout or ''}\n[timed out after {timeout or settings.command_timeout_s}s]"
        code = -1
    if len(out) > MAX_OUTPUT_CHARS:
        out = out[:3000] + "\n...[output truncated]...\n" + out[-(MAX_OUTPUT_CHARS - 3000):]
    return {"exit_code": code, "output": out}


# ---------------------------------------------------------------- deployment

def read_manifest(project_id: str) -> dict:
    try:
        return json.loads(read_file(project_id, "deploy.json"))
    except (WorkspaceError, json.JSONDecodeError) as e:
        raise WorkspaceError(f"deploy.json is missing or invalid at the workspace root: {e}")


def deploy(project_id: str, environment: str, version: str) -> dict:
    """Package the workspace as a release and install it into the environment.

    Releases are immutable tarballs; an environment holds exactly one installed
    release. The smoke command from deploy.json runs inside the installed copy.
    """
    if environment not in ("staging", "production"):
        raise WorkspaceError("environment must be 'staging' or 'production'")
    manifest = read_manifest(project_id)
    src = root(project_id)
    rel_dir = settings.releases_dir / project_id
    rel_dir.mkdir(parents=True, exist_ok=True)
    tarball = rel_dir / f"{version}.tar.gz"
    if not tarball.exists():
        with tarfile.open(tarball, "w:gz") as tar:
            for f in list_files(project_id):
                tar.add(src / f["path"], arcname=f["path"])
    target = settings.deployments_dir / environment / project_id
    previous = target.with_name(project_id + ".previous")
    if previous.exists():
        shutil.rmtree(previous)
    if target.exists():
        target.rename(previous)
    target.mkdir(parents=True)
    with tarfile.open(tarball) as tar:
        tar.extractall(target, filter="data")
    health = health_check(project_id, environment, manifest)
    if not health["healthy"] and previous.exists():
        shutil.rmtree(target)
        previous.rename(target)
        health["rolled_back"] = True
    return {"environment": environment, "version": version, "release": str(tarball),
            "path": str(target), **health}


def health_check(project_id: str, environment: str, manifest: dict | None = None) -> dict:
    target = settings.deployments_dir / environment / project_id
    if not target.exists():
        return {"healthy": False, "detail": f"Nothing is deployed to {environment}"}
    manifest = manifest or json.loads((target / "deploy.json").read_text())
    smoke = manifest.get("smoke")
    if not smoke:
        return {"healthy": False, "detail": "deploy.json has no 'smoke' command"}
    try:
        r = _run_in(target, smoke, settings.command_timeout_s, manifest.get("env") or {})
    except WorkspaceError as e:
        return {"healthy": False, "detail": f"Smoke command rejected: {e}"}
    return {"healthy": r["exit_code"] == 0, "detail": f"smoke `{smoke}` exit {r['exit_code']}",
            "output": r["output"][-4000:]}


def package(project_id: str, docs: list[dict]) -> bytes:
    """The client deliverable: source code plus every current project document."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        base = root(project_id)
        for f in list_files(project_id):
            z.write(base / f["path"], arcname=f"source/{f['path']}")
        for d in docs:
            name = f"docs/{d['kind']}-{d['id']}.md"
            z.writestr(name, f"# {d['title']}\n\n_{d['author']} · v{d['version']} · {d['ts']}_\n\n{d['content']}")
    return buf.getvalue()

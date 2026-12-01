"""Quick Build against a fake model: plan -> parallel builders -> integrator -> follow-up."""

import time

import pytest

from app import db, quickbuild
from app.config import settings
from app.llm import Block, LLMResponse, Usage


@pytest.fixture
def qb(tmp_path, monkeypatch):
    db.close_thread_connection()
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(settings, "projects_dir", tmp_path / "projects")
    db.init()
    quickbuild.init()
    yield tmp_path
    db.close_thread_connection()


def _call(name, **inp):
    return Block("tool_use", id=f"t{time.monotonic_ns()}", name=name, input=inp)


class FakeRouter:
    """Each agent: first turn writes its files (the CSS builder also tries the HTML file it
    does not own), second turn finishes."""
    def __init__(self):
        self.agents = []
        self.blocked = []

    def complete(self, *, messages, ctx, kind, **kw):
        agent = ctx["agent"]
        self.agents.append(agent)
        if agent == "quick:planner":
            out = [_call("submit_plan", app_name="Cafe", stack="HTML/CSS", shared_spec="classes: .hero",
                         parts=[{"title": "markup", "files": ["index.html"], "instructions": "page"},
                                {"title": "styles", "files": ["styles.css", "index.html"], "instructions": "css"}])]
        elif len(messages) == 1:
            if agent == "quick:markup":
                out = [_call("write_file", path="index.html", content='<link href="styles.css"><div class="hero">')]
            elif agent == "quick:styles":
                out = [_call("write_file", path="styles.css", content=".hero{color:red}"),
                       _call("write_file", path="index.html", content="clobbered")]
            elif agent == "quick:builder":
                out = [_call("write_file", path="styles.css", content=".hero{color:blue}")]
            else:
                out = [_call("run_command", command="ls")]
        else:
            for m in messages:
                for b in m["content"] if isinstance(m["content"], list) else []:
                    if b.get("type") == "tool_result" and b.get("is_error"):
                        self.blocked.append((agent, b["content"]))
            out = [_call("finish", summary=f"{agent} done")]
        return LLMResponse(content=out, stop_reason="tool_use", usage=Usage(10, 10), model_id="fake/m")

    def flag_bad_output(self, *a, **kw):
        pass


def _wait(bid, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        b = quickbuild.get(bid)
        if b["status"] not in quickbuild.ACTIVE:
            return b
        time.sleep(0.05)
    raise AssertionError(f"build still {b['status']}")


def test_parallel_build_then_follow_up(qb, monkeypatch):
    fake = FakeRouter()
    monkeypatch.setattr(quickbuild, "get_router", lambda: fake)
    b = quickbuild.start(prompt="A landing page for a cafe", mode="parallel")
    folder = qb / "projects" / "a-landing-page-for-a"
    assert b["folder"] == str(folder.resolve())
    b = _wait(b["id"])
    assert b["status"] == "done", quickbuild.events(b["id"])
    assert b["name"] == "Cafe"
    # Each file was written by its owner only: index.html went to "markup", never "styles".
    assert (folder / "index.html").read_text().startswith("<link")
    assert (folder / "styles.css").read_text() == ".hero{color:red}"
    assert any(a == "quick:styles" and "belongs to the 'markup' builder" in t for a, t in fake.blocked)
    assert {"quick:planner", "quick:markup", "quick:styles", "quick:integrator"} <= set(fake.agents)
    kinds = [e["kind"] for e in quickbuild.events(b["id"])]
    assert kinds[0] == "request" and "plan" in kinds and kinds[-1] == "done"
    # A follow-up runs one builder on the same folder.
    quickbuild.follow_up(b["id"], "make the hero blue")
    b = _wait(b["id"])
    assert b["status"] == "done" and b["rounds"] == 2
    assert (folder / "styles.css").read_text() == ".hero{color:blue}"


def test_single_mode_and_guards(qb, monkeypatch):
    fake = FakeRouter()
    monkeypatch.setattr(quickbuild, "get_router", lambda: fake)
    b = _wait(quickbuild.start(prompt="tiny page", mode="single", name="Tiny")["id"])
    assert b["status"] == "done" and "quick:planner" not in fake.agents
    with pytest.raises(quickbuild.BuildError):
        quickbuild.resolve(qb / "projects" / "tiny", "../../etc/passwd")
    with pytest.raises(quickbuild.BuildError):
        quickbuild.start(prompt="x")

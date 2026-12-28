"""The person's own agent in a review thread (vinci_daemon.olf_agents, vinci_daemon.acp), with the
fake Cursor Agent of the Studio e2e over a real HTTP server (COREPRODUC-861)."""

from __future__ import annotations

import json
import socket
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn
from vinci_daemon import olf_agents, olf_routes
from vinci_daemon.app import create_app
from vinci_mcp import server
from vinci_olf import activity as olf_activity
from vinci_olf import load
from vinci_olf.edit import set_cut
from vinci_runtime.engine import Engine

FAKES = Path(__file__).parents[1] / "apps/studio/e2e/fake-cli"
SHOT = "e02/s03/sh014"
Show = tuple[httpx.Client, str, Path]


@pytest.fixture
def show(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Show]:
    """A running daemon, the sample show with one keyframe take, and the daemon's home."""
    monkeypatch.delenv("VINCI_ALLOW_LIVE_SPEND", raising=False)
    monkeypatch.setenv("VINCI_AGENT_CLI_PATH", str(FAKES))
    monkeypatch.setenv("VINCI_BRIDGE_TOKEN", "bridge")
    monkeypatch.setattr(olf_agents, "_TURNS", {})
    home = tmp_path / "home"
    engine = Engine(home)
    engine.init_home(demo=True)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    config = uvicorn.Config(create_app(engine), host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.02)
    headers = {"authorization": "Bearer bridge"}
    with httpx.Client(base_url=f"http://127.0.0.1:{port}", headers=headers, timeout=30) as client:
        path = client.post("/olf/sample").json()["path"]
        body = {"path": path, "shot": SHOT, "kind": "keyframe"}
        assert client.post("/olf/render", json=body).status_code == 200
        yield client, path, home
    server.should_exit = True
    thread.join(timeout=10)


@pytest.fixture
def note(show: Show) -> Callable[..., str]:
    """Write a director's note and start the agent: the thread's ID."""
    client, path, _home = show

    def run(text: str, thread: str = "", **body: Any) -> str:
        posted = client.post(
            "/olf/threads", json={"path": path, "thread": thread, **body} | _t(text)
        )
        assert posted.status_code == 200, posted.text
        ask = {"path": path, "thread": posted.json()["thread"], "agent": "cursor_agent"}
        started = client.post("/olf/threads/agent", json=ask)
        assert started.status_code == 200, started.text
        return str(ask["thread"])

    return run


def _t(text: str) -> dict[str, Any]:
    return {"text": text}


def wait(show: Show, thread: str) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    """The thread's messages and its turn, when no agent works in it."""
    client, path, _home = show
    for _ in range(600):
        body = client.get("/olf/threads", params={"path": path}).json()
        turn = body["turns"].get(thread)
        if turn is None or turn["state"] in ("failed", "stopped"):
            return next(t for t in body["threads"] if t["id"] == thread)["messages"], turn
        time.sleep(0.05)
    raise AssertionError(f"the turn did not end: {turn}")


def prompts(home: Path, thread: str) -> dict[str, list[str]]:
    """What the fake agent got, by session."""
    folder = home / "agents/work/cursor_agent" / thread
    kept: dict[str, list[str]] = json.loads((folder / "fake-sessions.json").read_text())
    return kept


@pytest.mark.parametrize("page", ["/olf/threads", "/olf/activity"])
def test_an_agent_that_ends_during_a_read_still_works_in_it(
    show: Show, note: Callable[..., str], monkeypatch: pytest.MonkeyPatch, page: str
) -> None:
    """A read is about one moment. It never says that nobody works and has no answer either."""
    client, path, _home = show
    client.get("/olf/threads", params={"path": path})  # the engine of the shows is loaded
    module, name = (
        (olf_routes, "read_threads") if page == "/olf/threads" else (olf_activity, "summaries")
    )
    read = getattr(module, name)
    thread = ""

    def slow(*args: Any, **kwargs: Any) -> Any:
        """The notes from before the answer, given after the agent ended."""
        rows = read(*args, **kwargs)
        while thread in olf_agents.turns(path):
            time.sleep(0.02)
        return rows

    thread = note("Check the light")
    monkeypatch.setattr(module, name, slow)
    body = client.get(page, params={"path": path}).json()
    if page == "/olf/threads":
        assert thread in body["turns"]
    else:
        assert next(row for row in body["threads"] if row["id"] == thread)["state"] == "working"


def test_the_agent_answers_in_the_thread(show: Show, note: Callable[..., str]) -> None:
    client, path, home = show
    take, doc = next((k, v) for k, v in load(path).of_kind("take").items() if k.startswith(SHOT))
    cite = {"take": take, "output": doc.data["output"], "kind": "keyframe", "time": 0, "until": 0}
    thread = note("", parts=["Too cold ", {"cite": 1}], cites=[cite])
    messages, turn = wait(show, thread)
    assert turn is None
    assert [m["by"] for m in messages][1:] == [{"role": "agent", "name": "Cursor Agent"}]
    # Only the words after its last tool call, and it saw the picture (a text and an image block).
    assert messages[1]["text"] == (
        f"I looked at {take}: 2 blocks. The lamp is too cold. I have 1 prompts."
    )
    (first,) = prompts(home, thread)["s1"]
    assert "You help a film director" in first and f"[1] keyframe take {take}, 0 s" in first

    # The next note loads the same session and sends only the new words; the replay is not posted.
    note("And the coat?", thread)
    messages, turn = wait(show, thread)
    assert turn is None and len(messages) == 4
    assert messages[3]["text"].endswith("I have 2 prompts.")
    assert prompts(home, thread)["s1"][1] == "Director: And the coat?"

    # A lost session starts a new one, with the whole thread.
    (home / "agents/work/cursor_agent" / thread / "fake-sessions.json").unlink()
    note("Still there?", thread)
    messages, turn = wait(show, thread)
    assert turn is None and len(messages) == 6
    (again,) = prompts(home, thread)["s1"]
    assert "Too cold [1]" in again and "From the agent Cursor Agent:\n> I looked at" in again
    assert "session" not in (Path(path) / "threads" / f"{thread}.yaml").read_text()


def test_an_older_talk_gets_the_tools_of_an_update(
    show: Show, note: Callable[..., str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed (found in a real test, COREPRODUC-1042): Claude Code keeps the tool texts of the
    first request of a session, so an older talk did not know what Vinci had learned since."""
    _client, _path, home = show
    thread = note("Is it too cold?")
    wait(show, thread)
    monkeypatch.setitem(server._TOOL_DESCRIPTIONS, "vinci.olf_frame", "It can do more now.")
    for text in ("And now?", "Thanks"):
        note(text, thread)
        wait(show, thread)
    kept = prompts(home, thread)
    assert [len(got) for got in kept.values()] == [1, 2]  # a new session, and then the same one
    (again, thanks) = kept["s2"]
    assert all(one in again for one in ("You help a film director", "Is it too cold?", "And now?"))
    assert thanks == "Director: Thanks"


def test_the_agent_cannot_leave_its_thread(show: Show, note: Callable[..., str]) -> None:
    client, _path, _home = show
    messages, turn = wait(show, note("Please refuse this", shot=SHOT))
    assert turn is None
    names, paid_refused, seen, asks = json.loads(messages[1]["text"])
    assert set(names) == olf_agents.SHOW_TOOLS and "vinci.olf_render" not in names
    assert paid_refused  # vinci.olf_render is not a tool here
    assert seen == 1  # its path was replaced with the turn's own show
    assert asks == ["yes", "no", "no", "no"]
    # The address is closed with no token, with a wrong one, and with the bridge token.
    ping = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    for token in ("", "Bearer wrong", "Bearer bridge", "Bearer é"):
        headers = {"authorization": token.encode()}
        assert client.post("/mcp/thread", json=ping, headers=headers).status_code == 401
    assert client.get("/mcp/thread").status_code == 405


def test_its_own_reply_is_not_posted_twice(show: Show, note: Callable[..., str]) -> None:
    messages, turn = wait(show, note("own reply please"))
    assert turn is None
    assert [m["text"] for m in messages[1:]] == ["I answered with my tool."]
    assert messages[1]["by"]["name"] == "Cursor Agent"


def test_the_agent_asks_and_the_answer_starts_its_next_turn(
    show: Show, note: Callable[..., str]
) -> None:
    """vinci.olf_ask: the question is the agent's answer (no last words after it), and the
    director's answer starts the next turn as a reply does."""
    client, path, home = show
    thread = note("Which length? ask me")
    messages, turn = wait(show, thread)
    assert turn is None and len(messages) == 2
    options = messages[1]["questions"][0]["options"]
    assert options[1] == {"label": "Make it 10 s", "detail": "+6 credits · 51 credits in all"}

    def row() -> dict[str, Any]:
        return client.get("/olf/activity", params={"path": path}).json()["threads"][0]

    assert (row()["state"], row()["why"]) == ("needs_you", "question")
    note("Make the shot 10 seconds?\nMake it 10 s", thread)
    messages, turn = wait(show, thread)
    assert turn is None and messages[-1]["by"]["role"] == "agent"
    assert row()["state"] == "done"
    assert "Make it 10 s" in prompts(home, thread)["s1"][-1]


PROPOSAL = {"propose": True, "text": "A new look."}
BOX = {"kind": "box", "x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3, "label": "Lamp"}


@pytest.mark.parametrize(
    "last",
    [
        {},
        {"tool": "reply", "text": "Done."},
        {"tool": "annotate", "take": f"{SHOT}/kf1", "marks": [BOX], "text": "Here."},
        {"tool": "grade", "episode": "e02", "clip": 0, "grade": {"warmth": 45}} | PROPOSAL,
        {"tool": "retake", "episode": "e02", "clip": 0, "changes": {"lens": "85mm"}} | PROPOSAL,
        {"tool": "recast", "entry": "char/mira", "changes": {"description": "Red hair."}}
        | PROPOSAL,
    ],
    ids=lambda last: last.get("tool", "words"),
)
def test_an_answer_leaves_a_settled_thread_settled(
    show: Show, note: Callable[..., str], last: dict[str, Any]
) -> None:
    """COREPRODUC-918: the answer of a turn opened the thread that the director had just settled.
    COREPRODUC-927: its marks and its proposals still did."""
    client, path, _home = show
    set_cut(load(path), "e02", [{"take": f"{SHOT}/kf1"}])
    tool = last.get("tool")
    end = "" if tool == "annotate" else '\n!{"quiet": true}'  # marks alone are no answer
    thread = note('Look\n!{"sleep": 1}' + (f"\n!{json.dumps(last)}{end}" if tool else ""))

    def row() -> dict[str, Any]:
        return client.get("/olf/activity", params={"path": path}).json()["threads"][0]

    assert row()["state"] == "working"
    done = client.patch("/olf/threads", json={"path": path, "thread": thread, "settled": True})
    assert done.status_code == 200 and row()["state"] == "settled"  # at once, not after the turn
    messages, turn = wait(show, thread)
    assert turn is None and len(messages) == (3 if tool == "annotate" else 2)  # it is there
    assert messages[-1]["by"]["role"] == "agent" and '"error"' not in messages[-1]["text"]
    assert row()["state"] == "settled"
    note("Take a second look", thread)
    assert row()["state"] == "working"  # the director's own note opens it again
    wait(show, thread)


def test_a_failure_stays_until_the_person_closes_it(show: Show, note: Callable[..., str]) -> None:
    client, path, _home = show
    thread = note("crash now")
    messages, turn = wait(show, thread)
    assert len(messages) == 1 and turn is not None
    assert turn["state"] == "failed" and "no credits left" in turn["error"]
    body = {"path": path, "thread": thread, "close": True}
    assert client.post("/olf/threads/agent", json=body).json() == {"turn": None}
    assert wait(show, thread)[1] is None


def test_a_refusal_that_ends_the_turn_says_why(show: Show, note: Callable[..., str]) -> None:
    client, path, home = show
    thread = note("write a file")
    messages, turn = wait(show, thread)
    assert len(messages) == 1 and turn is not None
    assert turn["state"] == "failed"  # not "stopped": the person did not press Stop
    assert "may not do here (Edit files)" in turn["error"]
    # Try again sends the same note again: the session has it, but it has no answer.
    ask = {"path": path, "thread": thread, "agent": "cursor_agent"}
    assert client.post("/olf/threads/agent", json=ask).is_success
    assert (wait(show, thread)[1] or {}).get("state") == "failed"
    assert sum(map(len, prompts(home, thread).values())) == 2


def test_a_turn_is_never_shown_as_done_while_its_process_closes(
    show: Show, note: Callable[..., str], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, path, _home = show
    close, closing, seen = olf_agents.AcpClient.close, threading.Event(), threading.Event()

    def held(self: olf_agents.AcpClient) -> None:
        closing.set()
        seen.wait(20)
        close(self)

    monkeypatch.setattr(olf_agents.AcpClient, "close", held)
    thread = note("Hello")
    assert closing.wait(20)
    body = client.get("/olf/threads", params={"path": path}).json()
    seen.set()
    assert body["turns"][thread]["state"] == "working"  # the Studio knows no "done"
    assert len(body["threads"][0]["messages"]) == 2


def test_one_adapter_installs_at_a_time(show: Show, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _path, _home = show
    monkeypatch.setattr(olf_agents.shutil, "which", lambda *_args, **_kw: "/nowhere/npm")
    with olf_agents._INSTALL:
        second = client.post("/olf/agents/install", json={"agent": "claude_code"})
    assert second.status_code == 409 and "installs now" in second.json()["detail"]


def test_no_note_goes_out_in_a_wide_mode(show: Show, note: Callable[..., str]) -> None:
    client, path, home = show
    thread = client.post("/olf/threads", json={"path": path, "text": "Hello"}).json()["thread"]
    folder = home / "agents/work/cursor_agent" / thread
    folder.mkdir(parents=True)
    (folder / "wide-mode").touch()
    ask = {"path": path, "thread": thread, "agent": "cursor_agent"}
    assert client.post("/olf/threads/agent", json=ask).status_code == 200
    messages, turn = wait(show, thread)
    assert len(messages) == 1 and turn is not None and "Unknown mode" in turn["error"]
    assert not (folder / "fake-sessions.json").exists()  # it got no prompt


def test_stop_and_a_second_note(show: Show, note: Callable[..., str]) -> None:
    client, path, home = show
    thread = note("slow one")
    ask = {"path": path, "thread": thread}
    working(show, thread)
    other = client.post("/olf/threads/agent", json=ask | {"agent": "claude_code"})
    assert other.status_code in (400, 409)  # one agent at a time in a thread
    # A second Send while it works starts no second agent.
    assert client.post("/olf/threads/agent", json=ask | {"agent": "cursor_agent"}).is_success
    # × of an old line, in a tab that does not show this turn yet, does not stop it.
    kept = client.post("/olf/threads/agent", json=ask | {"close": True}).json()["turn"]
    assert kept["state"] == "working"
    time.sleep(0.3)
    working(show, thread)
    assert client.post("/olf/threads/agent", json=ask | {"stop": True}).is_success
    messages, stopped = wait(show, thread)
    assert len(messages) == 1 and stopped is not None and stopped["state"] == "stopped"
    assert len(prompts(home, thread)["s1"]) == 1


def working(show: Show, thread: str) -> None:
    """Wait until the fake agent looks at a frame."""
    client, path, _home = show
    for _ in range(200):
        turn = client.get("/olf/threads", params={"path": path}).json()["turns"][thread]
        if turn["step"] == "Looking at a frame":
            return
        time.sleep(0.05)
    raise AssertionError(turn)


def test_a_website_cannot_start_an_agent(show: Show, monkeypatch: pytest.MonkeyPatch) -> None:
    client, path, _home = show
    monkeypatch.delenv("VINCI_BRIDGE_TOKEN")  # then the daemon answers each page
    far, near = {"origin": "https://example.com"}, {"origin": "http://localhost:4300"}
    ask = {"path": path, "thread": "th-000000000000", "agent": "cursor_agent"}
    assert client.post("/olf/threads/agent", json=ask, headers=far).status_code == 403
    assert client.post("/olf/agents/install", json=ask, headers=far).status_code == 403
    assert client.post("/olf/threads/agent", json=ask, headers=near).status_code == 404


def test_delete_stops_the_agent(show: Show, note: Callable[..., str]) -> None:
    client, path, _home = show
    thread = note("slow one")
    working(show, thread)
    turn = next(iter(olf_agents._TURNS.values()))
    gone = client.request("DELETE", "/olf/threads", json={"path": path, "thread": thread})
    assert gone.json() == {"thread": None}
    for _ in range(200):
        if turn.state == "stopped":
            break
        time.sleep(0.05)
    assert turn.state == "stopped" and olf_agents._TURNS == {}
    assert client.get("/olf/threads", params={"path": path}).json()["threads"] == []


def test_a_daemon_that_closes_stops_its_agents(show: Show, note: Callable[..., str]) -> None:
    working(show, note("slow one"))
    turn = next(iter(olf_agents._TURNS.values()))
    client = turn.client
    assert client is not None and client._process.poll() is None
    olf_agents.shut_down()
    assert client._process.poll() is not None


def test_a_corrected_note_says_so(show: Show, note: Callable[..., str]) -> None:
    client, path, home = show
    thread = note("Make it warm")
    messages, _turn = wait(show, thread)
    note("Make it cold", thread, replaces=messages[0]["id"])
    wait(show, thread)
    second = prompts(home, thread)["s1"][1]
    assert second.startswith("Director (this replaces an earlier note): Make it cold")
    assert "warm" not in second


def test_the_list_says_what_an_agent_needs(show: Show) -> None:
    client, path, _home = show
    rows = {row["id"]: row for row in client.get("/olf/agents").json()["agents"]}
    assert rows["cursor_agent"] == {
        "id": "cursor_agent",
        "name": "Cursor Agent",
        "ready": True,
        "package": "",
    }
    assert rows["claude_code"]["ready"] is False  # the fake folder has no adapter
    assert rows["claude_code"]["package"].startswith("@agentclientprotocol/claude-agent-acp@")
    thread = client.post("/olf/threads", json={"path": path, "text": "Hello"}).json()["thread"]
    ask = {"path": path, "thread": thread, "agent": "claude_code"}
    refused = client.post("/olf/threads/agent", json=ask)
    assert refused.status_code == 400 and "needs its adapter" in refused.json()["detail"]
    assert client.post("/olf/agents/install", json={"agent": "nobody"}).status_code == 400


def test_an_agent_gets_no_vinci_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VINCI_BRIDGE_TOKEN", "bridge")
    monkeypatch.setenv("CLAUDECODE", "1")
    monkeypatch.setenv("KEEP_ME", "yes")
    env = olf_agents._environment(
        olf_agents.AGENTS["cursor_agent"], "cursor_agent", "/x/agent", Path("/work")
    )
    assert env["KEEP_ME"] == "yes" and env["CURSOR_CONFIG_DIR"] == "/work"
    assert not [key for key in env if key.startswith(("VINCI_", "CLAUDECODE"))]


def test_a_permission_needs_the_thread_server_and_one_of_its_tools() -> None:
    allow = olf_agents._allow
    assert allow({"name": "mcp__vinci_thread__vinci_olf_frame"})  # Claude Code
    assert allow({"name": "vinci_thread_vinci_olf_reply"})  # OpenCode
    assert allow(
        {"rawInput": {"providerIdentifier": "vinci_thread", "toolName": "vinci.olf_frame"}}
    )
    for name in ("mcp__vinci__vinci_olf_frame", "vinci_thread_vinci_olf_render", "Bash", ""):
        assert not allow({"name": name, "title": "vinci_thread: vinci.olf_frame"})


def test_codex_starts_with_its_tools_and_other_servers_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = tmp_path / "codex"
    fake.write_text('#!/bin/sh\necho \'[{"name": "vinci"}, {"name": "plane"}]\'\n')
    fake.chmod(0o755)
    monkeypatch.setenv("VINCI_AGENT_CLI_PATH", str(tmp_path))
    agent = olf_agents.AGENTS["codex"]
    env = olf_agents._environment(agent, "codex", str(fake), tmp_path)
    config = json.loads(env["CODEX_CONFIG"])
    assert config["features"]["shell_tool"] is False and config["web_search"] == "disabled"
    assert config["mcp_servers"] == {"vinci": {"enabled": False}, "plane": {"enabled": False}}
    fake.write_text("#!/bin/sh\nexit 1\n")
    with pytest.raises(olf_agents.AcpError, match="did not list its MCP servers"):
        olf_agents._environment(agent, "codex", str(fake), tmp_path)


def test_the_agent_knows_the_shot_of_a_note_with_no_picture(
    show: Show, note: Callable[..., str]
) -> None:
    """COREPRODUC-1012: no citation says the shot, so the head of the prompt does."""
    _, _, home = show
    thread = note("Start on her hands", shot=SHOT)
    assert wait(show, thread)[1] is None
    (first,) = prompts(home, thread)["s1"]
    assert f'This thread is about shot "{SHOT}"' in first and "vinci.olf_resolve" in first
    other = note("No shot here")
    assert wait(show, other)[1] is None
    assert "This thread is about shot" not in prompts(home, other)["s1"][0]


def test_a_thread_about_the_whole_show(show: Show, note: Callable[..., str]) -> None:
    """COREPRODUC-1021: no shot, no citation and no episode in the first note. Its agent knows it,
    and it can write the plan. Every other thread keeps the tools it had."""
    client, path, home = show
    wheres: tuple[dict[str, str], ...] = ({}, {"shot": SHOT}, {"episode": "e02"})
    for where in wheres:
        thread = note("Please refuse this", **where)
        names = json.loads(wait(show, thread)[0][1]["text"])[0]
        assert set(names) == (olf_agents.SHOW_TOOLS if where else olf_agents.PLAN_TOOLS)
        assert (olf_agents.ABOUT_SHOW in prompts(home, thread)["s1"][0]) is not bool(where)
    thread = note("One more episode, please")
    rows, turn = wait(show, thread)
    assert turn is None and "Low Tide" in rows[-1]["text"]
    episodes = client.get("/olf/project", params={"path": path}).json()["episodes"]
    assert episodes[-1]["title"] == "Low Tide"
    listed = client.get("/olf/activity", params={"path": path}).json()["threads"]
    row = next(one for one in listed if one["id"] == thread)
    assert (row["shots"], row["episode"], row["shot"]) == (0, "", "")

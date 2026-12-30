"""What comes into a thread while its agent works (``olf_agents._hand``, COREPRODUC-1089): the agent
reads it before its next step. Two kinds of agents: ``opencode`` takes a message while it works, as
Claude Code and Codex do, and ``cursor_agent`` reads it in the answer of a tool."""

from __future__ import annotations

import json
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from vinci_daemon import olf_agents, olf_alone
from vinci_daemon.acp import AcpClient, AcpError
from vinci_olf import proposal, steps

from test_olf_agents import Show, note, show  # noqa: F401 - fixtures
from test_olf_alone import NEXT, awake, away  # noqa: F401 - fixtures
from test_olf_steps import make, offers
from test_olf_team import ask, prompts, quiet, rows, said, state, step, until  # noqa: F401

LOOK = {"tool": "status"}
COAT = "And the coat?"
QUESTION = {"question": "Which light?", "options": [{"label": "Warm"}, {"label": "Cold"}]}
Write = Callable[..., str]


@pytest.fixture(params=["cursor_agent", "opencode"])
def agent(request: pytest.FixtureRequest) -> str:
    return str(request.param)


@pytest.fixture
def write(show: Show, ask: Any, agent: str) -> Write:  # noqa: F811
    """Write a director's note with steps, and start the agent of the test. The thread's ID.
    ``file``: a file in the folder of the agent, which changes what it does."""
    client, path, home = show

    def run(*steps: dict[str, Any], text: str = "Go", thread: str = "", file: str = "") -> str:
        body = {"path": path, "thread": thread, "text": "\n".join([text, *map(step, steps)])}
        talk = str(client.post("/olf/threads", json=body).json()["thread"])
        folder = home / "agents/work" / agent / talk
        folder.mkdir(parents=True, exist_ok=True)
        if file:
            (folder / file).touch()
        body = {"path": path, "thread": talk, "agent": agent}
        started = client.post("/olf/threads/agent", json=body)
        assert started.status_code == 200, started.text
        return talk

    return run


def works(show: Show, talk: str) -> dict[str, Any]:  # noqa: F811
    """The thread while its agent works on the note, after its first look."""
    found = until(show, lambda t: state(t[talk]) == "working")[talk]
    time.sleep(0.4)
    return found


def test_a_note_is_read_before_the_next_step(show: Show, write: Write, agent: str) -> None:  # noqa: F811
    _client, _path, home = show
    talk = write(LOOK, {"sleep": 2}, LOOK, {"sleep": 1}, LOOK)
    first = works(show, talk)
    assert first["turn"]["read"] == first["messages"][0]["id"]
    write(text=COAT, thread=talk)
    now = rows(show)[talk]  # the page says that it is not read yet
    assert len(now["messages"]) == 2 and now["turn"]["read"] == first["turn"]["read"]
    note_id = now["messages"][1]["id"]
    until(show, lambda t: t[talk]["turn"] and t[talk]["turn"]["read"] == note_id)
    found = until(show, quiet)
    assert [m["by"]["role"] for m in found[talk]["messages"]] == ["director", "director", "agent"]
    _one, _two, came, _three = said(found, talk)
    assert came["news"] == f"{olf_agents.MEANWHILE}\n\nDirector: {COAT}"
    (prompt,) = prompts(home, talk, agent)  # the same turn
    # The same words of a script, in the answer of a tool, are not the director's.
    assert olf_agents.MIDWAY[agent == "opencode"] in prompt
    assert olf_agents.MIDWAY[agent != "opencode"] not in prompt
    # The next turn does not have it again.
    write(text="Thanks", thread=talk)
    until(show, quiet)
    assert prompts(home, talk, agent)[1] == "Director: Thanks"


def test_a_note_after_the_last_step_is_the_next_prompt(
    show: Show,  # noqa: F811
    write: Write,
    agent: str,
) -> None:
    _client, _path, home = show
    talk = write(LOOK, {"sleep": 1.5})
    works(show, talk)
    write(text=COAT, thread=talk)
    found = until(show, quiet)
    assert len(found[talk]["messages"]) == 4  # both have their answer
    assert prompts(home, talk, agent)[1] == f"Director: {COAT}"


def test_a_stop_loses_no_note(show: Show, write: Write, agent: str) -> None:  # noqa: F811
    """Claude Code and Codex drop a message that they did not read yet when they are stopped."""
    client, path, home = show
    talk = write(LOOK, {"sleep": 1}, LOOK, {"hold": True})
    works(show, talk)
    write(text=COAT, thread=talk)
    note_id = rows(show)[talk]["messages"][1]["id"]
    until(show, lambda t: t[talk]["turn"]["read"] == note_id)
    stop = {"path": path, "thread": talk, "stop": True}
    assert client.post("/olf/threads/agent", json=stop).is_success
    until(show, quiet)
    write(text="Go on", thread=talk)
    until(show, quiet)
    assert prompts(home, talk, agent)[1] == f"Director: {COAT}\n\nDirector: Go on"


@pytest.mark.parametrize("quiet_end", [False, True])
def test_the_words_after_a_question_count(show: Show, write: Write, quiet_end: bool) -> None:  # noqa: F811
    """No last words follow a question, but the director wrote something that they answer."""
    ending = [{"quiet": True}] if quiet_end else []
    talk = write(LOOK, {"sleep": 1}, {"tool": "ask", "questions": [QUESTION]}, *ending)
    works(show, talk)
    write(text=COAT, thread=talk)
    found = until(show, quiet)
    _go, _coat, question, *words = found[talk]["messages"]
    assert question["questions"] and not found[talk]["turn"]  # with no words it is no failure
    assert [COAT in one["text"] for one in words] == ([] if quiet_end else [True])


def test_a_reply_in_the_middle_is_not_the_last_answer(show: Show, write: Write) -> None:  # noqa: F811
    """The words after it were lost when the agent went on with its work after a reply."""
    reply = {"tool": "reply", "text": "I am at Shot 05."}

    def words(*steps: dict[str, Any]) -> list[str]:
        talk = write(*steps)
        found = until(show, quiet)
        assert not found[talk]["turn"]  # with no last words it is no failure
        return [one["text"] for one in found[talk]["messages"][1:]]

    first, last = words(LOOK, reply, LOOK)
    assert first == "I am at Shot 05." and last.startswith("[")
    assert words(LOOK, reply) == ["I am at Shot 05."]  # its answer, as before
    assert words(LOOK, reply, LOOK, {"quiet": True}) == ["I am at Shot 05."]


@pytest.mark.parametrize("agent", ["opencode"], indirect=True)
def test_an_agent_that_takes_no_message_now(show: Show, write: Write, agent: str) -> None:  # noqa: F811
    """It ended its turn just then: the note is the next prompt, as before."""
    _client, _path, home = show
    talk = write(LOOK, {"sleep": 1}, LOOK, file="no-steer")
    works(show, talk)
    write(text=COAT, thread=talk)
    found = until(show, quiet)
    assert "news" not in str(said(found, talk)) and len(found[talk]["messages"]) == 4
    assert prompts(home, talk, agent)[1] == f"Director: {COAT}"
    # The rules of Go on without me go with that prompt too, and not only that they still hold.
    write(LOOK, {"sleep": 1}, LOOK, thread=talk)
    works(show, talk)
    assert away(show, thread=talk, agent=agent).is_success
    until(show, quiet)
    assert prompts(home, talk, agent)[3].startswith(olf_alone.AWAY)


@pytest.mark.parametrize("agent", ["opencode"], indirect=True)
def test_a_note_that_is_read_after_the_answer(show: Show, write: Write) -> None:  # noqa: F811
    """Claude Code can do that on a busy computer. Both answers are there, and not in one line."""
    talk = write(LOOK, {"sleep": 1}, LOOK, file="late")
    works(show, talk)
    write(text=COAT, thread=talk)
    found = until(show, quiet)
    assert len(found[talk]["messages"]) == 3
    one, two = found[talk]["messages"][-1]["text"].split("\n\n", 1)
    assert COAT not in one and COAT in json.loads(two)[0]["news"]


def test_the_director_goes_away_while_it_works(show: Show, write: Write, agent: str) -> None:  # noqa: F811
    """It hears the rules at once. After a stop it hears them again, not only that they go on."""
    client, path, home = show
    talk = write(LOOK, {"sleep": 1}, LOOK, {"hold": True})
    works(show, talk)
    assert away(show, thread=talk, agent=agent).is_success
    until(show, lambda t: t[talk]["turn"]["read"] == t[talk]["messages"][1]["id"])
    assert client.post(
        "/olf/threads/agent", json={"path": path, "thread": talk, "stop": True}
    ).is_success
    until(show, quiet)
    write(text="Go on", thread=talk)
    until(show, quiet)
    again = prompts(home, talk, agent)[1]
    assert olf_alone.AWAY in again and olf_alone.AGAIN not in again
    assert "Director: Go on without me. Spend up to $5.00 on this project." in again


def test_a_note_ends_the_wait_for_a_step(
    show: Show,  # noqa: F811
    write: Write,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """While the director is away, an agent stays in its turn for a quick step (30 seconds). A note
    does not wait for the end of it."""
    draw, over = steps.render, threading.Event()

    def later(*args: Any, **opts: Any) -> Any:
        assert opts.get("dry_run") or over.wait(25)
        return draw(*args, **opts)

    monkeypatch.setattr(steps, "render", later)
    monkeypatch.setattr("vinci_olf.plan.following", lambda *_: "")  # no other work after it
    away(show)
    talk = write(make(NEXT[0]))
    until(show, lambda t: proposal.WORKING and offers(t, talk))
    write(text=COAT, thread=talk)
    found = until(show, lambda t: t[talk]["messages"][-1]["by"]["role"] == "agent" and quiet(t))
    assert proposal.WORKING  # the step is still at work
    assert COAT in found[talk]["messages"][-1]["text"]
    over.set()
    until(show, lambda t: quiet(t) and "1 picture is ready." in str(t[talk]["messages"]))


def test_a_request_beside_another_one(tmp_path: Path) -> None:
    """Its answer does not wait for the first one, and an agent that ends does not leave it alone."""
    script = (
        "import json, sys\n"
        "first, second = (json.loads(sys.stdin.readline()) for _ in range(2))\n"
        "print(json.dumps({'id': second['id'], 'result': {'outcome': 'injected'}}), flush=True)\n"
        "sys.stdin.readline()\n"
    )
    given: list[Any] = []
    args: dict[str, Any] = {"on_update": given.append, "allow": lambda _call: False}
    with AcpClient([sys.executable, "-c", script], cwd=tmp_path, env={}, **args) as client:
        client._send({"id": 900, "method": "session/prompt", "params": {}})
        assert client.beside("a", {}, seconds=10) == {"outcome": "injected"}
        began = time.monotonic()
        with pytest.raises(AcpError, match="the agent stopped"):
            client.beside("b", {}, seconds=10)
        assert time.monotonic() - began < 5

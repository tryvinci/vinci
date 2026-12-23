"""The predicted next note of a review thread (vinci_daemon.olf_predict), with the fake Claude Code
adapter of the Studio e2e over a real HTTP server."""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from vinci_daemon import olf_predict

from test_olf_agents import FAKES, Show, note, show, wait  # noqa: F401 - note and show are fixtures

WORDS = "Make the lamp warmer and keep the coat dark."


@pytest.fixture
def ask(
    show: Show,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[..., str]:
    """Write a director's note and start Claude Code (the fake adapter): the thread's ID."""
    client, path, _home = show
    dirs = os.pathsep.join([str(FAKES), str(FAKES.parent / "fake-adapters")])
    monkeypatch.setenv("VINCI_AGENT_CLI_PATH", dirs)
    monkeypatch.setattr(olf_predict, "_NEXT", {})

    def run(text: str, thread: str = "", agent: str = "claude_code") -> str:
        body = {"path": path, "thread": thread, "text": text}
        thread = client.post("/olf/threads", json=body).json()["thread"]
        started = client.post(
            "/olf/threads/agent", json={"path": path, "thread": thread, "agent": agent}
        )
        assert started.status_code == 200, started.text
        return thread

    return run


def next_note(show: Show, thread: str, seconds: float = 5) -> dict[str, Any] | None:  # noqa: F811
    """The thread's prediction as the Studio gets it, or None when none comes in ``seconds``."""
    client, path, _home = show
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        rows = client.get("/olf/threads", params={"path": path}).json()["threads"]
        if found := next(t for t in rows if t["id"] == thread).get("next"):
            assert isinstance(found, dict)
            return found
        time.sleep(0.05)
    return None


def offered(show: Show, thread: str, agent: str = "claude_code") -> bool:  # noqa: F811
    """True when the daemon asked the agent of the thread's last turn for a prediction."""
    file = show[2] / "agents/work" / agent / thread / "fake-predicts.json"
    return bool(json.loads(file.read_text()))


def test_it_follows_the_newest_answer_and_stays_out_of_the_show(
    show: Show,  # noqa: F811
    ask: Callable[..., str],
) -> None:
    client, path, home = show
    thread = ask("Too cold")
    messages, turn = wait(show, thread)
    assert turn is None and len(messages) == 2
    assert next_note(show, thread) == {"after": messages[1]["id"], "text": WORDS}
    kept = [*(Path(path) / "threads").glob("*"), home / "agents/sessions.json"]
    assert not [file for file in kept if WORDS in file.read_text()]
    # Its session got the notes only: no prompt was sent for the prediction.
    sessions = json.loads(
        (home / "agents/work/claude_code" / thread / "fake-sessions.json").read_text()
    )
    assert [len(prompts) for prompts in sessions.values()] == [1]

    # A newer note by the director, with or without a turn, takes it away.
    client.post("/olf/threads", json={"path": path, "thread": thread, "text": "Wait"})
    assert next_note(show, thread, 0.3) is None


def test_a_new_turn_does_not_wait_for_it(show: Show, ask: Callable[..., str]) -> None:  # noqa: F811
    client, path, _home = show
    thread = ask("late guess")
    messages, turn = wait(show, thread)  # the answer is there, and the turn has ended
    assert turn is None and len(messages) == 2
    old = olf_predict._NEXT[(str(Path(path).resolve()), thread)]
    started = time.monotonic()
    ask("And the coat?", thread)
    messages, turn = wait(show, thread)
    assert turn is None and len(messages) == 4
    assert time.monotonic() - started < olf_predict.WAIT / 3
    found = next_note(show, thread)
    assert found is not None and found["after"] == messages[3]["id"] and old.text == ""
    stop = {"path": path, "thread": thread, "stop": True}
    assert client.post("/olf/threads/agent", json=stop).json() == {"turn": None}


def test_the_wait_ends(
    show: Show,  # noqa: F811
    ask: Callable[..., str],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(olf_predict, "WAIT", 0.4)
    caplog.set_level("INFO", "vinci.olf")
    thread = ask("late guess")
    assert wait(show, thread)[1] is None
    assert next_note(show, thread, 1.5) is None
    assert f"next note: 0 characters for {thread}" in caplog.text
    assert "done after" in caplog.text and "failed" not in caplog.text  # its process ended well


def test_nothing_shows_when_it_says_nothing(show: Show, ask: Callable[..., str]) -> None:  # noqa: F811
    thread = ask("no idea")
    assert wait(show, thread)[1] is None
    assert next_note(show, thread, 1) is None
    assert offered(show, thread)


def test_off_asks_for_none(show: Show, ask: Callable[..., str]) -> None:  # noqa: F811
    client, _path, _home = show
    assert client.get("/olf/agents").json()["suggest"] is True  # on by default
    thread = ask("Too cold")
    assert next_note(show, thread)
    assert client.patch("/olf/agents", json={"suggest": False}).json()["suggest"] is False
    assert next_note(show, thread, 0.3) is None  # the one on screen goes too
    ask("And the coat?", thread)
    assert wait(show, thread)[1] is None
    assert not offered(show, thread) and next_note(show, thread, 1) is None
    assert client.patch("/olf/agents", json={"suggest": True}).json()["suggest"] is True


def test_an_agent_that_cannot_predict_is_not_asked(show: Show, ask: Callable[..., str]) -> None:  # noqa: F811
    thread = ask("Too cold", agent="cursor_agent")
    assert wait(show, thread)[1] is None
    assert not offered(show, thread, "cursor_agent")


def test_only_a_person_gets_one(show: Show, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    from vinci_olf import load
    from vinci_olf.threads import post

    monkeypatch.setattr(olf_predict, "_NEXT", {})
    path = show[1]
    director, claude = {"role": "director", "name": ""}, {"role": "agent", "name": "Claude Code"}
    other = {"role": "agent", "name": "Codex"}

    def expected(*authors: dict[str, str]) -> bool:
        thread = ""
        for by in authors:
            row = post(load(path), by=by, thread=thread, text="Words")
            thread = row["thread"]
        return olf_predict.expect(path, thread, "Claude Code") is not None

    assert expected(director, claude)
    assert expected(director, claude, claude)  # its marks, then its words
    assert not expected(claude, director, claude)  # an agent started this thread
    assert not expected(director, other, claude)  # an agent asked, not the person
    assert not expected(director, claude, director)  # a newer note
    assert olf_predict.expect(path, "th-000000000000", "Claude Code") is None


def test_words_reads_only_text() -> None:
    def row(*texts: object) -> dict[str, Any]:
        return {"suggestions": [{"prompt": [{"type": "text", "text": t} for t in texts]}]}

    assert olf_predict.words(row("  Warmer, please \n")) == "Warmer, please"
    assert olf_predict.words(row("ランプを暖かく")) == "ランプを暖かく"
    for bad in (row("…"), row(""), row(None), {"suggestions": []}, {"suggestions": "x"}, {}):
        assert olf_predict.words(bad) == ""
    # A picture cannot go into the text field: the first one that is only text counts.
    image = {"prompt": [{"type": "text", "text": "Like this"}, {"type": "image"}]}
    assert olf_predict.words({"suggestions": [image]}) == ""
    assert olf_predict.words({"suggestions": [image, *row("Warmer")["suggestions"]]}) == "Warmer"


def test_a_damaged_setting_is_off(tmp_path: Path) -> None:
    assert olf_predict.enabled(tmp_path)
    olf_predict.set_enabled(tmp_path, True)
    assert olf_predict.enabled(tmp_path)
    (tmp_path / "agents/settings.json").write_text("{")
    assert not olf_predict.enabled(tmp_path)

"""The model and the effort of an agent in a talk (vinci_daemon.olf_models, COREPRODUC-1089), with the
stand-in for Claude Code's adapter, which has models as the real one."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import pytest
from vinci_daemon import olf_models

from test_olf_agents import Show, _t, show, wait  # noqa: F401

ADAPTERS = Path(__file__).parents[1] / "apps/studio/e2e/fake-adapters"
CLAUDE = "claude_code"


@pytest.fixture
def claude(show: Show, monkeypatch: pytest.MonkeyPatch) -> Show:  # noqa: F811
    fakes = ADAPTERS.parent / "fake-cli"
    monkeypatch.setenv("VINCI_AGENT_CLI_PATH", f"{fakes}:{ADAPTERS}")
    return show


def _choose(show: Show, model: str, effort: str = "", thread: str = "") -> dict[str, Any]:  # noqa: F811
    client, path, _home = show
    body = {"agent": CLAUDE, "path": path, "thread": thread, "model": model, "effort": effort}
    answer = client.post("/olf/agents/model", json=body)
    assert answer.status_code == 200, answer.text
    return dict(answer.json())


def _menu(show: Show, thread: str = "") -> dict[str, Any]:  # noqa: F811
    client, path, _home = show
    ask = {"agent": CLAUDE, "path": path, "thread": thread}
    return dict(client.get("/olf/agents/model", params=ask).json())


def _says(show: Show, thread: str = "") -> tuple[str, str]:  # noqa: F811
    """Ask the agent in a talk what it works with."""
    client, path, _home = show
    note = {"path": path, "thread": thread} | _t("name your model")
    thread = client.post("/olf/threads", json=note).json()["thread"]
    ask = {"path": path, "thread": thread, "agent": CLAUDE}
    assert client.post("/olf/threads/agent", json=ask).status_code == 200
    messages, turn = wait(show, thread)
    assert turn is None, turn
    return thread, str(messages[-1]["text"])


def test_the_menu_has_what_the_agent_says(claude: Show) -> None:
    menu = _menu(claude)
    assert [(one["id"], one["name"], one["about"]) for one in menu["models"]] == [
        ("default", "Default (recommended)", "Big 3"),
        ("big", "Big 3", "For your toughest scenes"),
        ("small", "Small 3", "Fastest for quick answers"),
    ]
    assert (menu["model"], menu["effort"]) == ("default", "default")
    assert [one["id"] for one in menu["efforts"]] == ["default", "low", "high"]
    # No prompt went out for it, and the second time it does not start the agent.
    kept = list((claude[2] / "agents/work" / CLAUDE).rglob("fake-sessions.json"))
    assert not any(any(json.loads(one.read_text()).values()) for one in kept)
    began = time.monotonic()
    assert _menu(claude) == menu and time.monotonic() - began < 0.2


def test_a_talk_keeps_its_model_and_a_new_one_takes_the_last(claude: Show) -> None:
    _menu(claude)
    first, words = _says(claude)
    assert words == "model default and effort default"
    menu = _choose(claude, "big", "max", first)
    assert (menu["model"], menu["effort"]) == ("big", "max")
    assert [one["id"] for one in menu["efforts"]] == ["default", "low", "high", "max"]
    assert _says(claude, first)[1] == "model big and effort max"
    second, words = _says(claude)
    assert words == "model big and effort max"
    # Another choice in the second talk: the first one keeps its own, also in its next session.
    assert _choose(claude, "small", "max", second)["efforts"] == []
    assert _says(claude, second)[1] == "model small"
    assert _says(claude, first)[1] == "model big and effort max"
    assert _menu(claude, first)["model"] == "big" and _menu(claude, second)["model"] == "small"
    # Back to what the agent takes by itself.
    _choose(claude, "default", "default", first)
    assert _says(claude, first)[1] == "model default and effort default"


def test_a_model_that_is_gone(claude: Show) -> None:
    client, path, home = claude
    _menu(claude)
    _choose(claude, "big")
    (home / "agents/work" / CLAUDE / "no-models").touch()
    note = client.post("/olf/threads", json={"path": path} | _t("name your model")).json()
    ask = {"path": path, "thread": note["thread"], "agent": CLAUDE}
    client.post("/olf/threads/agent", json=ask)
    end = time.monotonic() + 15
    while True:
        rows = client.get("/olf/threads", params={"path": path}).json()
        turn = (rows.get("turns") or {}).get(note["thread"])
        if turn and turn["state"] == "failed":
            break
        assert time.monotonic() < end, rows
        time.sleep(0.1)
    assert "it has no Big 3 any more. Choose another model" in turn["error"]
    assert "big" not in [one["id"] for one in _menu(claude)["models"]]


def test_what_is_no_choice(claude: Show) -> None:
    client, path, _home = claude
    _menu(claude)
    body = {"agent": CLAUDE, "path": path, "model": "huge"}
    assert client.post("/olf/agents/model", json=body).status_code == 400
    assert client.get("/olf/agents/model", params={"agent": "nobody"}).status_code in (400, 404)
    # An agent with no models says so with an empty menu.
    menu = client.get("/olf/agents/model", params={"agent": "cursor_agent", "path": path}).json()
    assert menu == {"model": "", "effort": "", "models": [], "efforts": []}


def test_choices_in_groups() -> None:
    row = {"options": [{"group": "a", "name": "A", "options": [{"value": "x", "name": "X"}]}]}
    assert olf_models._values(row) == [{"id": "x", "name": "X", "about": ""}]

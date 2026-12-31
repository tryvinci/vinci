"""The model and the effort of an agent in a talk (COREPRODUC-1089), as the model menu of T3 Code.

Vinci has no list of models. Each agent says over ACP what the person's plan has: the options of a
session (``configOptions``) with the category ``model`` or ``thought_level``. A choice belongs to a
talk, and a new talk starts with the last one. An agent with no choice keeps its own.

``$VINCI_HOME/agents/models.json``, by agent: ``said`` (what it said last, so the menu opens at
once), ``last`` and ``talks`` (the choices).
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from vinci_daemon import olf_agents as agents
from vinci_daemon.acp import AcpClient, AcpError

log = logging.getLogger("vinci.agents")
router = APIRouter()
FILE = "models.json"
KINDS = {"model": "model", "effort": "thought_level"}  # our word, and the category of ACP
OLD_SECONDS = 3600  # an agent gets new models with an update, or with another plan
MOST_TALKS = 500
_ASKING = threading.Lock()  # one agent at a time
_FIRST = threading.Lock()  # two pages that open at once ask one time
_SILENT: dict[tuple[Path, str], str] = {}  # agents that did not say it, mostly not signed in: why


def _row(options: list[dict[str, Any]], kind: str) -> dict[str, Any] | None:
    return next((row for row in options if row.get("category") == KINDS[kind]), None)


def _values(row: dict[str, Any] | None) -> list[dict[str, str]]:
    """The choices of an option: they can be in groups."""
    out = []
    for one in (row or {}).get("options") or []:
        for value in one.get("options") or [one]:
            if name := str(value.get("value") or ""):
                about = str(value.get("description") or "")
                out.append({"id": name, "name": str(value.get("name") or name), "about": about})
    return out


def _keep(home: Path, agent: str, change: Callable[[dict[str, Any]], None]) -> None:
    with agents._LOCK:
        rows = agents._read(home, FILE)
        row = rows.setdefault(agent, {})
        change(row)
        agents._write(home, FILE, rows)


def _hear(home: Path, agent: str, options: list[dict[str, Any]], fresh: bool) -> None:
    """Keep what an agent said. ``fresh``: a new session, so its values are the agent's own."""
    models, efforts = (_values(_row(options, kind)) for kind in KINDS)
    now = {kind: str((_row(options, kind) or {}).get("currentValue") or "") for kind in KINDS}
    if not models and not fresh:
        return

    def change(row: dict[str, Any]) -> None:
        said = row.setdefault("said", {})
        said |= {"models": models, "at": time.time()}  # none: do not ask again soon
        said.setdefault("efforts", {})[now["model"]] = efforts
        if fresh:
            said["own"] = now

    _keep(home, agent, change)


def chosen(home: Path, agent: str, root: str, thread: str) -> dict[str, str]:
    """The choice for a talk: its own, else the last one of the person, else {}."""
    row = agents._read(home, FILE).get(agent) or {}
    return (row.get("talks") or {}).get(f"{thread} {root}") or row.get("last") or {}


def _set(client: AcpClient, session: str, row: dict[str, Any], value: str) -> list[dict[str, Any]]:
    params = {"sessionId": session, "configId": row["id"], "value": value}
    now = client.request("session/set_config_option", params, quiet=agents.OPEN)
    return now.get("configOptions") or []


def apply(client: AcpClient, turn: agents.Turn, opened: dict[str, Any], fresh: bool) -> None:
    """Give the session of a turn the model and the effort of its talk, before a prompt goes out.

    Raises:
        AcpError: the agent has the chosen model no more.
    """
    options = opened.get("configOptions") or []
    _hear(turn.home, turn.agent, options, fresh)
    want = chosen(turn.home, turn.agent, turn.root, turn.thread)
    if not want:  # no choice yet: the talk keeps what it starts with, also after a choice elsewhere
        now = {kind: str((_row(options, kind) or {}).get("currentValue") or "") for kind in KINDS}
        names = {one["id"]: one["name"] for one in _values(_row(options, "model"))}
        if not now["model"]:
            return
        want = now | {"name": names.get(now["model"], now["model"])}
    for kind in KINDS:
        row, value = _row(options, kind), want.get(kind) or ""
        if not value or row is None or row.get("currentValue") == value:
            continue
        if value not in [one["id"] for one in _values(row)]:
            if kind == "effort":  # another model has other ones
                continue
            name = want.get("name") or value
            raise AcpError(f"it has no {name} any more. Choose another model, then try again")
        options = _set(client, turn.session, row, value) or options
    _keep(turn.home, turn.agent, lambda row: _talk(row, turn.root, turn.thread, want))
    log.info("agent turn: %s works with %s", turn.agent, want.get("model") or "its own model")


def _talk(row: dict[str, Any], root: str, thread: str, want: dict[str, str]) -> None:
    talks = row.setdefault("talks", {})
    talks.pop(f"{thread} {root}", None)
    talks[f"{thread} {root}"] = want
    for old in list(talks)[:-MOST_TALKS]:
        del talks[old]


def ask(home: Path, agent: str, model: str = "") -> None:
    """Open a session of an agent only to read its models, and the efforts of ``model``. No prompt
    goes out, so it takes nothing from the person's plan.

    Raises:
        AcpError: the agent did not open one.
    """
    one = agents._agent(agent)
    command = agents._command(home, agent, one)
    folder = home / "agents" / "work" / agent / "models"
    folder.mkdir(parents=True, exist_ok=True)
    for name, text in one.files:
        (folder / name).write_text(text, encoding="utf-8")
    env = agents._environment(one, agent, command[0], folder)
    with (
        _ASKING,
        AcpClient(command, cwd=folder, env=env, on_update=_nothing, allow=_nothing) as client,
    ):
        info = {"name": "vinci-studio", "title": "Vinci Studio", "version": "1"}
        able = {"fs": {"readTextFile": False, "writeTextFile": False}}
        hello = {"protocolVersion": agents.VERSION, "clientCapabilities": able, "clientInfo": info}
        client.request("initialize", hello, quiet=agents.OPEN)
        params: dict[str, Any] = {"cwd": str(folder), "mcpServers": []}
        params |= {"_meta": one.meta} if one.meta else {}
        opened = client.request("session/new", params, quiet=agents.OPEN)
        options = opened.get("configOptions") or []
        _hear(home, agent, options, True)
        row = _row(options, "model")
        if model and row and row.get("currentValue") != model:
            session = str(opened.get("sessionId") or "")
            _hear(home, agent, _set(client, session, row, model), False)


def _nothing(_row: dict[str, Any]) -> bool:
    return False


def _said(home: Path, agent: str) -> dict[str, Any]:
    """What the agent said last; {} before it was asked."""
    return dict((agents._read(home, FILE).get(agent) or {}).get("said") or {})


def view(home: Path, agent: str, root: str, thread: str) -> dict[str, Any]:
    """The menu for a talk ("" a new one): the choice, and what the agent has."""
    said = _said(home, agent)
    own, want = said.get("own") or {}, chosen(home, agent, root, thread)
    model = want.get("model") or own.get("model") or ""
    efforts = (said.get("efforts") or {}).get(model) or []
    effort = want.get("effort") or (own.get("effort") if model == own.get("model") else "") or ""
    if effort not in [one["id"] for one in efforts]:
        effort = next((one["id"] for one in efforts if one["id"] == "default"), "")
    models = said.get("models") or []
    return {"model": model, "effort": effort, "models": models, "efforts": efforts}


class ChoiceBody(BaseModel):
    """``path`` and ``thread``: the talk; "" for one that starts next."""

    agent: str
    path: str = ""
    thread: str = ""
    model: str
    effort: str = ""


def _root(path: str) -> str:
    return str(Path(path).expanduser().resolve()) if path else ""


@router.get("/olf/agents/model")
def models(
    agent: str, request: Request, path: str = "", thread: str = "", again: bool = False
) -> dict[str, Any]:
    """The models of an agent for the menu of a talk. The first time it asks the agent.

    An agent that does not say them is asked again only with ``again``, when a person opens the
    menu: not on each page. ``error`` says why until then.
    """
    home = agents._home(request)
    agents._agent(agent)
    said = _said(home, agent)
    if "at" not in said:
        with _FIRST:
            silent = (home, agent) in _SILENT and not again
            if not silent and "at" not in (said := _said(home, agent)):
                try:
                    ask(home, agent)
                    _SILENT.pop((home, agent), None)
                except AcpError as exc:
                    log.warning("agent model: %s did not say its models: %s", agent, exc)
                    _SILENT[(home, agent)] = str(exc)
    if time.time() - said.get("at", time.time()) > OLD_SECONDS and not _ASKING.locked():
        threading.Thread(target=_again, args=(home, agent), name="vinci-models").start()
    menu = view(home, agent, _root(path), thread)
    return menu | {"error": "" if menu["models"] else _SILENT.get((home, agent), "")}


@router.post("/olf/agents/model")
def choose(body: ChoiceBody, request: Request) -> dict[str, Any]:
    """Keep the person's choice for a talk, and for the next new one. It counts from the agent's
    next turn on."""
    home, root = agents._home(request), _root(body.path)
    agents._agent(body.agent)
    said = _said(home, body.agent)
    name = next((one["name"] for one in said.get("models") or [] if one["id"] == body.model), "")
    if not name:
        raise HTTPException(400, "this agent has no such model")
    if body.model not in (said.get("efforts") or {}):
        _asked(home, body.agent, body.model)
    want = {"model": body.model, "name": name, "effort": body.effort}

    def change(row: dict[str, Any]) -> None:
        row["last"] = want
        if body.thread:
            _talk(row, root, body.thread, want)

    _keep(home, body.agent, change)
    log.info("agent model: %s takes %s %s", body.agent, body.model, body.effort)
    return view(home, body.agent, root, body.thread)


def _asked(home: Path, agent: str, model: str = "") -> None:
    try:
        ask(home, agent, model)
    except AcpError as exc:
        log.warning("agent model: %s did not say its models: %s", agent, exc)
        raise HTTPException(502, f"it did not say its models: {exc}") from exc


def _again(home: Path, agent: str) -> None:
    try:
        ask(home, agent)
    except (AcpError, HTTPException, OSError) as exc:
        log.warning("agent model: %s did not say its models again: %s", agent, exc)

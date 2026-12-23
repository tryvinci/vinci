"""``GET /olf/activity``: the review threads of every show, for the Activity panel (COREPRODUC-864).

One row for each thread that no other thread of its show started: the threads of helper agents
count in the row of the thread above them. ``olf_routes`` has the route.
"""

from __future__ import annotations

from collections.abc import Iterable
from functools import partial
from typing import Any

from vinci_daemon import olf_agents

LIVE = ("starting", "working", "waiting")  # as turnLive in the Studio
# What a row keeps of vinci_olf.activity's summary.
FIELDS = "id title agent_title created updated count last by agent words episode shot cut".split()


def rows(shows: Iterable[dict[str, str]], engine: Any = None) -> dict[str, Any]:
    """The threads of these shows, the newest message first.

    Args:
        shows: ``path`` and ``title`` of each show, as ``GET /olf/shows`` lists them.
        engine: The runtime: it knows how the render of a proposed take stands.

    Returns:
        ``threads`` and ``loading``, how many threads the next reads still add. Each row has:

        * ``show``, ``show_title``; ``id``, ``title``, ``agent_title`` (still an agent's first
          words, so it can have Markdown), ``created``, ``updated``, ``count`` (its messages),
          ``last`` (the newest message's ID, for a delete), ``by`` (who wrote it), ``agent`` and
          ``words`` (the last ones, short).
        * ``episode``, ``shot`` and ``cut``: the place of its first citation, or "". ``shots``: how
          many shots the thread and its helpers name (not one: it opens on its own page).
        * ``state``: ``working`` (its agent or a helper works, or a proposed take renders),
          ``settled``, ``done`` (the agent's last answer waits for the director) or
          ``needs_you``, with ``why``: ``failed``, ``stopped``, ``proposal`` or ``no_answer``.
        * ``turn``: its agent's turn, or None. ``agents``: ``[ended, total]`` when helpers work.
    """
    from vinci_olf import activity  # not at daemon start, as olf_routes._load_olf

    listed = {show["path"]: show["title"] for show in shows}
    found, late = activity.summaries(listed)
    out = []
    for path, title in listed.items():
        threads, turns = found[path], olf_agents.turns(path)
        above = {key: _above(threads, row) for key, row in threads.items()}
        kids: dict[str, list[dict[str, Any]]] = {}
        for row in threads.values():
            kids.setdefault(above[row["id"]], []).append(row)
        busy = any(_live(turns, key) for key in turns)
        for row in kids.get("", ()):
            if row["above"] in late.get(path, ()):
                continue  # a helper whose parent is not read yet
            turn = turns.get(row["id"])
            team = _team(kids, turns, row) if busy else []
            live = sum(_live(turns, one) for one in team)
            state, why = _state(row, turn, live, partial(activity.proposal, path, row, engine))
            out.append(
                {"show": path, "show_title": title, "state": state, "why": why, "turn": turn}
                | {key: row[key] for key in FIELDS}
                | {"shots": len(_shots(kids, row))}
                | {"agents": [len(team) - live, len(team)] if live and len(team) > 1 else None}
            )
    out.sort(key=lambda row: (row["updated"], row["id"]), reverse=True)
    return {"threads": out, "loading": sum(map(len, late.values()))}


def _state(row: dict[str, Any], turn: Any, live: int, proposal: Any) -> tuple[str, str]:
    """The group of a row, and why it needs the director."""
    if row["settled"]:  # also while its agent works: a press of Settle always shows
        return "settled", ""
    if live:
        return "working", ""
    if turn:
        return "needs_you", turn["state"]  # failed or stopped, until the director closes its line
    if asked := proposal():  # only here: it reads more files
        return ("needs_you", "proposal") if asked == "waits" else ("working", "")
    return ("done", "") if row["answered"] else ("needs_you", "no_answer")


def _live(turns: dict[str, Any], thread: str) -> bool:
    return turns.get(thread, {}).get("state") in LIVE


def _above(threads: dict[str, Any], row: dict[str, Any]) -> str:
    """The thread that started this one; "" for a gone one and in a loop (``threadTree``)."""
    up, seen = threads.get(row["above"]), set()
    while up and up["id"] != row["id"] and up["id"] not in seen:
        seen.add(up["id"])
        up = threads.get(up["above"])
    return "" if row["above"] not in threads or (up and up["id"] == row["id"]) else row["above"]


def _shots(kids: dict[str, list[dict[str, Any]]], row: dict[str, Any]) -> set[str]:
    """The shots that a thread and the threads below it name."""
    return set(row["shots"]).union(*(_shots(kids, kid) for kid in kids.get(row["id"], ())))


def _team(
    kids: dict[str, list[dict[str, Any]]], turns: dict[str, Any], top: dict[str, Any]
) -> list[str]:
    """The agents of the work in a thread, itself first: the ones that work, and the ones that its
    agents started since the director's last note there (``agentTeam`` in the Studio)."""

    def works(row: dict[str, Any]) -> bool:
        return _live(turns, row["id"]) or any(map(works, kids.get(row["id"], ())))

    def add(row: dict[str, Any]) -> list[str]:
        below = (k for k in kids.get(row["id"], ()) if k["created"] >= top["noted"] or works(k))
        return [row["id"], *(key for kid in below for key in add(kid))]

    return add(top)

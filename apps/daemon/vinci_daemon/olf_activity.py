"""``GET /olf/activity``: the review threads of every show, for the Activity panel (COREPRODUC-864).

One row for each thread that no other thread of its show started: the threads of helper agents
count in the row of the thread above them. ``olf_routes`` has the route.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

from vinci_daemon import olf_agents

LIVE = ("starting", "working", "waiting")  # as turnLive in the Studio
IMAGES = (".png", ".jpg", ".jpeg", ".webp")
_STILLS: dict[
    Path, tuple[int, list[str]]
] = {}  # a shot's takes folder: its stamp, pictures (oldest first)
# What a row keeps of vinci_olf.activity's summary.
FIELDS = "id title agent_title created updated count last by agent words".split()
FIELDS += "episode shot cut entry start of".split()


def rows(shows: Iterable[dict[str, Any]], engine: Any = None) -> dict[str, Any]:
    """The threads of these shows, the newest message first.

    Args:
        shows: ``path`` and ``title`` of each show, as ``GET /olf/shows`` lists them, and
            ``numbers``, ``still`` and ``homes`` (``vinci_olf.api.show_card``) when they are known.
        engine: The runtime: it knows how the render of a proposed take stands.

    Returns:
        ``threads`` and ``loading``, how many threads the next reads still add. Each row has:

        * ``show``, ``show_title``; ``id``, ``title``, ``agent_title`` (still an agent's first
          words, so it can have Markdown), ``created``, ``updated``, ``count`` (its messages),
          ``last`` (the newest message's ID, for a delete), ``by`` (who wrote it), ``agent`` and
          ``words`` (the last ones, short).
        * ``episode``, ``shot`` and ``cut``: the place of its first citation, else of the shot that
          the thread names, or "". ``number``: the number of that shot in its episode, or None.
          ``home``: what the director calls that episode or scene (``First rain``), None when
          that is its code (``E02``). ``shots``: how many shots the thread and its helpers name
          (not one: it opens on its own page). ``entry``: what it is about in the show's world
          (``world``: all of it), or "". ``start``: the talk that started the show. ``of``: the
          parts of the show that it brings to their end, or none.
        * ``state``: ``working`` (its agent or a helper works, or a step or a proposed take is in
          work), ``settled``, ``done`` (the agent's last answer waits for the director) or
          ``needs_you``, with ``why``: ``question`` (an agent of it asks, ``vinci.olf_ask``),
          ``approval`` (it offers the next step, ``olf_steps``), ``failed``, ``stopped``,
          ``proposal`` or ``no_answer``.
        * ``turn``: its agent's turn, or None. ``agents``: ``[ended, total]`` when helpers work.
        * ``snoozed``: ``{at, until}`` while the director snoozed it (``until`` None: until a new
          message), else None. ``entry_name``: the name of its entry, whose picture is then
          ``picture`` (``views``: it shows four views, side by side). ``picture``: a picture of its
          first citation in the show (the cited keyframe, else the newest keyframe of that shot),
          else of the first shot that it brings to its end; of a thread that names no shot, the
          ``still`` of its show; else "".
    """
    from vinci_olf import activity  # not at daemon start, as olf_routes._load_olf

    shows = list(shows)
    listed = {show["path"]: show["title"] for show in shows}
    numbers = {show["path"]: show.get("numbers") or {} for show in shows}
    stills = {show["path"]: show.get("still") or "" for show in shows}
    homes = {show["path"]: show.get("homes") for show in shows}
    # First: an agent that ends during the read still works in it (as in GET /olf/threads).
    working = {path: olf_agents.turns(path) for path in listed}
    found, late = activity.summaries(listed)
    out, now = [], datetime.now(UTC)
    for path, title in listed.items():
        threads, turns = found[path], working[path]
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
            asks, offers = _asks(kids, row), _offers(kids, turns, row)
            stands = partial(activity.proposal, path, engine=engine)
            state, why = _state(row, turn, live, bool(asks), offers, stands)
            snoozed = activity.snoozed(row["snoozed"], now)
            if snoozed and max([asks, *(one["offers"] for one in offers)]) >= snoozed["at"]:
                snoozed = None  # a helper asked after the snooze: only its own thread woke
            shots = _shots(kids, row)
            out.append(
                {"show": path, "show_title": title, "state": state, "why": why, "turn": turn}
                | {key: row[key] for key in FIELDS}
                | {"number": numbers[path].get(row["shot"]), "shots": len(shots)}
                | {"home": _home(homes[path], row)}
                | {"agents": [len(team) - live, len(team)] if live and len(team) > 1 else None}
                | {
                    "snoozed": snoozed,
                    "picture": _picture(path, row, numbers[path])
                    or ("" if shots else stills[path]),
                }
                | _face(path, row["entry"])
            )
    out.sort(key=lambda row: (row["updated"], row["id"]), reverse=True)
    return {"threads": out, "loading": sum(map(len, late.values()))}


def _home(homes: dict[str, str] | None, row: dict[str, Any]) -> str | None:
    """The name of the place of a row in a show with names in place of codes; else None."""
    if homes is None:
        return None
    scene = "" if row["cut"] else row["shot"].rpartition("/")[0]
    return homes.get(scene) or homes.get(row["episode"], "")


def _state(
    row: dict[str, Any],
    turn: Any,
    live: int,
    asks: bool,
    offers: list[dict[str, Any]],
    stands: Callable[[dict[str, Any]], str],
) -> tuple[str, str]:
    """The group of a row, and why it needs the director. ``stands`` (``activity.proposal``) reads
    more files, so it is only for the threads whose offers can decide."""
    if row["settled"]:  # also while its agent works: a press of Settle always shows
        return "settled", ""
    if asks:  # a question waits, also while other helpers work
        return "needs_you", "question"
    steps = {stands(one) for one in offers}
    if "step" in steps:
        return "needs_you", "approval"
    if live or "renders" in steps:
        return "working", ""
    if turn:
        return "needs_you", turn["state"]  # failed or stopped, until the director closes its line
    if asked := stands(row):
        return ("needs_you", "proposal") if asked == "waits" else ("working", "")
    return ("done", "") if row["answered"] else ("needs_you", "no_answer")


def _asks(kids: dict[str, list[dict[str, Any]]], row: dict[str, Any]) -> str:
    """When the thread, or one below it, asked a question that still waits; "" for none."""
    return max([row["asks"], *(_asks(kids, kid) for kid in kids.get(row["id"], ()))])


def _offers(
    kids: dict[str, list[dict[str, Any]]], turns: dict[str, Any], row: dict[str, Any]
) -> list[dict[str, Any]]:
    """The thread and the ones below it that offer a step with no answer yet, as the page shows them
    (``openSteps``): not a settled one, nor one whose agent works on the director's next words."""
    below = [one for kid in kids.get(row["id"], ()) for one in _offers(kids, turns, kid)]
    works = turns.get(row["id"], {}).get("state") in ("starting", "working")
    return [row, *below] if row["offers"] and not row["settled"] and not works else below


def _picture(root: str, row: dict[str, Any], shots: Iterable[str]) -> str:
    """A picture for the row, as a path in the show: the one of its first citation. A thread that
    cites nothing and brings parts of the show to their end (a scene) gets the first one of these
    parts. ``shots``: all the shots of the show, in story order."""
    shot, _, name = row["take"].rpartition("/")
    if shot or not row["of"]:
        return _keyframe(root, shot, name if row["kind"] == "keyframe" else "")
    parts = tuple(f"{part}/" for part in row["of"])
    own = (_keyframe(root, one) for one in shots if f"{one}/".startswith(parts))
    return next(filter(None, own), "")


def _keyframe(root: str, shot: str, name: str = "") -> str:
    """The file of this keyframe of a shot, else of the newest one, else "". It lists one folder
    only when that folder changed."""
    # A thread file can be edited by hand: a path never leaves the show.
    if not shot or shot.startswith("/") or ".." in shot.split("/"):
        return ""
    folder = Path(root) / "takes" / shot
    try:
        stamp = folder.stat().st_mtime_ns
        kept = _STILLS.get(folder)
        if not kept or kept[0] != stamp:
            with os.scandir(folder) as entries:
                found = [e for e in entries if e.name.lower().endswith(IMAGES) and e.is_file()]
            found.sort(key=lambda entry: entry.stat().st_mtime_ns)
            if len(_STILLS) > 5000:
                _STILLS.clear()
            kept = _STILLS[folder] = (stamp, [entry.name for entry in found])
    except OSError:
        return ""  # no takes of this shot on this computer
    own = [one for one in kept[1] if name and one.rpartition(".")[0] == name]
    pick = own[-1] if own else kept[1][-1] if kept[1] else ""
    return f"takes/{shot}/{pick}" if pick else ""


def _face(root: str, entry: str) -> dict[str, Any]:
    """The name of what a thread is about in the show's world, with its picture; {} for none."""
    if not entry or entry == "world" or ".." in entry:
        return {}
    from vinci_olf.world import face

    if not (found := face(Path(root), entry)):
        return {}
    shown = {"picture": found["picture"], "views": found["views"]} if found["picture"] else {}
    return {"entry_name": found["name"]} | shown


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

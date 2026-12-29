"""The review threads of many shows in short form, for the Studio's Activity panel (COREPRODUC-864).

The panel asks every few seconds for every show, so a thread file is read once and only a short
summary of it is kept, for as long as the file is the same. A quiet read is a folder list and a
``stat`` per file. ``project.read`` keeps 1000 files, which many shows go over: hence this cache.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from vinci_olf import proposal as proposals
from vinci_olf.project import OlfError
from vinci_olf.threads import MAX_THREADS, THREAD, _head, _read, _title, folder

log = logging.getLogger(__name__)
MAX_WORDS = 160  # characters of a thread's last words
BUDGET = 1.0  # seconds of parsing for one read: the newest files first, the next read goes on
Stamp = tuple[int, int, int]
_KEPT: dict[Path, dict[str, tuple[Stamp, dict[str, Any] | None]]] = {}  # threads/: its files
_LOCK = threading.Lock()


def summaries(
    roots: Iterable[Path | str], budget: float = BUDGET
) -> tuple[dict[str, dict[str, dict[str, Any]]], dict[str, set[str]]]:
    """The threads of each show, short. Reads only ``threads/`` and never loads a show.

    Args:
        roots: The show folders. One that is no show folder now is skipped with a warning.
        budget: The seconds that this call can parse new and changed files (at least one of them).

    Returns:
        ``{root: {thread: summary}}`` and ``{root: {thread, ...}}``, the threads that are not read
        yet. A damaged thread is in neither (``threads._read`` logs it once for each change).
    """
    done: dict[str, dict[str, dict[str, Any]]] = {}
    late: dict[str, set[str]] = {}
    todo: list[tuple[int, str, Path, str, Stamp]] = []
    with _LOCK:
        for root in map(str, roots):
            done[root] = {}
            try:
                here = folder(root)
                files = _files(here)
            except (OlfError, OSError) as exc:
                log.warning("skipped the threads of %s: %s", root, type(exc).__name__)
                continue
            old = _KEPT.get(here, {})
            kept = _KEPT[here] = {k: old[k] for k in files if k in old and old[k][0] == files[k]}
            todo += [(at[0], root, here, k, at) for k, at in files.items() if k not in kept]
            done[root] = {k: row for k, (_, row) in kept.items() if row}
        end = time.monotonic() + budget
        todo.sort(key=lambda row: row[0], reverse=True)
        for n, (_, root, here, key, stamp) in enumerate(todo):
            if n and time.monotonic() > end:
                late.setdefault(root, set()).add(key)
                continue
            data = _read(here / f"{key}.yaml")
            row = _short(data) if data else None
            _KEPT[here][key] = (stamp, row)
            if row:
                done[root][key] = row
    if todo:
        left = sum(map(len, late.values()))
        log.info("activity: read %d changed threads, %d wait", len(todo) - left, left)
    return done, late


def last_talk(root: Path | str) -> str:
    """The thread that a show opens on: of the open ones that the director started, the one that was
    written in last. "" for none."""
    rows, now = summaries([root])[0][str(root)], datetime.now(UTC)
    talks = [
        row
        for row in rows.values()
        if not row["settled"] and not snoozed(row["snoozed"], now) and row["above"] not in rows
    ]
    last = max(talks, key=lambda row: (row["updated"], row["id"]), default=None)
    return str(last["id"]) if last else ""


def snoozed(value: Any, now: datetime) -> dict[str, Any] | None:
    """The snooze of a thread while it holds: a new message removed it from the file already."""
    if not value:
        return None
    try:
        over = value["until"] is not None and datetime.fromisoformat(value["until"]) <= now
    except (TypeError, ValueError):
        return None  # a hand-edited time: the row shows
    return None if over else {"at": value["at"], "until": value["until"]}


def proposal(root: Path | str, row: dict[str, Any], engine: Any = None) -> str:
    """How the proposals of a thread stand now (``proposal.add_state``, which uses ``engine``).

    Returns:
        ``step``: the agent offers the next step of the show. ``waits``: another one waits for the
        director: a grade or a price to accept, a new take to use, a render that failed or that
        something holds. ``renders``: a step or a new take is in work. Else "".
    """
    if not row["proposals"]:
        return ""
    messages = [message | {"proposal": dict(message["proposal"])} for message in row["proposals"]]
    proposals.add_state(folder(root).parent, messages, engine)
    now = [m["proposal"] for m in messages if m["proposal"] and m["proposal"]["current"]]
    if any(p["state"] == "open" and p.get("kind") in proposals.STEPS for p in now):
        return "step"
    if any(p["state"] in ("open", "drawn", "ready", "failed") or p.get("why") for p in now):
        return "waits"
    return "renders" if any(p["state"] == "rendering" for p in now) else ""


def _files(here: Path) -> dict[str, Stamp]:
    """The thread files of a show with their stamps, the newest ``MAX_THREADS`` as ``threads``."""
    if not here.is_dir():
        return {}
    found = {}
    with os.scandir(here) as entries:
        for entry in entries:
            name = entry.name.removesuffix(".yaml")
            if name == entry.name or not THREAD.fullmatch(name):
                continue
            at = entry.stat(follow_symlinks=False)
            found[name] = (at.st_mtime_ns, at.st_size, at.st_ino)
    return dict(sorted(found.items(), key=lambda row: row[1][0])[-MAX_THREADS:])


def _short(data: dict[str, Any]) -> dict[str, Any]:
    """What a row of the panel needs of a thread."""
    messages = data["messages"]
    head, last = _head(data), messages[-1]
    # Its own talk: not a task or a result that came from another thread.
    own = next((m for m in reversed(messages) if "thread" not in m["by"]), None)
    agents = (m for m in reversed(messages) if m["by"]["role"] == "agent")
    agent = next((m for m in agents if not m.get("answers")), None)  # not Vinci, after a step
    notes = [m["created"] for m in messages if m["by"]["role"] == "director"]
    # An open question: an agent asked after the director's last message (``threads.ask``).
    asked = [n for n, m in enumerate(messages) if m.get("questions") and not m.get("replaced_by")]
    said = [n for n, m in enumerate(messages) if m["by"]["role"] == "director"]
    # An offered step that no later message ends: a thread has one at a time.
    steps = [m for m in messages if m.get("proposal", {}).get("kind") in proposals.STEPS]
    ended = {m.get("answers") for m in messages}
    cite = next((cite for m in messages for cite in m["cites"]), None)
    cut = cite.get("cut") if cite else None
    shot = cite["shot"] if cite else data.get("shot", "")
    words = " ".join("".join(p for p in last["parts"] if isinstance(p, str)).split())
    return {
        "id": data["id"],
        "title": data["title"] or "Note",
        "agent_title": head["by"]["role"] == "agent" and data["title"] == _title(head),
        "created": data["created"],
        "updated": last["created"],
        "settled": bool(data["settled_at"]),
        "above": data.get("started_by", {}).get("thread", ""),
        "noted": notes[-1] if notes else "",
        # When it asked, or "".
        "asks": (
            messages[asked[-1]]["created"] if asked and asked[-1] > max(said, default=-1) else ""
        ),
        # When it offered that step, or "". Its files say if it waits or is at work (``proposal``).
        "offers": steps[-1]["created"] if steps and steps[-1]["id"] not in ended else "",
        "snoozed": data.get("snoozed"),
        # The first citation, for the row's picture: its take and kind.
        "take": cite["take"] if cite else "",
        "kind": cite["kind"] if cite else "",
        # The agent's last answer is the last word (not one that it gave while others worked).
        "answered": bool(own and own["by"]["role"] == "agent" and not own.get("interim")),
        "count": len([m for m in messages if not m.get("replaced_by")]),
        "last": last["id"],
        "by": last["by"]["role"],
        "agent": agent["by"]["name"] if agent else "",
        "words": words if len(words) <= MAX_WORDS else words[: MAX_WORDS - 1].rstrip() + "…",
        # The place: its first citation, else the shot that the thread itself names.
        "episode": cut["episode"] if cut else shot.split("/")[0],
        "shot": shot,
        "cut": bool(cut),
        "entry": data.get("entry", ""),  # what it is about in the show's world, or "world"
        "start": bool(data.get("start")),  # the talk that started the show
        "of": data.get("of", []),  # the parts of the show that it brings to their end
        # Every shot that it names: its own, a citation, the clip of a proposal, or each shot of a
        # proposed look (Studio: `threadShots`).
        "shots": sorted(
            {one for one in (data.get("shot"),) if one}
            | {c["shot"] for m in messages if not m.get("replaced_by") for c in m["cites"]}
            | {
                shot
                for m in messages
                if (plan := m.get("proposal")) and not m.get("replaced_by")
                for shot in proposals.shots_of(plan)
            }
        ),
        # With the messages that end a step, which have no proposal of their own.
        "proposals": [
            {key: m.get(key) or "" for key in ("id", "replaced_by", "answers")}
            | {"proposal": m.get("proposal") or {}, "started": m.get("started", [])}
            for m in messages
            if m.get("proposal") or m.get("answers")
        ],
    }

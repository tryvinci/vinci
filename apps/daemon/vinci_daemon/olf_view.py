"""An agent shows the director a place in the open director view, and reads what is on the screen
(``vinci.olf_view``, COREPRODUC-861).

Each open director view tells the daemon once a second what is on its screen (``POST /olf/view``),
and the answer has the move that an agent asked for. So no request stays open, a hidden page asks
nothing, and after a restart of the daemon the next report is enough. All of it is only in memory.

A move is a view command and nothing more: the page goes to a place that the show has. The page
decides how: while the director works in it, the move is only a line with **Go**.
"""

from __future__ import annotations

import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from vinci_mcp.olf_tools import SCHEMAS

from vinci_daemon.projects import show_key

log = logging.getLogger("vinci.olf.view")
router = APIRouter()

FRESH = 5.0  # seconds without a report before a page on screen counts as closed
HIDDEN = 600.0  # the same for a page behind another window: it asks nothing, and a move waits there
ANSWER = 3.0  # how long a call waits for the page's answer: the page asks every second
MOST = 20  # open pages that the daemon keeps

Id = Field(default="", max_length=200)


class Screen(BaseModel):
    """What a director view shows. ``at``: "" (the grid), "cut", "thread" (a
    thread's own page), "world" (with ``entry``: the page of one entry) or a shot; ``time``:
    seconds in the take's file, or in the cut (then ``take_time`` is the second of the take);
    ``work``: what the director does there, so a move only shows as a line."""

    episode: str = Id
    at: str = Id
    entry: str = Id
    take: str = Id
    time: float | None = None
    take_time: float | None = None
    clip: int | None = None
    playing: bool = False
    thread: str = Id
    work: str = Id


class ViewBody(BaseModel):
    """A report of one page: ``tab`` names it, and ``n`` counts its reports."""

    path: str = Field(max_length=4096)
    tab: str = Field(min_length=1, max_length=64)
    n: int
    idle: float = 0  # seconds since the director last used the page
    hidden: bool = False
    closed: bool = False
    screen: Screen = Field(default_factory=Screen)
    done: str = Id  # the last move that the page got, and what it did with it
    result: Literal["", "moved", "offered", "failed"] = ""


@dataclass(eq=False)
class Tab:
    """An open director view, from its last report. The times are monotonic."""

    root: str
    n: int = 0
    screen: dict[str, Any] = field(default_factory=dict)
    seen: float = 0
    used: float = 0
    hidden: bool = False
    closed: bool = False
    move: dict[str, Any] | None = None  # what the page has not answered yet
    result: str = ""  # its answer to the last one


_TABS: dict[str, Tab] = {}
_CHANGED = threading.Condition()  # guards _TABS and _STUDIO, and tells a call about each report
_STUDIO = ""  # the host and port of the last page that reported


@router.post("/olf/view", tags=["olf"])
def report_view(body: ViewBody, request: Request) -> dict[str, Any]:
    """Keep what a director view shows, and answer with the move that waits for it (or null).

    The page gets the same move again until it says what it did with it (``done``).
    """
    global _STUDIO
    root, now = show_key(body.path), time.monotonic()
    with _CHANGED:
        # The Studio passes the request on with the name that the browser used (``bridge_auth``).
        _STUDIO = request.headers.get("x-forwarded-host", "").split(",")[0].strip() or _STUDIO
        tab = _TABS.get(body.tab)
        if tab and body.n <= tab.n:  # an older report that came late, also after the last one
            return {"move": None}
        if tab is None or tab.root != root:
            tab = _TABS[body.tab] = Tab(root)
        if tab.move and tab.move["id"] == body.done:
            tab.move, tab.result = None, body.result
        if body.closed and tab.move:
            tab.move, tab.result = None, "closed"
        tab.n, tab.seen, tab.hidden, tab.closed = body.n, now, body.hidden, body.closed
        tab.used, tab.screen = now - max(body.idle, 0), body.screen.model_dump()
        for key, old in list(_TABS.items()):
            if now - old.seen > HIDDEN:
                del _TABS[key]
        while len(_TABS) > MOST:
            del _TABS[min(_TABS, key=lambda key: _TABS[key].seen)]
        _CHANGED.notify_all()
        return {"move": tab.move}


def _pick(root: str) -> Tab | None:
    """The open page of a show that a call is about: one on screen before a hidden one, then the one
    that the director used last. The caller holds ``_CHANGED``."""
    now = time.monotonic()
    mine = [
        tab
        for tab in _TABS.values()
        if tab.root == root
        and not tab.closed
        and now - tab.seen <= (HIDDEN if tab.hidden else FRESH)
    ]
    return max(mine, key=lambda tab: (not tab.hidden, tab.used), default=None)


def view(p: Any, args: dict[str, Any]) -> dict[str, Any]:
    """Run ``vinci.olf_view``: with no target it reads the screen, else it moves the view.

    Raises:
        OlfError: The show has no such place, or the call asks for more than a view.
    """
    from vinci_olf import OlfError
    from vinci_olf.marks import place

    given = {key: value for key, value in args.items() if value not in (None, "")}
    if more := sorted(str(key)[:40] for key in given if key not in SCHEMAS["vinci.olf_view"]):
        raise OlfError(
            f"vinci.olf_view only shows a place: it has no {', '.join(more[:5])}. The director "
            "approves, renders, settles and changes the film"
        )
    target = {k: given[k] for k in ("shot", "take", "episode", "time", "thread") if k in given}
    play = given.get("play") is True
    if play and target and "thread" not in target:
        target.setdefault("time", 0)  # a film plays from somewhere: the page of a shot, or the cut
    root = str(Path(p.root).resolve())
    if not target:
        if "play" in given:
            raise OlfError("play goes with a shot, a take or an episode")
        return _read(p, root)
    where = place(p, **target)
    if play:
        if "time" not in where:
            raise OlfError("play goes with a shot, a take or an episode")
        where["play"] = True
    who = " ".join(str(given.get("agent") or "").split())[:40] or "An agent"
    move = {"id": secrets.token_hex(6), "by": who, "place": where}
    with _CHANGED:
        tab = _open(root)
        if tab:
            tab.move, tab.result = move, ""
            _CHANGED.notify_all()  # a call whose move this one replaces
            _CHANGED.wait_for(lambda: tab.move is not move, 0 if tab.hidden else ANSWER)
            if tab.move is None:
                state = tab.result
            else:  # another move can have taken its place before the page came for it
                state = "waiting" if tab.move is move else "replaced"
        else:
            state = "closed"
        work = tab.screen.get("work") if tab else ""
    log.info("view: %s asks for %s: %s", who, where, state)
    out = {"state": state, "place": where, "url": _url(p, where), "next": NEXT[state]}
    return out | ({"work": work} if state == "offered" and work else {})


NEXT = {
    "moved": "The director sees it now. Say in words what you show.",
    "offered": (
        "The director works in the view, so it did not move: a line there offers your place with "
        "Go. Do not ask again. Say in words what to look at."
    ),
    "waiting": (
        "The view is behind another window, or did not answer yet. It goes there when the director "
        "comes back to it. Do not ask again. Say in words what to look at."
    ),
    "replaced": "A newer move took the place of this one.",
    "failed": "The open page does not have this place yet. Give the director the url.",
    "closed": (
        "No director view of this show is open, so nothing moved. Give the director the url (it "
        "opens in the Studio on this computer), and say in words what to look at."
    ),
}


def _open(root: str) -> Tab | None:
    """``_pick``, and after a restart of the daemon the first report has time to come."""
    if _pick(root) is None:
        _CHANGED.wait_for(lambda: _pick(root) is not None, 1.5)
    return _pick(root)


def _read(p: Any, root: str) -> dict[str, Any]:
    """What the director looks at, and how old that is."""
    with _CHANGED:
        tab = _open(root)
        if tab is None:
            return {"open": False, "url": _url(p, {}), "next": NEXT["closed"]}
        shown = {key: value for key, value in tab.screen.items() if value not in (None, "")}
        age = round(time.monotonic() - tab.seen, 1)
    pages = {"": "episode", "cut": "cut", "thread": "thread", "world": "world"}
    page = pages.get(shown.pop("at", ""), "shot")
    if page == "shot":
        shown["shot"] = tab.screen["at"]
    return {"open": True, "on_screen": not tab.hidden, "age": age, "page": page, **shown}


def _url(p: Any, where: dict[str, Any]) -> str:
    """The address of a place in the Studio on this computer (``showKey`` and ``routePart`` in
    lib/shows.ts; it has no time).

    Bug fixed (first occurrence, found in the first real test, 0 reports, COREPRODUC-1042): it had
    always the port of ``vinci studio``, and the Mac and Windows apps have another one."""
    key = 0x811C9DC5
    units = str(p.root).encode("utf-16-le")
    for i in range(0, len(units), 2):
        key = ((key ^ int.from_bytes(units[i : i + 2], "little")) * 0x01000193) & 0xFFFFFFFF
    at = where.get("at", "")
    spot = (at,) if "/" in at else (where.get("episode"), at)
    part = "/".join(filter(None, (*spot, where.get("thread"))))
    host = _STUDIO or f"127.0.0.1:{os.environ.get('VINCI_STUDIO_PORT', '4311')}"
    return f"http://{host}/#shows/{key:08x}/direct" + (f"/{part}" if part else "")

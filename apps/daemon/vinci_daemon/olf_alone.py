"""**Go on without me** (COREPRODUC-1090): the director says what may be spent and goes away, and
the agents of the show bring their work to its end.

It is a part of the budget of a show (``alone``, ``olf_steps.budget``), so it is for all of its
threads. Only the director's press sets it (``PUT /olf/budget``, ``POST /olf/start``): no tool does.
Until the director ends it:

- What costs nothing or fits in the budget starts, as with each budget. Of a step that costs more,
  the agent makes the part that fits. One of which nothing fits waits for the director.
- ``vinci.olf_approve`` approves at once (``approve``), but only takes that an agent looked at. The
  take keeps who approved it (``approved_by``).
- Proposed threads start at once (``open_all``). When none of them works any more, the talk that
  proposed them gets their last words (``ended``).
- A proposal for the film, a color, a look or the world takes effect at once (``settle``).
- No question goes to the director (``refusal``).
- The computer stays awake (``stay_awake``).

Each offer stays in its thread with its words and what came of it, as when the director answers. So
the director can look at each decision later, and change it.
"""

from __future__ import annotations

import ctypes
import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi import HTTPException, Request
from vinci_provider_sdk.agent_cli import AGENT_CLIS

from vinci_daemon import olf_agents as agents
from vinci_daemon import olf_steps, olf_team

log = logging.getLogger("vinci.olf.alone")

AWAY = (
    "Vinci: the director pressed Go on without me. They are away, and want to find the work done. "
    "Until you read that they are back, these rules take the place of the ones above about offers, "
    "prices, proposals and approvals.\n"
    "- You decide in their place. What fits in the budget starts at once. vinci.olf_approve "
    "approves at once, vinci.olf_propose starts the threads at once, and what you propose with "
    "vinci.olf_cut, _grade, _recast or _world takes effect at once. vinci.olf_ask does not work: "
    "choose what fits the show best, and say it in your report.\n"
    "- Do the next step in the same turn. End your turn only when something is at work, or when "
    "all is done.\n"
    "- Look at each take before you approve it (vinci.olf_frame; a video at its start, its middle "
    "and its end), and compare it with the pictures of who and what is in it. Approve it when you "
    "would show it to the director: the right people, things and place, no fault in a face, a hand "
    "or a word, and it fits the shots beside it.\n"
    "- Make a take with a fault again (vinci.olf_make, changes). After two more tries, approve the "
    "best one, and say its fault in your report.\n"
    "- What the director approved stays, unless their note asks for another one.\n"
    "- The budget is for all threads of the project. Keep enough for each shot and for its sound "
    "before you make something a second time. A camera move over the approved picture costs "
    "nothing.\n"
    "- When all is made, look at the whole film (vinci.olf_cut): each shot is in it, nothing is "
    "too long, and what is said is heard. Correct what you can.\n"
    "- Your last message is the report, for a person who saw nothing of the work: what is ready, "
    "what you chose for them, what is not good enough yet, what it cost, and what they have to "
    "decide."
)
AGAIN = (
    "Vinci: the director is still away. Go on in the same way until all is done, then write your "
    "report."
)
BACK = (
    "Vinci: the director is back. The rules at the top are true again: you offer each step, and "
    "they decide."
)
ON = "Go on now, in this turn."
LAST = (
    "Nothing is left to make here. Look once more at what you made, as it is in the film "
    "(vinci.olf_cut), and correct what you can. Then write your report."
)
STUCK = (
    "Go on with what costs nothing, for example a camera move over the approved pictures. When "
    "nothing is left that you can do, write your report as your last message."
)

# True after a call that took effect at once: the agent goes on, so its last words are posted.
GOES_ON: ContextVar[bool] = ContextVar("vinci_olf_goes_on", default=False)
SEEN: set[tuple[str, str]] = set()  # (show, take): an agent looked at it since the daemon started
# (show, message) of proposed threads that started at once: the talk that waits, and their IDs.
PARTIES: dict[tuple[str, str], tuple[agents.Turn, list[str]]] = {}
WAKING: set[tuple[str, str]] = set()  # (show, thread): a step ended, and its agent starts now
_AWAKE = threading.Lock()  # held while the computer stays awake
PAUSE = 15.0  # seconds between two looks if something still works
MOMENT = 30.0  # seconds for a quick step; below the usual time limit of an MCP client


def on(turn: agents.Turn) -> bool:
    """True while the director is away from the show of a turn."""
    return bool((olf_steps.budget(turn.home, turn.root) or {}).get("alone"))


def words(turn: agents.Turn) -> str:
    """What the next prompt of a session has to say about the director, or "". ``turn.alone`` is
    what the session knows, and is right after this."""
    was, turn.alone = turn.alone, on(turn)
    if turn.alone:
        return AGAIN if was else AWAY
    return BACK if was else ""


def left(turn: agents.Turn) -> float:
    """What the budget of a show still has."""
    now = olf_steps.budget(turn.home, turn.root) or {}
    return max(0.0, float(now.get("limit", 0.0)) - float(now.get("used", 0.0)))


# --- the press ---


def go(request: Request, root: str, thread: str, agent: str, sends: bool = False) -> None:
    """Say the director's press in the talk where it was, and in each talk of the show that waits
    for the director or works now. So all of them go on.

    Args:
        request: The press.
        root: The show.
        thread: The talk of the press, or "".
        agent: Who answers there when no agent worked in it yet.
        sends: The director's own message comes there next: it says enough.

    Raises:
        HTTPException: No agent can start in that talk. The others go on.
    """
    from vinci_olf.steps import dollars
    from vinci_olf.threads import post, threads

    stay_awake()  # what starts here can be a long render, with no agent at work before its end
    engine = request.app.state.engine
    home = Path(engine.config.home)
    show: Any = SimpleNamespace(root=Path(root))  # post needs only the folder
    limit = (olf_steps.budget(home, root) or {}).get("limit") or 0.0
    money = f"Spend up to {dollars(limit)} on this project." if limit else "Spend nothing."
    refused, went = None, set[str]()
    rows = threads(root, engine=engine)
    for row in rows:
        key, here = (root, row["id"]), row["id"] == thread
        turn = agents._TURNS.get(key)
        live = turn is not None and turn.live
        skip = sends if here else row["settled_at"] or not (live or _waits(row))
        if skip:
            continue
        who = turn.agent if turn and live else agents.last_agent(home, *key)
        who = who or (agent if here else "")
        if not who:
            continue
        post(show, by=olf_steps.DIRECTOR, thread=row["id"], text=f"Go on without me. {money}")
        try:
            if live or not _yes(agents.seat(request, *key), row):
                agents.begin(request, *key, who)
            went.add(row["id"])
        except HTTPException as exc:
            log.warning("without the director: %s does not go on: %s", row["id"], exc.detail)
            refused = exc if here else refused
    for row in rows:  # a talk whose threads go on now hears their end, as after open_all
        for message in row["messages"]:
            plan = message.get("proposal") or {}
            begun = list(plan["made"].values()) if plan.get("kind") == "start" else []
            if went.intersection(begun):
                seat = agents.seat(request, root, row["id"])
                PARTIES[(root, message["id"])] = (seat, begun)
    ended(root)
    if refused:
        raise refused


def _yes(seat: agents.Turn, row: dict[str, Any]) -> bool:
    """Start the work, or the threads, that the agent of a talk offers now, when the budget pays for
    it. Not an approval: the agent first looks at these takes.

    Returns:
        False when nothing started, so the agent has to go on.
    """
    from vinci_olf import OlfError

    for message in row["messages"]:
        step = message.get("proposal") or {}
        waits = step.get("current") and step["state"] == "open"
        if not waits or step.get("kind") not in ("make", "start"):
            continue
        try:
            if step["kind"] == "start":
                open_all(seat, message["id"])
            else:
                olf_steps.answer(seat, message["id"], max_total=left(seat))
            return True
        except (HTTPException, OlfError) as exc:  # too little money, or no model
            log.info("without the director: %s does not start: %s", message["id"], exc)
    return False


def _waits(row: dict[str, Any]) -> bool:
    """True when a thread waits for the director: a question, a step or a proposal is open."""
    rows = row["messages"]
    last = max((n for n, m in enumerate(rows) if m["by"]["role"] == "director"), default=0)
    asks = any(m.get("questions") and not m.get("replaced_by") for m in rows[last:])
    plans = [m["proposal"] for m in rows if m.get("proposal")]
    open_ = ("open", "drawn", "ready")
    return asks or any(plan["current"] and plan["state"] in open_ for plan in plans)


# --- the tools ---


def refusal(turn: agents.Turn, name: Any, arguments: dict[str, Any]) -> str:
    """Why a tool does not run while the director is away, with what to do in its place, or ""."""
    proposes = name == "vinci.olf_retake" and arguments.get("propose") is True
    if not (proposes or name == "vinci.olf_ask") or not on(turn):
        return ""
    if proposes:
        why = "The director is away. Make the new take with vinci.olf_make (kind, changes of the "
        return f"{why}shot): it starts at once, and you get the result."
    why = "The director is away, so nobody answers. Choose what fits the show best, say it in your "
    return f"{why}report, and go on."


def look(turn: agents.Turn, reply: dict[str, Any]) -> None:
    """Keep which take an agent looked at (``vinci.olf_frame``)."""
    take = json.loads(reply["result"]["content"][0]["text"]).get("take")
    if take:
        SEEN.add((turn.root, take))


def check(me: agents.Turn, show: Any, takes: Any) -> None:
    """Refuse the approval of pictures and videos that nobody looked at.

    Raises:
        OlfError: With their IDs.
    """
    from vinci_olf import OlfError

    rows = [str(take) for take in takes] if isinstance(takes, list) else []
    kinds = {take: show.docs[take].data.get("kind") for take in rows if take in show.docs}
    new = [take for take in kinds if (me.root, take) not in SEEN and kinds[take] != "audio"]
    if new:
        raise OlfError(
            f"nobody looked at {', '.join(new)}: look at each one first (vinci.olf_frame, take), "
            "and approve only the good ones"
        )


def approve(me: agents.Turn, message: dict[str, Any]) -> dict[str, Any]:
    """Approve the takes of a step in the director's place, and say in the thread who did it."""
    from vinci_olf import load, steps

    from vinci_daemon.olf_routes import _project_lock

    root, name = Path(me.root), AGENT_CLIS[me.agent].label
    with _project_lock(me.root):  # the pages of the Studio write the same files
        done, notes = steps.approve(root, message["proposal"]["takes"], by=name)
    text = f"{name} approved {steps.takes_words(load(root), done) if done else 'nothing'}."
    event, words = "done" if done else "failed", " ".join([text, *notes])
    me.told.add(olf_steps._end(me, message["id"], words, event, wake=False))
    GOES_ON.set(True)
    row = olf_team._row(me.root, me.thread)
    step = next(m["proposal"] for m in row["messages"] if m["id"] == message["id"])
    now = agents._after(me, row, step, event)
    now += "" if "\nNext in " in now else f"\n{LAST}"
    return {"message": message["id"], "notes": notes, "next": f"{now}\n{ON}"}


def finish(me: agents.Turn, message: str, job: threading.Thread | None = None) -> str:
    """Wait a moment for the work of an offer that just started: after a quick one the agent goes on
    in the same turn, with what came of it.

    Args:
        me: The agent's turn.
        message: The offer.
        job: The thread that works. None: the work of a step (``olf_steps.start``).

    Returns:
        How it ended and what comes next, or "" when it still works.
    """
    from vinci_olf.proposal import WORKING

    end = time.monotonic() + MOMENT
    while job.is_alive() if job else (me.root, message) in WORKING:
        if me.stop or time.monotonic() > end:
            return ""
        time.sleep(0.1)
    row = olf_team._row(me.root, me.thread)
    offer = next(m["proposal"] for m in row["messages"] if m["id"] == message)
    said = next((m for m in row["messages"] if m.get("answers") == message), None)
    if said is None:  # the thread is settled or full: the log says it
        return ""
    me.told.add(said["id"])
    GOES_ON.set(said["event"] != "stopped")
    goes = ON if GOES_ON.get() else olf_steps.ENDS  # the director is here, and pressed Stop
    return f"{said['text']}\n{agents._after(me, row, offer, said['event'])}\n{goes}"


def tell(turn: agents.Turn, reply: dict[str, Any]) -> None:
    """Add to the answer of a tool how a step ended that was at work beside the agent.

    Bug fixed before release (found in a recording with a real agent): the videos took longer than a
    moment and ended while it made the voices. It heard that only after its report, so it wrote the
    report a second time.
    """
    from vinci_olf.threads import threads

    with agents._CHANGED:
        news, turn.news = [one for one in turn.news if one not in turn.told], []
    rows = {row["id"]: row for row in threads(turn.root, engine=turn.engine)}
    row = rows.get(turn.thread) or {"messages": []}
    ends = [message for message in row["messages"] if message["id"] in news]
    for said in ends:
        offer = next(m["proposal"] for m in row["messages"] if m["id"] == said["answers"])
        words = f"While you worked: {said['text']}\n"
        words += agents._after(turn, row, offer, said["event"], rows)
        reply["result"]["content"].append({"type": "text", "text": words})
        turn.told.add(said["id"])
    if ends and not olf_steps.at_work(turn.root, turn.thread):
        turn.answered = False  # it waits for nothing now: its last words are its report


def open_all(me: agents.Turn, message: str) -> dict[str, Any]:
    """Start all the threads that the agent just proposed."""
    seat = olf_steps.seat_of(me)
    begun = olf_steps._open(seat, message, None)
    PARTIES[(me.root, message)] = (seat, list(filter(None, begun)))
    now = "The threads are at work. End your turn now, with no last words. When none of them works "
    return {"message": message, "threads": begun, "next": f"{now}any more, you get their reports."}


def ended(root: str) -> None:
    """Give the talk that proposed threads their last words, when none of them works any more."""
    from vinci_olf import OlfError

    for (show, message), (seat, begun) in list(PARTIES.items()):
        if show != root or not all(_quiet(root, thread) for thread in begun):
            continue
        if PARTIES.pop((show, message), None) is None or not on(seat):
            continue  # another end was first, or the director is back
        count = len(begun)
        text = f"All {count} threads have ended." if count > 1 else "The thread has ended."
        try:
            olf_steps._end(seat, message, text, started=begun)
        except OlfError as exc:
            log.warning("without the director: %s does not hear the end: %s", seat.thread, exc)


def _quiet(root: str, thread: str) -> bool:
    """True when nothing works in a thread. A step that ends wakes the agent, in this order: the
    step, ``WAKING``, the turn. So the turn is looked at again after the others."""

    def idle() -> bool:
        turn = agents._TURNS.get((root, thread))
        return turn is None or not turn.busy

    here = (root, thread)
    return idle() and not olf_steps.at_work(root, thread) and here not in WAKING and idle()


def settle(me: agents.Turn, name: str, out: dict[str, Any]) -> dict[str, Any]:
    """Give the show what an agent just proposed, as the director's press on its card does. What has
    to be rendered first is made on a thread of its own, when the budget pays for it.

    Args:
        me: The agent's turn.
        name: The tool.
        out: Its answer, with the proposal.

    Returns:
        The answer, with ``next``.

    Raises:
        OlfError: It does not fit the show any more. Its card stays, and says why.
    """
    from vinci_olf import film, load, recast
    from vinci_olf.cut import change_cut
    from vinci_olf.entries import use_picture
    from vinci_olf.steps import dollars

    from vinci_daemon.olf_routes import _project_lock

    root, offer, lock = Path(me.root), out["proposal"], _project_lock(me.root)
    ask: dict[str, Any] = {"thread": out["thread"], "message": out["id"], "engine": me.engine}
    GOES_ON.set(True)
    if name == "vinci.olf_grade":
        seen = {"seen": offer["revision"], "fields": {"grade": offer["grade"]}}
        with lock:
            change_cut(load(root), offer["episode"], clip=offer["clip"]["index"], **seen)
        return out | {"next": f"The clip has this color now. {ON}"}
    if name == "vinci.olf_world":
        if offer["kind"] == "picture":
            use_picture(load(root), **ask)
        return out | {"next": f"It is in the world of the show now. {ON}"}
    confirm: Any = recast.confirm
    if name == "vinci.olf_cut":
        confirm = film.confirm
        ask["lock"] = lock
        if all("take" in sound for sound in offer["audio"]):  # nothing has to be rendered
            confirm(load(root), **ask)
            return out | {"next": f"The film is changed now. {ON}"}
    costs = confirm(load(root), **ask, dry_run=True)
    total = costs.get("total") or 0.0
    if costs.get("unpriced") or (total and not olf_steps.spend(me.home, me.root, total)):
        why = f"It costs {dollars(total)}, and the budget has {dollars(left(me))} left: it waits "
        return out | {"next": f"{why}for the director. {STUCK}"}
    ask |= {"attempt": costs["attempt"]} if "attempt" in costs else {}
    args = (olf_steps.seat_of(me), confirm, ask, total)
    job = threading.Thread(target=_job, args=args, name="vinci-olf-alone", daemon=True)
    job.start()
    GOES_ON.set(False)
    return out | {"next": finish(me, out["id"], job) or f"It is at work now. {olf_steps.WAITS}"}


def _job(seat: agents.Turn, confirm: Any, ask: dict[str, Any], total: float) -> None:
    """Make what a proposal needs, say in its thread how it ended, and wake the agent there. The
    budget gets back what was not made."""
    from vinci_olf import load, recast, steps

    root, why, now = Path(seat.root), "", dict[str, Any]()
    try:
        now = confirm(load(root), **ask, max_total=total)["proposal"]
        if now["kind"] == "entry" and not now["shots"] and now["state"] == "drawn":
            again = {key: ask[key] for key in ("thread", "message", "engine")}
            now = recast.use(load(root), **again, revisions={})["proposal"]
        why = now["why"]
    except Exception as exc:  # noqa: BLE001 - the thread says why
        why = steps._plain(str(exc) or type(exc).__name__, root)
    back = total if not now else 0.0
    if now and total:
        try:  # the price of what is still to be made
            back = confirm(load(root), **ask, dry_run=True).get("total") or 0.0
        except Exception as exc:  # noqa: BLE001 - the show changed since: all of it counts as spent
            log.info("without the director: no price for the rest of %s: %s", ask["message"], exc)
    if back:
        olf_steps.spend(seat.home, seat.root, -min(back, total))
    rows = now.get("renders") or []
    new = [row["new_take"] for row in rows if row["new_take"]]
    good = bool(new) or now.get("state") in ("in_film", "used")
    what = "The new look" if confirm is recast.confirm else "The new sound"
    text = f"{what} {'is in the show' if good else 'was not made'}."
    if new:
        have = "has" if len(new) == 1 else "have"
        text = f"{len(new)} of {steps.counted(len(rows), 'shot')} {have} the new look."
    whys = dict.fromkeys(filter(None, [why, *(row["why"] for row in rows)]))
    text = " ".join([text, *(f"{one[0].upper()}{one[1:]}" for one in whys)])
    log.info("without the director: %s in %s: %s", ask["message"], seat.thread, text)
    try:
        olf_steps._end(seat, ask["message"], text, "done" if good else "failed")
    except Exception as exc:  # noqa: BLE001 - a settled or deleted thread, or a full disk
        log.warning("without the director: %s cannot be told: %s", seat.thread, exc)


# --- the computer stays awake ---


def stay_awake() -> None:
    """Keep the computer awake until nothing works any more. A closed lid still puts it to sleep, as
    with **Keep awake while agents work** of T3 Code."""
    if _AWAKE.acquire(blocking=False):  # else it is awake already
        threading.Thread(target=_watch, name="vinci-awake", daemon=True).start()


def _watch() -> None:
    from vinci_olf.proposal import WORKING

    try:
        with _held():
            idle = 0
            while idle < 2:  # two looks: between a step and its agent nothing works for a moment
                time.sleep(PAUSE)
                works = bool(WORKING) or any(one.busy for one in list(agents._TURNS.values()))
                idle = 0 if works else idle + 1
    finally:
        _AWAKE.release()


@contextmanager
def _held() -> Iterator[None]:
    """The computer does not go to sleep by itself in here. Without a way to say it, it can."""
    log.info("without the director: the computer stays awake")
    if sys.platform == "win32":
        state = ctypes.windll.kernel32.SetThreadExecutionState  # of this thread, until it ends
        state(0x80000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        try:
            yield
        finally:
            state(0x80000000)
        return
    # Both end with the daemon, also when it is killed.
    mine = str(os.getpid())
    command = ["systemd-inhibit", "--what=idle", "--who=Vinci", "--why=Agents work"]
    command += ["tail", f"--pid={mine}", "-f", "/dev/null"]
    if sys.platform == "darwin":
        command = ["caffeinate", "-i", "-w", mine]
    process = None
    if shutil.which(command[0]):
        quiet = subprocess.DEVNULL
        process = subprocess.Popen(command, stdin=quiet, stdout=quiet, stderr=quiet)
    try:
        yield
    finally:
        if process:
            process.terminate()
            process.wait()
        log.info("without the director: the computer can sleep again")

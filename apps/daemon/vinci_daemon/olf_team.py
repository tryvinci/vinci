"""Agents in review threads start, message, watch and stop other threads (COREPRODUC-898).

The pattern is T3 Code's (docs/OLF_ENGINE.md, "Agents that work with other threads"): a task is a
message in a new thread, the child's end is a message in the parent's thread, and that message wakes
the parent's agent, so nobody polls. ``olf_agents`` runs one turn; this module knows how turns
belong together.

- What a show can take to other people is in its thread files: who started a thread, which thread
  a message came from, and how the work ended. What can stop or wake something is only in memory
  (``Turn.parent``): a show from somebody else gives no rights.
- After a restart nothing starts by itself. ``recover`` marks the turns that the last daemon ran as
  failed, and tells the threads that waited for them.
- There is no limit on the number of agents, threads, turns or levels: T3 Code has none too. The
  person sees each agent and can stop one or all, and ``olf_agents.CHILD`` tells a started agent to
  start no others.
- No file is written under ``olf_agents._CHANGED`` except ``turns.json``.
"""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable, Iterator
from contextvars import ContextVar
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi import HTTPException
from vinci_mcp import olf_tools
from vinci_provider_sdk.agent_cli import AGENT_CLIS

from vinci_daemon import olf_agents as agents
from vinci_daemon import olf_alone, olf_view

log = logging.getLogger("vinci.olf.team")

WAIT, MAX_WAIT = 30.0, 45.0  # seconds: T3 Code's, below the usual time limit of an MCP client
LOST = "Vinci closed while it worked. Write a note to go on."
ENDED = {
    "done": "Finished.",
    "failed": "Did not finish.",
    "stopped": "Stopped by the director.",
}

# The turn whose agent calls a tool. Only /mcp/thread sets it: an agent on the normal /mcp address
# has no thread and no director's note, so it cannot start agents on the person's plan.
CALLER: ContextVar[agents.Turn | None] = ContextVar("vinci_olf_caller", default=None)


# --- the tree: every function here needs agents._CHANGED ---


def _up(turn: agents.Turn) -> Iterator[agents.Turn]:
    """The turns that led to this one, the nearest first."""
    while (above := turn.parent) is not None:
        yield above
        turn = above


def active(root: str, thread: str) -> list[agents.Turn]:
    """The turns that ``thread`` started, directly or not, and that are not over or stopped."""
    return [
        turn
        for turn in list(agents._TURNS.values())
        if turn.root == root
        and turn.busy
        and not turn.stop
        and any(above.thread == thread for above in _up(turn))
    ]


def _leads_to(root: str, thread: str, goal: str) -> bool:
    """True when ``thread`` cannot end before ``goal`` does: it waits for it, or it started it."""
    seen, todo = {thread}, [thread]
    while todo:
        name = todo.pop()
        turn = agents._TURNS.get((root, name))
        if turn is None or not turn.busy:
            continue
        after = {t.thread for t in active(root, name)} | set(turn.waits)
        if goal in after:
            return True
        todo += after - seen
        seen |= after
    return False


def _again(old: agents.Turn) -> agents.Turn:
    """A new turn in the thread of ``old``, for the same agent and the same parent."""
    return agents.Turn(
        old.root,
        old.thread,
        old.agent,
        home=old.home,
        url=old.url,
        engine=old.engine,
        parent=old.parent,
        directed=old.directed,
        told=old.told,
        asked=old.asked,
    )


# --- the end of a turn ---


def close(turn: agents.Turn | None, state: str, error: str = "") -> None:
    """End a turn: tell the thread that started it, and wake the agent there.

    When a parent waits and nothing can wake it (its thread is settled or deleted, no CLI),
    it ends here too, and so on up. So no thread waits for something that cannot come.
    """
    root = turn.root if turn else ""
    while turn is not None:
        told = _tell(turn, state)
        if state == "stopped" and turn.quiet:
            error = "Stopped by the agent that started it."
        with agents._CHANGED:
            turn.state, turn.error, turn.step, turn.client = state, error, "", None
            turn.ended = time.monotonic()
            if state == "done" and agents._TURNS.get(turn.key) is turn:
                del agents._TURNS[turn.key]  # its answer is in the thread
            home = turn.home
            turn, state, error = _wake(turn, told)
            keep(home)
            agents._CHANGED.notify_all()
    olf_alone.ended(root)


def _tell(turn: agents.Turn, state: str) -> bool:
    """Put the end of a turn as a message in the thread that started it. The error stays out of the
    file (it can have a local path): the prompt adds it."""
    from vinci_olf import OlfError
    from vinci_olf.threads import post

    parent = turn.parent
    if parent is None or turn.quiet:
        return False
    if (agents._TURNS.get(parent.key) or parent).stop:
        return False
    by = {"role": "agent", "name": AGENT_CLIS[turn.agent].label, "thread": turn.thread}
    try:
        show: Any = SimpleNamespace(root=Path(turn.root))  # post needs only the folder
        post(show, by=by, thread=parent.thread, text=ENDED[state], event=state)
    except Exception as exc:  # noqa: BLE001 — a parent must not wait for ever for this message
        known = isinstance(exc, OlfError)  # settled, deleted or full
        log.warning(
            "agent turn: %s cannot tell %s: %s",
            turn.thread,
            parent.thread,
            exc,
            exc_info=not known,
        )
        return False
    return True


def _wake(turn: agents.Turn, told: bool) -> tuple[agents.Turn | None, str, str]:
    """Give the result of ``turn`` to its parent's agent.

    Returns:
        The parent with its last state and error, when it waited and now has to end too.
    """
    nobody = (None, "", "")
    now = agents._TURNS.get(turn.parent.key) if turn.parent else None
    if now is None or now.stop:
        return nobody
    if now.live:
        if told:
            now.again = True
        return nobody
    if now.state != "waiting":
        return nobody
    state, error = "done", ""
    if told:
        try:
            agents.launch(_again(now))
            log.info("agent turn: %s wakes %s", turn.thread, now.thread)
            return nobody
        except HTTPException as exc:
            state, error = "failed", str(exc.detail)
    if active(now.root, now.thread):
        return nobody  # another thread is still at work for it
    log.info("agent turn: nothing can wake %s: %s", now.thread, error or "settled or deleted")
    now.state = "ending"  # from here only this call ends it: a second result finds no waiting turn
    return now, state, error


def wake(seat: agents.Turn) -> None:
    """Let the agent of a thread read what the daemon wrote there: how a step ended (``olf_steps``).

    Args:
        seat: The turn to start when nobody works there. It gets the agent that worked there last.
    """
    with agents._CHANGED:
        agents._CHANGED.wait_for(lambda: not agents.ending(seat.key), 10)
        now = agents._TURNS.get(seat.key)
        if now and now.live:
            now.again = True
            agents._CHANGED.notify_all()
            return
        turn = _again(now) if now and now.state == "waiting" else seat
        turn.agent = now.agent if now else agents.last_agent(seat.home, *seat.key) or seat.agent
        if not turn.agent:
            log.info("agent turn: no agent worked in %s, so none wakes", seat.thread)
            return
        try:
            agents.launch(turn)
        except HTTPException as exc:  # uninstalled since: the person sees why
            log.warning("agent turn: cannot wake %s: %s", seat.thread, exc.detail)
            turn.state, turn.error = "failed", str(exc.detail)
            agents._TURNS[turn.key] = turn


def halt(find: Callable[[], list[agents.Turn]], *, quiet: bool) -> list[agents.Turn]:
    """Stop turns.

    Args:
        find: Gives the turns. It runs under the lock that marks them, so no turn can start a thread
            between the two (``_begin`` looks at the mark under the same lock).
        quiet: An agent stopped them, so no thread hears about it.

    Returns:
        The turns.
    """
    with agents._CHANGED:
        turns = find()
        for turn in turns:
            turn.stop, turn.quiet = True, quiet
        idle = [turn for turn in turns if turn.state == "waiting"]
        for turn in idle:
            turn.state = "ending"
        agents._CHANGED.notify_all()
    for turn in turns:
        if turn.live:
            agents._stop(turn)
    for turn in idle:
        close(turn, "stopped")
    return turns


# --- a restart ---


def keep(home: Path) -> None:
    """Write the turns that are not over to the daemon's home, for ``recover``."""
    rows = [
        {
            "root": turn.root,
            "thread": turn.thread,
            "agent": turn.agent,
            "parent": turn.parent.thread if turn.parent else "",
        }
        for turn in agents._TURNS.values()
        if turn.busy and turn.home == home
    ]
    try:
        agents._write(home, "turns.json", {"turns": rows})
    except OSError as exc:  # only a restart needs the file
        log.warning("agent turns: cannot write turns.json: %s", exc)


def recover(home: Path) -> None:
    """Mark the turns that worked when the last daemon ended as failed, and tell their parents.

    No agent starts: the person's plan is used again only after a new note.
    """
    rows = agents._read(home, "turns.json").get("turns")
    lost = []
    for row in rows if isinstance(rows, list) else ():
        fields = (
            [row.get(k) for k in ("root", "thread", "agent", "parent")]
            if isinstance(row, dict)
            else [None]
        )
        if not all(isinstance(value, str) for value in fields) or fields[2] not in agents.AGENTS:
            log.warning("agent turns: skipped a damaged row of turns.json")
            continue
        key, agent, above = (fields[0], fields[1]), fields[2], fields[3]
        parent = agents.Turn(key[0], above, agent, home=home, state="failed") if above else None
        turn = agents.Turn(*key, agent, home=home, state="failed", error=LOST, parent=parent)
        lost.append(turn)
        agents._TURNS[key] = turn
    for turn in lost:
        _tell(turn, "failed")
    if rows:
        log.warning("agent turns: %d did not end before the last daemon closed", len(lost))
        agents._write(home, "turns.json", {})


# --- the tools ---


def turns(root: Path) -> dict[str, dict[str, Any]]:
    """The turns of a show, for ``vinci.olf_threads``."""
    return agents.turns(str(root))


def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Run one of ``olf_tools.TEAM``.

    Raises:
        OlfError: What the agent has to change.
    """
    from vinci_olf import OlfError

    me = CALLER.get()
    if me is None:
        raise OlfError(f"{name} works only for an agent that answers in a review thread")
    if name == "vinci.olf_agents":
        return {"agents": agents.agent_rows(me.home)}
    try:
        if name == "vinci.olf_start":
            return _start(me, args)
        thread = str(args.get("thread") or "")
        if thread == me.thread:
            raise OlfError("that is your own thread: your final message goes there by itself")
        run = {"vinci.olf_send": _send, "vinci.olf_wait": _wait, "vinci.olf_stop": _stop}[name]
        return run(me, thread, args)
    except HTTPException as exc:  # the agent is not installed, or needs its adapter
        raise OlfError(f"{exc.detail}. vinci.olf_agents lists the ready ones") from exc


def plan(args: dict[str, Any]) -> dict[str, Any]:
    """Run ``vinci.olf_plan``: the agent of a thread that can plan writes the plan of its show.

    Raises:
        OlfError: No such agent asks, or what it has to change.
    """
    from vinci_olf import OlfError, load
    from vinci_olf.plan import DELETE, change

    from vinci_daemon.olf_routes import _project_lock

    me = CALLER.get()
    if me is None:
        raise OlfError(
            "vinci.olf_plan works only for an agent that answers in a thread of the show"
        )
    parts = ("template", "title", "look", "frame", "entries", "episode", "shots")
    given = {key: args.get(key) for key in parts}
    entries = given["entries"] if isinstance(given["entries"], list) else []
    if any(isinstance(row, dict) and row.get("remove") for row in [*entries, given["episode"]]):
        raise OlfError(f"this tool takes nothing out: use {DELETE}")
    with _project_lock(me.root):  # the pages of the Studio write the same files
        return change(load(me.root), thread=me.thread, agent=me.agent, **given)


def _start(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Make a thread with a task and start the agent that does it."""
    from vinci_olf import OlfError, load
    from vinci_olf.threads import post

    to = str(args.get("to") or "")
    if not str(args.get("text") or "").strip():
        raise OlfError("text is empty: write the task")
    agents._command(me.home, to, agents._agent(to))  # is it ready?
    show, by = load(me.root), _by(me)
    parts, cites = _words(show, args)
    above = _row(me.root, me.thread)
    if above["settled_at"]:
        raise OlfError("the director settled your thread: end your turn")
    started_by = {"thread": by["thread"], "agent": by["name"]}
    episode = above.get("episode") or ""
    made = post(show, by=by, parts=parts, cites=cites, episode=episode, started_by=started_by)
    turn = _child(me, made["thread"], to)
    _begin(me, turn)
    log.info("agent turn: %s started %s for %s", me.thread, turn.thread, to)
    after = "Its result comes to you as a new message when it ends. Do not poll: go on with other "
    after += "work, and end your turn when none is left."
    return {"thread": turn.thread, "agent": to, "state": turn.state, "next": after}


def _send(me: agents.Turn, thread: str, args: dict[str, Any]) -> dict[str, Any]:
    """Put a message in another thread, and start or queue the turn that reads it."""
    from vinci_olf import OlfError, load
    from vinci_olf.threads import post

    if _row(me.root, thread)["settled_at"]:
        raise OlfError(f"the director settled {thread}: do not write there")
    old = agents._TURNS.get((me.root, thread))
    if old and old.state == "stopped" and not old.quiet and old.ended > me.asked:
        raise OlfError(
            f"the director stopped the work in {thread}: do not start it again. Go on without "
            "it, or tell the director what is open"
        )
    agent = old.agent if old else agents.last_agent(me.home, me.root, thread)
    if agent:
        agents._command(me.home, agent, agents._agent(agent))
    show = load(me.root)
    parts, cites = _words(show, args)
    sent = post(show, by=_by(me), thread=thread, parts=parts, cites=cites)
    out = {"thread": thread, "message": sent["message"]["id"], "agent": agent}
    if not agent:
        return out | {"state": "left", "next": "No agent works there: the director reads it."}
    if _begin(me, _child(me, thread, agent)):
        after = "The agent there reads it before its next step. Its answer stays in its thread."
        return out | {"state": "queued", "next": after}
    after = "Its result comes to you as a new message when it ends."
    return out | {"state": "starting", "next": after}


def _child(me: agents.Turn, thread: str, agent: str) -> agents.Turn:
    """A turn that works for ``me`` and tells it the result."""
    turn = agents.Turn(
        me.root, thread, agent, home=me.home, url=me.url, engine=me.engine, parent=me
    )
    turn.asked = me.asked
    return turn


def _begin(me: agents.Turn, turn: agents.Turn) -> bool:
    """Start ``turn``, or let the agent that works in its thread read the new message next.

    Returns:
        True when an agent works there already.
    """
    from vinci_olf import OlfError

    with agents._CHANGED:
        agents._CHANGED.wait_for(lambda: not agents.ending(turn.key), 10)
        now = agents._TURNS.get(turn.key)
        if me.stop or not me.live:  # the stop came while this call wrote the thread
            if now is None:
                turn.state = "stopped"
                agents._TURNS[turn.key] = turn
            raise OlfError("your turn was stopped: end it now")
        if now and now.live:
            now.again = True
            agents._CHANGED.notify_all()
            return True
        # A thread that waits goes on for the one that started it. The same for a thread that
        # started the caller: as its child, each would wait for the other.
        above = next((t for t in _up(me) if t.key == turn.key), None)
        if old := now if now and now.state == "waiting" else above:
            turn = _again(old)
        agents.launch(turn)
    return False


def _wait(me: agents.Turn, thread: str, args: dict[str, Any]) -> dict[str, Any]:
    """Wait for the end of a thread's work, for a bounded time."""
    from vinci_olf import OlfError

    root, key = me.root, (me.root, thread)
    _row(root, thread)  # is there one?
    try:
        seconds = min(max(float(args.get("seconds") or WAIT), 1.0), MAX_WAIT)
    except (TypeError, ValueError) as exc:
        raise OlfError("seconds must be a number from 1 to 45") from exc

    def over() -> bool:
        turn = agents._TURNS.get(key)
        return not (turn and turn.busy) or me.stop or me.again

    with agents._CHANGED:
        if _leads_to(root, thread, me.thread):
            raise OlfError(
                f"{thread} waits for you, so it cannot end first. End your turn: your final "
                "message is what it waits for"
            )
        me.waits.append(thread)
        try:
            agents._CHANGED.wait_for(over, seconds)
        finally:
            me.waits.remove(thread)
        turn = agents._TURNS.get(key)
        busy, view = bool(turn and turn.busy), turn.view() if turn else {}
    row = _row(root, thread)
    words = answer(row)
    if not busy:  # the agent has the result now: do not wake it again for that
        for message in _row(root, me.thread)["messages"]:
            if "event" in message and message["by"].get("thread") == thread:
                me.told.add(message["id"])
    out = {
        "thread": thread,
        "title": row["title"],
        "agent": view.get("agent") or "",
        "state": view.get("state") or ("done" if words else "idle"),
        "step": view.get("step") or "",
        "error": view.get("error") or "",
        "answer": "" if busy else words,
        "timed_out": busy,
    }
    if busy and turn and me in _up(turn):
        out["next"] = "Do not wait again: end your turn, and its result comes to you."
    return out


def _stop(me: agents.Turn, thread: str, args: dict[str, Any]) -> dict[str, Any]:
    """Stop a turn that the caller started, and what that turn started."""
    from vinci_olf import OlfError

    root = me.root

    def find() -> list[agents.Turn]:
        turn = agents._TURNS.get((root, thread))
        if turn is None or not turn.busy:
            raise OlfError(f"no agent works in {thread[:40]} now")
        if turn.directed:
            raise OlfError(f"the director wrote in {thread}: only the director can stop it")
        if not any(above.thread == me.thread for above in _up(turn)):
            raise OlfError(f"you did not start the turn in {thread}, so you cannot stop it")
        return [turn, *(t for t in active(root, thread) if not t.directed)]

    found = halt(find, quiet=True)
    log.info("agent turn: %s stops %s", me.thread, [t.thread for t in found])
    return {"stopped": [t.thread for t in found]}


def _by(me: agents.Turn) -> dict[str, str]:
    """Who writes: the agent and its thread, never the director."""
    return {"role": "agent", "name": AGENT_CLIS[me.agent].label, "thread": me.thread}


def _words(show: Any, args: dict[str, Any]) -> tuple[list[Any], list[dict[str, Any]]]:
    """The message's parts and its checked citations: ``[1]`` in the text is the first of them."""
    from vinci_olf import OlfError
    from vinci_olf.threads import check_cite

    given = args.get("cites") or []
    if not isinstance(given, list):
        raise OlfError("cites must be a list of {take, time}")
    cites = [check_cite(show, cite, n) for n, cite in enumerate(given, 1)]
    parts: list[Any] = []
    for n, piece in enumerate(re.split(r"\[(\d{1,2})\]", str(args.get("text") or ""))):
        if n % 2 == 0:
            parts.append(piece)
        else:
            parts.append({"cite": int(piece)} if 0 < int(piece) <= len(cites) else f"[{piece}]")
    return parts, cites


def _row(root: str, thread: str) -> dict[str, Any]:
    from vinci_olf import OlfError
    from vinci_olf.threads import threads

    row = next((t for t in threads(root) if t["id"] == thread), None)
    if row is None:
        raise OlfError(f"no thread {thread[:40]} in this show (vinci.olf_threads lists them)")
    return row


def answer(row: dict[str, Any]) -> str:
    """The last words of the agent that works in a thread, when nobody wrote there after it.

    They say so when they are not its last answer: it failed or stopped while others worked for it.
    """
    said = [m for m in row["messages"] if "event" not in m]
    last = said[-1] if said else None
    mine = last and last["by"]["role"] == "agent" and "thread" not in last["by"]
    if not last or not mine:
        return ""
    early = "(Not its last answer: others still worked for it.) " if last.get("interim") else ""
    return f"{early}{last['text']}"


olf_tools.host(call=call, turns=turns, view=olf_view.view, plan=plan)

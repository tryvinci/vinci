"""The steps that an agent offers in its thread (``vinci_olf.steps``), at work: their price, the
budget of a show, the work itself, and the agent that hears how it ended.

- ``call`` is the agent's half (``vinci.olf_make``, ``vinci.olf_approve``): it writes the offer. A
  step that costs nothing, or that fits in the budget that the director set, starts then.
- ``answer`` is the director's half (``POST /olf/step``). No tool calls it, and the token of a
  thread's agent does not open it, so no agent confirms its own price or approves a take.
- The work is a thread of the daemon, so the page can be closed.
- Each end of a step is a message in the thread (``_end``), and it wakes the agent, as the result of
  a helper does (``olf_team.wake``).
- After a restart nothing runs by itself: the step is open again for what is left.

A budget is in ``$VINCI_HOME/agents/budgets.json`` and not in the show, because a show can go to
other people.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from vinci_mcp import olf_tools
from vinci_provider_sdk.agent_cli import AGENT_CLIS

from vinci_daemon import olf_agents as agents
from vinci_daemon import olf_team

log = logging.getLogger("vinci.olf.steps")
VINCI = {"role": "agent", "name": "Vinci", "thread": ""}  # who says how a step ended
_START = threading.Lock()  # two presses at once start one work
WAITS = "End your turn now. The answer comes to you as a new message."


def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Run ``vinci.olf_make`` or ``vinci.olf_approve`` for the agent of a thread.

    Raises:
        OlfError: What the agent has to change.
    """
    from vinci_olf import OlfError, load, steps

    me = olf_team.CALLER.get()
    if me is None:
        raise OlfError(f"{name} works only for an agent that answers in a thread of the show")
    show = load(Path(me.root))
    by = {"role": "agent", "name": AGENT_CLIS[me.agent].label}
    said: dict[str, Any] = {"text": args.get("text"), "by": by, "thread": me.thread}
    said["reopen"] = False  # the director can settle the thread while the agent works
    if name == "vinci.olf_approve":
        sent = steps.ask(show, given=args.get("takes"), **said)
        now = "The director sees the takes, and one button that approves them all."
        return {"message": sent["message"]["id"], "next": f"{now} {WAITS}"}
    sent = steps.offer(show, kind=args.get("kind"), of=args.get("of"), engine=me.engine, **said)
    row, costs = sent["message"]["proposal"], sent["price"]
    out = {"message": sent["message"]["id"], "makes": list(row["of"]), "price": costs["total"]}
    out["models"] = [line["model"] for line in costs["plan"]]
    if sent["cannot"]:
        out["cannot"] = sent["cannot"]
    paid = costs["total"] > 0
    if costs["connect"]:
        now = "No connected model can make this: the director sees a button that opens Connect."
    elif costs["unpriced"]:
        now = f"{', '.join(costs['unpriced'])} has no flat price: the director sees why."
    elif not paid or spend(me.home, me.root, costs["total"]):
        start(seat_of(me), out["message"], row["makes"], costs, paid)
        why = "The director's budget pays for it" if paid else "It costs nothing"
        now = f"{why}, so it is at work now."
    else:
        now = "The director sees it with its price, and decides."
    return out | {"next": f"{now} {WAITS}"}


def answer(
    seat: agents.Turn,
    message: str,
    *,
    dry_run: bool = False,
    max_total: float | None = None,
    decline: bool = False,
    stop: bool = False,
) -> dict[str, Any]:
    """The director's answer to a step: its price, the work, an approval, "Not now", or a stop.

    Args:
        seat: Where the step is, and how to start an agent there (``seat_of``).
        message: The message with the step.
        dry_run: Only the price of what is left.
        max_total: The price that the person saw. A higher one makes nothing.
        decline: Not now: nothing is made or approved.
        stop: End the work after the one that is made now.

    Returns:
        The price (``steps.price``, with ``notes``), else {}.

    Raises:
        OlfError: It is answered already (``status`` 409), or why it cannot start.
    """
    from vinci_olf import OlfError, load, steps
    from vinci_olf.proposal import WORKING

    from vinci_daemon.olf_routes import _project_lock

    root = Path(seat.root)
    if stop:
        if work := WORKING.get((seat.root, message)):
            work["stop"] = True
            log.info("step %s in %s: the person stops it", message, seat.thread)
        return {}
    step = steps.offered(root, seat.thread, message)
    if decline:
        _end(seat, message, "Not now.", "stopped")
        return {}
    show = load(root)
    if step["kind"] == "approve":
        with _project_lock(seat.root):  # the pages of the Studio write the same files
            done, notes = steps.approve(root, step["left"])
        if not done:
            raise OlfError(" ".join(notes))
        _end(seat, message, " ".join([f"Approved {steps.takes_words(show, done)}.", *notes]))
        return {}
    costs = steps.price(show, step["makes"], step["left"], seat.engine)
    said = {key: why.rstrip(".") for key, why in costs["cannot"].items()}
    costs["notes"] = [f"{steps.called(show, key)}: {why}" for key, why in said.items()]
    if costs["connect"]:  # the Studio reads these words, and offers Connect
        raise OlfError("No connected model can make this. Add a key or sign in on Connect.")
    if not costs["each"]:
        raise OlfError(". ".join(costs["notes"]) or "nothing of this step is left to make")
    if dry_run:
        return costs
    if costs["unpriced"]:
        raise OlfError(f"{', '.join(costs['unpriced'])} has no flat price to confirm")
    if costs["total"] > (max_total or 0) + 1e-9:
        raise OlfError(
            f"the price changed: it costs {steps.dollars(costs['total'])}, more than the "
            f"{steps.dollars(max_total or 0)} you confirmed"
        )
    budgeted = costs["total"] > 0 and spend(seat.home, seat.root, costs["total"])
    start(seat, message, step["makes"], costs, budgeted)
    return {}


def start(
    seat: agents.Turn, message: str, makes: str, costs: dict[str, Any], budgeted: bool
) -> None:
    """Start the work of a step on a thread of its own.

    Args:
        seat, message: As for ``answer``.
        makes: What it makes (``steps.offer``).
        costs: The price of each one (``steps.price``).
        budgeted: The budget paid for it: what is not made goes back.

    Raises:
        OlfError: It is at work already, or this daemon keeps a durable journal.
    """
    from vinci_olf import OlfError
    from vinci_olf.proposal import WORKING

    key, why = (seat.root, message), ""
    with _START:
        if getattr(seat.engine, "_journal", None) is not None:
            why = "renders skip the durable journal: run with VINCI_DURABLE_JOURNAL=off"
        elif key in WORKING:
            why = "this step is at work already"
        else:
            WORKING[key] = {"n": 1, "of": len(costs["each"]), "now": next(iter(costs["each"]))}
    if why:
        if budgeted:
            spend(seat.home, seat.root, -costs["total"])
        error = OlfError(why)
        error.status = 409
        raise error
    log.info("step %s in %s: %d to make", message, seat.thread, len(costs["each"]))
    args = (seat, message, makes, costs["each"], budgeted)
    threading.Thread(target=_work, args=args, name="vinci-olf-step", daemon=True).start()


def _work(
    seat: agents.Turn, message: str, makes: str, each: dict[str, float], budgeted: bool
) -> None:
    """Make what a step names, say in its thread how it ended, and wake the agent there."""
    from vinci_olf import load, steps
    from vinci_olf.proposal import WORKING

    root, work = Path(seat.root), WORKING[(seat.root, message)]
    made, failed = steps.make(root, makes, each, work, seat.engine)
    stopped = bool(work.get("stop")) and len(made) + len(failed) < len(each)
    log.info("step %s: %d made, %d failed, stopped=%s", message, len(made), len(failed), stopped)
    try:
        if budgeted:
            spend(seat.home, seat.root, sum(each[one] for one in made) - sum(each.values()))
        text = steps.result(load(root), makes, each, made, failed)
        event = "stopped" if stopped else "done" if made else "failed"
        # After a stop, the next word is the person's.
        _end(seat, message, f"Stopped. {text}" if stopped else text, event, wake=not stopped)
    except Exception as exc:  # noqa: BLE001 - a settled or deleted thread, or a full disk
        log.warning("step %s cannot tell %s: %s", message, seat.thread, exc)
        WORKING.pop((seat.root, message), None)  # what was made is in the show


def _end(
    seat: agents.Turn, message: str, text: str, event: str = "done", wake: bool = True
) -> None:
    """Say in the thread how a step ended, and wake its agent.

    Raises:
        OlfError: The thread is settled, deleted or full.
    """
    from vinci_olf.proposal import WORKING
    from vinci_olf.threads import post

    here: Any = SimpleNamespace(root=Path(seat.root))  # post needs only the folder
    post(here, by=VINCI, thread=seat.thread, text=text, event=event, answers=message)
    WORKING.pop((seat.root, message), None)  # after the message, else it is open for a moment
    if wake:
        olf_team.wake(seat)


def seat_of(turn: agents.Turn) -> agents.Turn:
    """The turn that starts in this thread when a step ends: the same agent, for the director."""
    same = {"home": turn.home, "url": turn.url, "engine": turn.engine}
    return agents.Turn(turn.root, turn.thread, turn.agent, directed=True, **same)


def at_work(root: str, thread: str) -> list[dict[str, Any]]:
    """The steps of a thread that are at work now, for ``halt`` when the thread is gone."""
    from vinci_olf.proposal import WORKING
    from vinci_olf.threads import threads

    row = next((row for row in threads(root) if row["id"] == thread), {"messages": []})
    found = (WORKING.get((root, message["id"])) for message in row["messages"])
    return [work for work in found if work]


def halt(works: list[dict[str, Any]]) -> None:
    """End these works, each after the one that it makes now."""
    for work in works:
        work["stop"] = True


# --- the budget of a show ---


def budget(home: Path, root: str) -> dict[str, float] | None:
    """What the agents of a show may spend with no question: ``limit`` and ``used``, in USD."""
    row = agents._read(home, "budgets.json").get(root)
    try:
        return {"limit": float(row["limit"]), "used": float(row["used"])} if row else None
    except (KeyError, TypeError, ValueError):  # a file that a person changed: ask again
        return None


def set_budget(home: Path, root: str, limit: float | None) -> dict[str, float] | None:
    """Set the budget of a show, with nothing used yet; None ends it."""
    with agents._LOCK:
        rows = agents._read(home, "budgets.json")
        if not limit and root not in rows:
            return None
        rows.pop(root, None)
        if limit:
            rows[root] = {"limit": limit, "used": 0.0}
        agents._write(home, "budgets.json", rows)
    log.info("budget of %s: %s", Path(root).name, f"${limit:.2f}" if limit else "none")
    return budget(home, root)


def spend(home: Path, root: str, amount: float) -> bool:
    """Take an amount from the budget of a show; below 0 it goes back.

    Returns:
        False when there is no budget, or when it has less than that. Nothing is taken then.
    """
    with agents._LOCK:
        now = budget(home, root)
        if now is None or now["used"] + amount > now["limit"] + 1e-9:
            return False
        rows = agents._read(home, "budgets.json")
        rows[root] = now | {"used": max(0.0, round(now["used"] + amount, 6))}
        agents._write(home, "budgets.json", rows)
        return True


olf_tools.HOST.step = call  # olf_team made HOST

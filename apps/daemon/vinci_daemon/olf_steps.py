"""The steps that an agent offers in its thread (``vinci_olf.steps``), at work: their price, the
budget of a show, the work itself, and the agent that hears how it ended.

- ``call`` is the agent's half (``vinci.olf_make``, ``vinci.olf_approve``, ``vinci.olf_propose``):
  it writes the offer. A step that costs nothing, or that fits in the budget that the director set,
  starts then.
- ``answer`` is the director's half (``POST /olf/step``). No tool calls it, and the token of a
  thread's agent does not open it, so no agent confirms its own price or approves a take.
- The work is a thread of the daemon, so the page can be closed.
- A thread that the director starts from a proposal (``_open``) is a talk of its own: its first note
  is the task, it has no parent, and its agent offers its own steps.
- Each end of a step is a message in the thread (``_end``), and it wakes the agent, as the result of
  a helper does (``olf_team.wake``).
- After a restart nothing runs by itself: the step is open again for what is left.
- While the director is away (**Go on without me**), the agent decides in their place
  (``olf_alone``).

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
from vinci_daemon import olf_alone, olf_team

log = logging.getLogger("vinci.olf.steps")
VINCI = {"role": "agent", "name": "Vinci", "thread": ""}  # who says how a step ended
DIRECTOR = {"role": "director", "name": ""}
_START = threading.Lock()  # two presses at once start one work
# Bug fixed before release (found in a test with a real agent, 0 reports): only the answer of the
# tool names the model, so an agent said "these are stand-ins" in its last words. Nobody saw them.
ENDS = (
    "End your turn now: your last words are not posted. When the director must know more than your "
    "text says, for example about the model, use vinci.olf_reply first."
)
WAITS = f"{ENDS} The answer comes to you as a new message."


# What the card of the talk can connect. Two of them have a sign-in (``mcp_…``) and a key.
PROVIDERS = {
    "higgsfield": "Higgsfield",
    "magnific": "Magnific",
    "wavespeed": "Wavespeed",
    "google": "Google",
    "fal": "fal",
    "elevenlabs": "ElevenLabs",
    "cloudflare": "Cloudflare",
}


def connected(engine: Any, name: str) -> bool:
    """True when this provider of ``PROVIDERS`` can work now, with a key or a sign-in."""
    ways = (name, f"mcp_{name}")
    return name in PROVIDERS and any(engine.provider_available(way) for way in ways)


def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Run ``vinci.olf_make``, ``vinci.olf_approve`` or ``vinci.olf_propose`` for the agent of a
    thread.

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
    away = olf_alone.on(me)
    if name == "vinci.olf_approve":
        if away:
            olf_alone.check(me, show, args.get("takes"))
        sent = steps.ask(show, given=args.get("takes"), **said)
        if away:
            return olf_alone.approve(me, sent["message"])
        now = "The director sees the takes, and one button that approves them all."
        return {"message": sent["message"]["id"], "next": f"{now} {WAITS}"}
    if name == "vinci.olf_propose":
        sent = steps.propose(show, given=args.get("threads"), **said)
        if away:
            return olf_alone.open_all(me, sent["message"]["id"])
        now = "The director sees the threads, and starts one, some or all of them."
        return {"message": sent["message"]["id"], "next": f"{now} {ENDS}"}
    given = {key: args.get(key) for key in ("kind", "of", "changes", "model")}
    most = olf_alone.left(me) if away else None
    sent = steps.offer(show, engine=me.engine, most=most, **given, **said)
    row, costs = sent["message"]["proposal"], sent["price"]
    out = {"message": sent["message"]["id"], "makes": list(row["of"]), "price": costs["total"]}
    out["models"] = [line["label"] for line in costs["plan"]]
    if sent["cannot"]:
        out["cannot"] = sent["cannot"]
    paid = costs["total"] > 0
    if costs["connect"]:
        now = "No connected model can make this: the director sees a card to connect a provider."
    elif costs["unpriced"]:
        now = f"{', '.join(costs['unpriced'])} has no flat price: the director sees why."
    elif not paid or spend(me.home, me.root, costs["total"]):
        start(seat_of(me), out["message"], row, costs, paid)
        why = "The director's budget pays for it" if paid else "It costs nothing"
        came = olf_alone.finish(me, out["message"]) if away else ""
        return out | {"next": came or f"{why}, so it is at work now. {WAITS}"}
    else:
        now = "The director sees it with its price, and decides."
    if away:  # it waits, so the agent does what it can without it
        olf_alone.GOES_ON.set(True)
        less = f"The budget has {steps.dollars(olf_alone.left(me))} left. " if paid else ""
        return out | {"next": f"{less}{now} {olf_alone.STUCK}"}
    return out | {"next": f"{now} {WAITS}"}


def answer(
    seat: agents.Turn,
    message: str,
    *,
    dry_run: bool = False,
    max_total: float | None = None,
    decline: bool = False,
    stop: bool = False,
    threads: list[int] | None = None,
    provider: str = "",
    imported: str = "",
) -> dict[str, Any]:
    """The director's answer to a step: its price, the work, an approval, the threads to start,
    "Not now", or a stop.

    Args:
        seat: Where the step is, and how to start an agent there (``seat_of``).
        message: The message with the step.
        dry_run: Only the price of what is left.
        max_total: The price that the person saw. A higher one makes nothing.
        decline: Not now: nothing is made or approved.
        stop: End the work after the one that is made now.
        threads: The places of the proposed threads to start; None: all of them.
        provider: The one that is connected now, for a step that asks for it.
        imported: The folder of the show that the person brought in, for a step that asks for one.

    Returns:
        The price (``steps.price``, with ``notes``), or about what each thread costs (``about``),
        else {}.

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
    if step["kind"] == "connect":
        name = step["provider"] or provider
        if not connected(seat.engine, name):
            raise OlfError(f"{PROVIDERS.get(name, 'The provider')} is not connected yet")
        _end(seat, message, f"{PROVIDERS[name]} is connected.")
        return {}
    if step["kind"] == "delete":  # only this press: no budget and no mode answers it
        from vinci_daemon.olf_app import erase

        gone, notes = erase(seat, step["what"])
        said = [f"Deleted {steps.listed(gone)}."] if gone else []
        _end(seat, message, " ".join([*said, *notes]), "done" if gone else "failed")
        return {}
    if step["kind"] == "run":
        from vinci_daemon import olf_create

        costs = olf_create.price(seat.engine, step)
        if dry_run:
            return costs
        if costs["total"] > (max_total or 0) + 1e-9:
            more = f"more than the {steps.dollars(max_total or 0)} you confirmed"
            raise OlfError(f"the price changed: it costs {steps.dollars(costs['total'])}, {more}")
        budgeted = costs["total"] > 0 and spend(seat.home, seat.root, costs["total"])
        olf_create.start(seat, message, step, costs["total"], budgeted)
        return {}
    if step["kind"] == "import":
        from vinci_daemon.olf_view import _url

        try:
            new = load(Path(imported))
        except (OSError, OlfError) as exc:
            raise OlfError("choose a .volf file first") from exc
        name = str(new.manifest.get("title") or new.root.name)
        _end(seat, message, f"{name} is one of your shows now. [Open {name}]({_url(new, {})})")
        return {}
    show = load(root)
    if step["kind"] == "start":
        if dry_run:
            parts = [one["of"] for one in step["threads"]]
            return {"about": [steps.estimate(show, of, seat.engine) for of in parts]}
        _open(seat, message, threads)
        return {}
    if step["kind"] == "approve":
        with _project_lock(seat.root):  # the pages of the Studio write the same files
            done, notes = steps.approve(root, step["left"])
        if not done:
            raise OlfError(" ".join(notes))
        _end(seat, message, " ".join([f"Approved {steps.takes_words(show, done)}.", *notes]))
        return {}
    asked = (step["makes"], step["left"], seat.engine, step.get("changes"), step.get("model", ""))
    costs = steps.price(show, *asked)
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
    start(seat, message, step, costs, budgeted)
    return {}


def _open(seat: agents.Turn, message: str, only: list[int] | None) -> list[str]:
    """Start the threads of a step that the director wants: each one has its task as the director's
    first note, and an agent like the one of this talk.

    Returns:
        The ID of each thread, "" for one that did not start.

    Raises:
        OlfError: It is answered already (``status`` 409), or why none can start.
        HTTPException: The agent is not ready (``olf_agents._command``).
    """
    from vinci_olf import OlfError, load, steps
    from vinci_olf.threads import post

    root = Path(seat.root)
    with _START:
        rows = steps.offered(root, seat.thread, message)["threads"]
        wanted = [n for n in range(len(rows)) if only is None or n in only]
        if not wanted:
            raise OlfError("choose one thread or more")
        turn = agents._TURNS.get(seat.key)
        agent = turn.agent if turn else agents.last_agent(seat.home, *seat.key)
        if not agent:
            raise OlfError("No agent worked in this talk yet. Choose one below, and write a note")
        agents._command(seat.home, agent, agents._agent(agent))  # is it ready?
        show, begun, why = load(root), [""] * len(rows), ""
        for n in wanted:
            one = rows[n]
            of = [key for key in one["of"] if key in show.docs]  # a scene can be gone since
            try:
                sent = post(show, by=DIRECTOR, text=one["text"], title=one["title"], of=of)
            except OlfError as exc:  # the show has 500 threads, or the disk is full
                why = str(exc)
                log.warning("step %s: %s did not start: %s", message, one["title"], exc)
                break
            begun[n] = sent["thread"]
        names = [rows[n]["title"] for n, thread in enumerate(begun) if thread]
        if not names:
            raise OlfError(why)
        text = f"Started {steps.counted(len(names), 'thread')}."
        text += f" The others did not start: {why}" if why else ""
        # The person decided, and the threads tell the rest: the agent here has nothing to say.
        told = _end(seat, message, text, wake=False, started=begun)
        if turn:
            turn.told.add(told)  # its own call started them (olf_alone)
    same = {"home": seat.home, "url": seat.url, "engine": seat.engine}
    for thread in filter(None, begun):
        with agents._CHANGED:
            agents.launch(agents.Turn(seat.root, thread, agent, directed=True, **same))
    log.info("step %s in %s: %d threads started", message, seat.thread, len(names))
    return begun


def start(
    seat: agents.Turn, message: str, step: dict[str, Any], costs: dict[str, Any], budgeted: bool
) -> None:
    """Start the work of a step on a thread of its own.

    Args:
        seat, message: As for ``answer``.
        step: What it makes (``steps.offer``).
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
    args = (seat, message, step, costs["each"], budgeted)
    threading.Thread(target=_work, args=args, name="vinci-olf-step", daemon=True).start()


def _work(
    seat: agents.Turn, message: str, step: dict[str, Any], each: dict[str, float], budgeted: bool
) -> None:
    """Make what a step names, say in its thread how it ended, and wake the agent there."""
    from vinci_olf import load, steps
    from vinci_olf.proposal import WORKING

    root, work = Path(seat.root), WORKING[(seat.root, message)]
    made, failed = steps.make(root, message, step, each, work, seat.engine)
    stopped = bool(work.get("stop")) and len(made) + len(failed) < len(each)
    log.info("step %s: %d made, %d failed, stopped=%s", message, len(made), len(failed), stopped)
    try:
        if budgeted:
            spend(seat.home, seat.root, sum(each[one] for one in made) - sum(each.values()))
        text = steps.result(load(root), step["makes"], each, made, failed)
        event = "stopped" if stopped else "done" if made else "failed"
        # After a stop, the next word is the person's.
        _end(seat, message, f"Stopped. {text}" if stopped else text, event, wake=not stopped)
    except Exception as exc:  # noqa: BLE001 - a settled or deleted thread, or a full disk
        log.warning("step %s cannot tell %s: %s", message, seat.thread, exc)
        WORKING.pop((seat.root, message), None)  # what was made is in the show


def _end(
    seat: agents.Turn,
    message: str,
    text: str,
    event: str = "done",
    wake: bool = True,
    started: list[str] | tuple[()] = (),
    files: list[Any] | tuple[()] = (),
) -> str:
    """Say in the thread how a step ended (``started``: the threads that it opened; ``files``: what
    it made), and wake its agent.

    Returns:
        The ID of the message.

    Raises:
        OlfError: The thread is settled, deleted or full.
    """
    from vinci_olf.proposal import WORKING
    from vinci_olf.threads import post

    here: Any = SimpleNamespace(root=Path(seat.root))  # post needs only the folder
    said = {"text": text, "event": event, "answers": message, "started": started, "files": files}
    told: str = post(here, by=VINCI, thread=seat.thread, **said)["message"]["id"]
    if wake:
        olf_alone.WAKING.add(seat.key)
    WORKING.pop((seat.root, message), None)  # after the message, else it is open for a moment
    if wake:
        olf_team.wake(seat)
        olf_alone.WAKING.discard(seat.key)
    olf_alone.ended(seat.root)
    return told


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


def budget(home: Path, root: str) -> dict[str, Any] | None:
    """What the agents of a show may spend with no question: ``limit`` and ``used``, in USD, and
    ``alone`` (True) while the director is away (``olf_alone``)."""
    row = agents._read(home, "budgets.json").get(root)
    try:
        if not row:
            return None
        now = {"limit": float(row["limit"]), "used": float(row["used"])}
        return now | ({"alone": True} if row.get("alone") is True else {})
    except (AttributeError, KeyError, TypeError, ValueError):  # a person changed the file: ask
        return None


def set_budget(
    home: Path, root: str, limit: float | None, alone: bool = False
) -> dict[str, Any] | None:
    """Set the budget of a show, with nothing used yet; none ends it. ``alone``: the director goes
    away, and then it can be 0: only what costs nothing."""
    with agents._LOCK:
        rows = agents._read(home, "budgets.json")
        if not limit and not alone and root not in rows:
            return None
        rows.pop(root, None)
        if limit or alone:
            rows[root] = {"limit": limit or 0.0, "used": 0.0} | ({"alone": True} if alone else {})
        agents._write(home, "budgets.json", rows)
    amount = f"${limit or 0:.2f}" if limit or alone else "none"
    log.info("budget of %s: %s, without the director: %s", Path(root).name, amount, alone)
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


def paid(name: str, out: dict[str, Any]) -> dict[str, Any]:
    """Start what an agent in a thread just proposed, when the director's budget pays for it: a new
    take (``vinci.olf_retake``), or the picture of a new look (``vinci.olf_recast``). A take that
    costs nothing needs no budget. The director still chooses between the old take and the new one,
    and the shots of a new look still wait: the director sees that picture first.

    With a price and no budget, or with less left than the price, the card asks the director. While
    the director is away, each proposal takes effect at once (``olf_alone.settle``).

    Args:
        name: The tool.
        out: Its answer, with the proposal.

    Returns:
        The answer, with ``next`` when the render starts.
    """
    from vinci_olf import load, recast, retake, steps

    me = olf_team.CALLER.get()
    if me is not None and olf_alone.on(me):
        return olf_alone.settle(me, name, out)
    if (
        me is None
        or name not in ("vinci.olf_retake", "vinci.olf_recast")
        or getattr(me.engine, "_journal", None) is not None
        or (name == "vinci.olf_recast" and not budget(me.home, me.root))
    ):
        return out
    ask: dict[str, Any] = {"thread": out["thread"], "message": out["id"], "engine": me.engine}
    confirm, costs = retake.confirm, out["price"]
    if name == "vinci.olf_recast":
        confirm = recast.confirm
        ask["pictures"] = True
        costs = confirm(load(Path(me.root)), **ask, dry_run=True)
        ask["attempt"] = costs.get("attempt")
    total = costs.get("total") or 0
    known = "total" in costs and not costs.get("unpriced")
    if not known or (total and not spend(me.home, me.root, total)):
        return out
    log.info("%s in %s: %s, it starts at once", name, me.thread, steps.dollars(total))
    args = (seat_of(me), confirm, ask | {"max_total": total})
    threading.Thread(target=_paid, args=args, name="vinci-olf-paid", daemon=True).start()
    why = "The director's budget pays for it" if total else "It costs nothing"
    return out | {"next": f"{why}, so it is at work now."}


def _paid(seat: agents.Turn, confirm: Any, ask: dict[str, Any]) -> None:
    """Make what costs nothing, or what the budget paid for. When it is not made, the money goes
    back."""
    from vinci_olf import load

    made = False
    try:
        now = confirm(load(Path(seat.root)), **ask)["proposal"]
        made = now["state"] not in ("open", "failed", "stale")
    except Exception as exc:  # noqa: BLE001 - the card says why
        log.warning("%s: what was to start at once was not made: %s", ask["message"], exc)
    if not made and ask["max_total"]:
        spend(seat.home, seat.root, -ask["max_total"])


olf_tools.host(step=call, paid=paid)

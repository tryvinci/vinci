"""The next step of a show, as an agent offers it in its thread: make pictures, videos or voices,
approve takes, or start threads that go on at the same time.

It takes the place of the one button of a plan (COREPRODUC-1044): the person talks with the agent,
the agent says what comes next, and the person answers with a press in the talk. An offer is a
proposal of the agent's message (``proposal.STEPS``). What was made is never stored: the takes and
the entries say it (``proposal.add_state``).

``offer``, ``ask`` and ``propose`` are the agent's half: they write that message and spend nothing.
``make`` and ``approve`` are the director's half: no tool calls them. The daemon calls them after a
press, and ``make`` for a step that costs nothing or fits in the budget that the director set. The
threads of ``propose`` start in the daemon too (``vinci_daemon.olf_steps``).
"""

from __future__ import annotations

import logging
import re
from collections.abc import Collection
from contextlib import suppress
from pathlib import Path
from typing import Any

from vinci_olf import cast, films
from vinci_olf.batch import jobs
from vinci_olf.cut import join, play_order, takes, usable_takes
from vinci_olf.edit import set_select, set_take
from vinci_olf.marks import MAX_NAME, _words
from vinci_olf.project import OlfError, Project, first_picture, load
from vinci_olf.proposal import PARTS, STEPS, attempts, stated
from vinci_olf.render import at_work, named_model, render
from vinci_olf.resolve import from_keyframe, resolve, stale
from vinci_olf.retake import ready, try_take
from vinci_olf.threads import MAX_TEXT, MAX_TITLE, post, threads
from vinci_olf.world import KINDS as ENTRIES
from vinci_olf.world import entry_name, uses

log = logging.getLogger(__name__)
MAKES = {"pictures": "keyframe", "videos": "video", "voices": "audio"}  # what an agent can offer
ASKED = {"pictures": "keyframe", "videos": "video", "voices": "voice"}  # the same for a retake
ONE = {"picture": "picture", "keyframe": "picture", "video": "video", "audio": "voice"}
MOST_WORDS = 300  # characters of why one was not made
SMALL = 6  # shots with no picture that one thread makes well: more of them can go on side by side


def offer(
    p: Project,
    *,
    kind: Any,
    of: Any = None,
    changes: Any = None,
    model: Any = None,
    text: Any,
    by: dict[str, str],
    thread: str,
    engine: Any,
    reopen: bool = True,
    most: float | None = None,
) -> dict[str, Any]:
    """Offer the director to make something (``vinci.olf_make``). Nothing runs.

    Args:
        p: The show.
        kind: ``pictures``, ``videos`` or ``voices``.
        of: The IDs of what to make: characters, places and things (their picture), or shots,
            scenes and episodes. A scene or an episode is each of its shots that has none, or only
            old ones. A shot by its own ID is made again too.
        changes: Other directions for some shots, by their ID (``retake.try_take``). The step makes
            these shots too. A shot gets its new directions together with its new take.
        model: The name of the model that the director wants (``render.named_model``). Without it
            the routing picks, as in ``render``.
        text: What the agent says to the director.
        by, thread, reopen: As ``threads.post`` takes them.
        engine: The runtime, for the price.
        most: What may still be spent, when nobody is there to confirm a price (COREPRODUC-1090). A
            step that costs more is refused as long as a part of it fits. None: no limit here.

    Returns:
        ``post``'s answer with ``price`` (``price``), and ``cannot``: why some are not in the step.

    Raises:
        OlfError: What the agent has to change. No message is written then.
    """
    if kind not in MAKES:
        raise OlfError(f"kind must be one of {', '.join(MAKES)}")
    new = _changed(p, kind, changes, engine)
    if not isinstance(of or [], list) or not (of or new):
        raise OlfError('of: give the IDs of what to make, for example ["char/mira"] or ["e01"]')
    ids = list(dict.fromkeys([*map(str, of or []), *new]))
    known = (*ENTRIES, "shot", "scene", "episode")
    if wrong := [one for one in ids if one not in p.docs or p.kind(one) not in known]:
        raise OlfError(f"no {wrong[0][:60]} in this show: give the IDs that vinci.olf_plan shows")
    world = [one for one in ids if p.kind(one) in ENTRIES]
    if world and (kind != "pictures" or len(world) < len(ids)):
        raise OlfError(
            "a step makes pictures of characters, places and things, or it makes shots: not both. "
            "Offer the characters and things first, and the shots after that"
        )
    makes, model = "picture" if world else MAKES[kind], _words(model, MAX_NAME * 2, "model")
    cannot: dict[str, str] = {}
    if world:
        asked = [one for one in world if cast.wants(p, one)]
        has = "it has its picture: for another look, use vinci.olf_recast"
        cannot |= {one: has for one in world if one not in asked}
    else:
        asked = _shots(p, kind, ids)
        # A changed shot has its picture: a new one comes with the video, or it had a video before.
        has_one = [one for one in new if "new_keyframe" in new[one] or takes(p, one, makes)]
        wait = {one: _not_yet(p, one, makes) for one in asked if one not in has_one}
        cannot |= {shot: why for shot, why in wait.items() if why}
    now = {one: _now(p, one, makes) for one in asked if one not in cannot}
    costs = price(p, makes, list(now), engine, new, model)
    if not costs["connect"]:  # else the director adds a model, and then all of it can be made
        cannot |= costs["cannot"]
        now = {one: was for one, was in now.items() if one not in cannot}
    if not now:
        whys = list(dict.fromkeys(cannot.values()))[:5]  # often the same one for each shot
        same = [(why, [one for one in cannot if cannot[one] == why]) for why in whys]
        reasons = "; ".join(f"{', '.join(ones[:5])}: {why}" for why, ones in same)
        raise OlfError(f"nothing to make: {reasons or _all_there(p, kind, ids)}")
    if most is not None and (part := _fitting(costs["each"], most)):
        raise OlfError(
            f"this costs {dollars(costs['total'])}, and the budget has {dollars(most)} left. That "
            f"is enough for {len(part)} of {len(now)}: {', '.join(part)}. Make these, or the ones "
            "that the film needs most"
        )
    log.info("step in %s: %d %s offered, $%.2f", thread, len(now), kind, costs["total"])
    row = {"kind": "make", "makes": makes, "of": now}
    row |= {"changes": there} if (there := {one: new[one] for one in now if one in new}) else {}
    row |= {"model": model} if model else {}
    sent = post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)
    return sent | {"price": costs, "cannot": cannot}


def _fitting(each: dict[str, float], most: float) -> list[str]:
    """The ones that ``most`` still pays for, in their order. None when it pays for all of them, or
    for no one."""
    part, left = [], most + 1e-9
    for one, amount in each.items():
        if amount <= left:
            part.append(one)
            left -= amount
    return part if len(part) < len(each) else []


def ask(
    p: Project, *, given: Any, text: Any, by: dict[str, str], thread: str, reopen: bool = True
) -> dict[str, Any]:
    """Ask the director to approve takes (``vinci.olf_approve``). Nothing is approved.

    Args:
        p: The show.
        given: The IDs of the takes: at most one picture, one video and one voice for each shot.
        text: What the agent says to the director.
        by, thread, reopen: As ``threads.post`` takes them.

    Returns:
        ``post``'s answer.

    Raises:
        OlfError: What the agent has to change. No message is written then.
    """
    if not isinstance(given, list) or not given:
        raise OlfError('takes: give the IDs of the takes, for example ["e01/s01/sh010/kf1"]')
    ids, seen = list(dict.fromkeys(str(one) for one in given)), set()
    for take in ids:
        doc = p.of_kind("take").get(take)
        shot = take.rsplit("/", 1)[0]
        if doc is None or p.kind(shot) != "shot":
            raise OlfError(f"no shot has a take {take[:60]}: vinci.olf_status lists the takes")
        if (status := doc.data.get("status")) in ("approved", "rejected"):
            raise OlfError(f"{take} is {status} already: leave it out")
        if (key := (shot, doc.data.get("kind"))) in seen:
            raise OlfError(f"two takes of {shot}: give the better one, or ask with vinci.olf_ask")
        seen.add(key)
    log.info("step in %s: the approval of %d takes asked", thread, len(ids))
    row = {"kind": "approve", "takes": ids}
    return post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)


def propose(
    p: Project, *, given: Any, text: Any, by: dict[str, str], thread: str, reopen: bool = True
) -> dict[str, Any]:
    """Propose threads that go on at the same time (``vinci.olf_propose``). Nothing starts.

    Args:
        p: The show.
        given: ``title``, ``text`` (the whole task) and ``of`` of each one: the parts of the show
            that it brings to their end, or none for another task.
        text: What the agent says to the director.
        by, thread, reopen: As ``threads.post`` takes them.

    Returns:
        ``post``'s answer.

    Raises:
        OlfError: What the agent has to change. No message is written then.
    """
    if not isinstance(given, list) or not given or not all(isinstance(one, dict) for one in given):
        raise OlfError("threads: give one or more threads, each with a title and its task in text")
    rows = []
    for n, one in enumerate(given, 1):
        title = " ".join(str(one.get("title") or "").split())
        task = str(one.get("text") or "").strip()
        for what, words, most in (("title", title, MAX_TITLE), ("text", task, MAX_TEXT)):
            if not 0 < len(words) <= most:
                raise OlfError(f"thread {n}: {what} needs 1 to {most} characters")
        of = one.get("of") or []
        if not isinstance(of, list):
            raise OlfError(f'thread {n}: of is a list of IDs, for example ["e01/s02"]')
        ids = list(dict.fromkeys(str(key) for key in of))
        if wrong := [key for key in ids if key not in p.docs or p.kind(key) not in PARTS]:
            raise OlfError(
                f"thread {n}: no {wrong[0][:60]} in this show: give the IDs that vinci.olf_plan "
                "shows, or leave of out"
            )
        rows.append({"title": title, "text": task, "of": ids})
    log.info("step in %s: %d threads proposed", thread, len(rows))
    row = {"kind": "start", "threads": rows}
    return post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)


def connect(
    p: Project, *, provider: str, text: Any, by: dict[str, str], thread: str, reopen: bool = True
) -> dict[str, Any]:
    """Ask the director to connect a provider in the talk (COREPRODUC-1089). The page shows a card
    for a key or a sign-in. The key goes to the daemon only: no message has it, and no agent.

    Args:
        p: The show.
        provider: The provider, or "": the director chooses one.
        text: What the agent says to the director.
        by, thread, reopen: As ``threads.post`` takes them.

    Returns:
        ``post``'s answer.
    """
    row = {"kind": "connect", "provider": provider}
    return post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)


def erase(
    p: Project,
    *,
    what: list[dict[str, str]],
    text: Any,
    by: dict[str, str],
    thread: str,
    reopen: bool = True,
) -> dict[str, Any]:
    """Ask the director to delete something. Nothing is deleted (COREPRODUC-1089).

    Rule of the product owner (2027-01-01): an agent does all in the app "except destructive
    actions. Those should always require an approval in every mode". So no budget and no **Go on
    without me** answers this step, and no tool deletes what somebody made.

    Args:
        p: The show.
        what: ``id``, ``name`` and ``about`` (what goes with it) of each thing.
        text: What the agent says to the director.
        by, thread, reopen: As ``threads.post`` takes them.

    Returns:
        ``post``'s answer.
    """
    row = {"kind": "delete", "what": what}
    return post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)


def create(
    p: Project, *, row: dict[str, Any], text: Any, by: dict[str, str], thread: str, reopen: bool
) -> dict[str, Any]:
    """Offer something that is no shot of the show (``vinci_daemon.olf_create``): ``row`` has its
    ``skill``, ``inputs``, ``model`` and ``name``. The arguments are the ones of ``connect``."""
    return post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)


def bring(
    p: Project, *, text: Any, by: dict[str, str], thread: str, reopen: bool = True
) -> dict[str, Any]:
    """Ask the director for a ``.volf`` file, which opens as a new show. The arguments are the ones
    of ``connect``."""
    row = {"kind": "import"}
    return post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)


def part_of(p: Project, key: str) -> dict[str, str]:
    """An episode, a scene, a shot or an entry as ``erase`` takes it.

    Raises:
        OlfError: The show does not have it, or something still uses it.
    """
    from vinci_olf.author import DELETE_KINDS
    from vinci_olf.entries import unused

    if key not in p.docs or p.kind(key) not in (*DELETE_KINDS, *ENTRIES, "style"):
        raise OlfError(f"no {key[:60]} in this show: give the IDs that vinci.olf_plan shows")
    if p.kind(key) not in DELETE_KINDS:
        if p.kind(key) != "prop" or p.of_kind("take"):  # in a plan, a thing leaves its shots too
            unused(p, key)
        return {"id": key, "name": entry_name(p, key), "about": "Its pictures stay in the folder"}
    made = len([take for take in p.of_kind("take") if take.startswith(f"{key}/")])
    shots = len([shot for shot in p.of_kind("shot") if shot.startswith(f"{key}/")])
    counts = [counted(count, one) for count, one in ((shots, "shot"), (made, "take")) if count]
    kind = p.kind(key)
    name = called(p, key) if kind == "shot" else films.called(p, key) if kind == "episode" else ""
    name = name or f"Scene {int(key.rpartition('/s')[2])}"
    return {"id": key, "name": name, "about": f"With {listed(counts)}" if counts else ""}


def estimate(p: Project, of: Collection[str], engine: Any) -> float | None:
    """About what the parts of a proposed thread still cost: each picture and each video that they
    do not have. Nothing runs, and no price is confirmed: the thread asks for each step.

    Returns:
        US dollars, or None: no part is named, or no connected model with a flat price makes it.
    """
    if not of:
        return None
    draws = [one for one in of if p.kind(one) in ENTRIES and cast.wants(p, one)]
    rows = cast.draw(p, engine=engine, entries=draws, dry_run=True)["characters"] if draws else []
    amounts = [None if row["error"] or row["unpriced"] else row["amount"] for row in rows]
    for shot in _inside(p, of):
        if any(not stale(p, take) for take in usable_takes(p, shot, "video")):
            continue
        try:
            plan = render(p, shot, kind="video", dry_run=True, engine=engine)
            nodes = {str(row["node"]): row["amount"] for row in plan["plan"]}
            if usable_takes(p, shot, "keyframe"):  # a video with no approved picture draws one
                nodes = {node: cost for node, cost in nodes.items() if node != "keyframe"}
            amounts.append(None if plan["unpriced"] else sum(nodes.values()))
        except OlfError as exc:  # no model is connected, or the shot is not ready for a video
            log.info("no estimate for %s: %s", shot, exc)
            amounts.append(None)
    known = [amount for amount in amounts if amount is not None]
    return sum(known) if known or not amounts else None


def offered(root: Path, thread: str, message: str) -> dict[str, Any]:
    """An offer as it stands now (``proposal.add_state``), for its answer.

    Raises:
        OlfError: No such offer, or (``status`` 409) it is answered, or a newer one is there.
    """
    row = next((row for row in threads(root) if row["id"] == thread), None)
    found = next((m for m in (row or {}).get("messages", ()) if m["id"] == message), None)
    step = (found or {}).get("proposal") or {}
    if step.get("kind") not in STEPS:
        raise OlfError("this thread has no such step: load the show again")
    if row and row["settled_at"]:
        raise OlfError("this talk is settled: open it again first")
    if step["state"] != "open" or not step["current"]:
        error = OlfError("this step is answered already, or a newer one is there")
        error.status = 409
        raise error
    return dict(step)


def _changed(p: Project, kind: str, given: Any, engine: Any) -> dict[str, dict[str, Any]]:
    """The other directions for shots of a step, as its message keeps them: ``changes`` and
    ``before`` of each shot, and ``new_keyframe`` when its video needs a new first picture.

    Raises:
        OlfError: What the agent has to change, with the ID of the shot.
    """
    if not isinstance(given or {}, dict):
        raise OlfError("changes: give the new directions of each shot by its ID")
    out = {}
    for shot, new in (given or {}).items():
        if shot not in p.of_kind("shot"):
            raise OlfError(
                f"changes: {shot[:60]} is no shot of this show. For another look of a character, "
                "a place or a thing, use vinci.olf_recast"
            )
        try:
            if not new:
                raise OlfError("give the directions that change, or name the shot in of")
            seen = try_take(p, engine=engine, shot=shot, kind=ASKED[kind], changes=new)
            if not seen["changes"]:
                raise OlfError("it has these directions now: name it in of for another try")
        except OlfError as exc:
            raise OlfError(f"changes of {shot}: {exc}") from exc
        out[shot] = {key: seen[key] for key in ("changes", "before")}
        out[shot] |= {"new_keyframe": True} if seen["new_keyframe"] else {}
    return out


def _take(
    p: Project, shot: str, makes: str, new: dict[str, Any] | None, engine: Any, model: str
) -> tuple[Project, dict[str, Any], dict[str, Any]]:
    """The show with the other directions of a shot (``new``), the price of its take, and the
    options of its render. ``model``: the name that the director gave, or "".

    Raises:
        OlfError: The shot says something else now than at the time of the offer, or no price.
    """
    if new and stated(p.docs[shot].data, new["changes"]) != new["before"]:
        raise OlfError("its directions changed after this offer: ask for a new one")

    def plan(pick: str | None = None) -> tuple[Project, dict[str, Any], dict[str, Any]]:
        if new:
            last = next(reversed(takes(p, shot, makes)), None)
            return ready(p, (shot, makes, last), new, engine, pick)
        options = {"kind": makes, "model": pick, "engine": engine}
        return p, render(p, shot, dry_run=True, **options), options

    found = plan()
    needs = found[1]["plan"][-1]["capability"]  # None: a free camera move, with no model
    return plan(named_model(engine, model, needs)) if model and needs else found


def price(
    p: Project,
    makes: str,
    left: list[str],
    engine: Any,
    changes: dict[str, dict[str, Any]] | None = None,
    model: str = "",
) -> dict[str, Any]:
    """What it costs to make these entries or shots of an offer (``makes``, ``changes`` and
    ``model``). Nothing runs.

    Returns:
        ``plan``: a row for each model (``node``, ``model`` and its name ``label``, ``amount``,
        ``count``). ``total``,
        ``unpriced``; ``each``: the amount of each one that can be made; ``cannot``: why the others
        cannot; ``connect``: no connected model makes this.
    """
    each: dict[str, float] = {}
    cannot: dict[str, str] = {}
    unpriced: set[str] = set()
    plan: dict[str, dict[str, Any]] = {}

    def add(one: str, total: float, rows: list[dict[str, Any]]) -> None:
        """Count one entry or shot, with the ``model`` and the ``amount`` of each of its steps."""
        each[one] = total
        for used, label in {row["model"]: row["label"] for row in rows}.items():
            line = {"node": f"{ONE[makes]}s", "model": used, "label": label}
            line = plan.setdefault(used, line | {"amount": 0.0, "count": 0})
            line["amount"] += sum(row["amount"] for row in rows if row["model"] == used)
            line["count"] += 1

    if makes == "picture":
        cannot = {one: "its picture fits its words now" for one in left if not cast.wants(p, one)}
        found = cast.draw(p, engine=engine, entries=left, dry_run=True, model=model)
        for row in found["characters"]:
            if row["error"]:
                cannot[row["character"]] = row["error"]
                continue
            add(row["character"], row["amount"], [row])
            unpriced |= {row["model"]} if row["unpriced"] else set()
    else:
        for shot in left:
            try:
                got = _take(p, shot, makes, (changes or {}).get(shot), engine, model)[1]
            except OlfError as exc:
                cannot[shot] = str(exc)
                continue
            add(shot, got["total"], got["plan"])
            unpriced |= set(got["unpriced"])
    lost = " ".join(cannot.values())
    connect = not each and ("connected model" in lost or "no providers" in lost)
    return {
        "plan": list(plan.values()),
        "total": sum(each.values()),
        "unpriced": sorted(unpriced),
        "each": each,
        "cannot": cannot,
        "connect": connect,
    }


def make(
    root: Path,
    message: str,
    step: dict[str, Any],
    each: dict[str, float],
    work: dict[str, Any],
    engine: Any,
) -> tuple[list[str], dict[str, str]]:
    """Make the entries or shots of an offer, one after the other, in the show as it is then.

    Args:
        root: The show.
        message: The message with the offer.
        step: The offer: ``makes``, ``changes`` and ``model``.
        each: What to make, with the most that each one may cost (``price``).
        work: How far it is, for the page: this writes ``n`` and ``now``. With ``stop`` in it, the
            one in work is the last one.
        engine: The runtime.

    Returns:
        The IDs that were made, and why the others were not. One that a stop left out is in neither.
    """
    made: list[str] = []
    failed: dict[str, str] = {}
    makes, model = step["makes"], step.get("model", "")
    for n, (one, most) in enumerate(each.items(), 1):
        if work.get("stop"):
            break
        work |= {"n": n, "now": one}
        limits = {"yes": True, "max_total": most, "engine": engine}
        try:
            p = load(root)
            if makes == "picture":
                rows = cast.draw(p, entries=[one], model=model, **limits)["characters"]
                if rows and (why := rows[0]["error"]):
                    raise OlfError(why)
            else:
                with at_work(p.root, [(one, makes)], alone=True) as mine:
                    if not mine:
                        raise OlfError("it is made in another window now")
                    new, ours = step.get("changes", {}).get(one), None
                    show, _, options = _take(p, one, makes, new, engine, model)
                    if new:  # the shot's file gets its new directions with the record of the take
                        run = attempts(p.root, f"{message}:{one}", engine)[0]
                        ours = {"operation": run, "proposal": message}
                        ours |= {key: new[key] for key in ("changes", "before")}
                    render(show, one, retake=ours, **options | limits)
            made.append(one)
        except Exception as exc:  # noqa: BLE001 - the next one can still be made
            failed[one] = str(exc) or type(exc).__name__
            log.warning("step: %s of %s was not made: %s", makes, one, exc)
    return made, failed


def approve(root: Path, given: list[str], by: str = "") -> tuple[list[str], list[str]]:
    """Approve takes as the director does on the page of a shot: the take is the chosen one, it is
    approved, and it goes in the film. ``by``: the agent that decides in the director's place.

    Returns:
        The takes that are approved now, and a sentence for each thing that the director may have to
        look at.
    """
    done: list[str] = []
    notes: list[str] = []
    for take in given:
        p = load(root)  # each write changes the files that the next one reads
        shot, _, name = take.rpartition("/")
        try:
            if (doc := p.of_kind("take").get(take)) is None:
                raise OlfError("the take is gone")
            # The choice goes first: when the second write fails, the shot is not approved.
            set_select(p, shot, **{str(doc.data.get("kind")): name})
            set_take(p, take, status="approved", renew=True, by=by)
            done.append(take)
            notes += join(p, take)
        except OlfError as exc:
            what = "is approved, but not in the film" if take in done else "is not approved"
            notes.append(f"{called(p, shot)} {what}: {exc}")
            log.warning("step: %s %s: %s", take, what, exc)
    log.info("step: approved %d of %d takes", len(done), len(given))
    return done, list(dict.fromkeys(notes))


def result(
    p: Project, makes: str, each: dict[str, float], made: list[str], failed: dict[str, str]
) -> str:
    """How the work of a step ended, in one or two sentences for the talk."""
    one, count = ONE[makes], len(made)
    cost = sum(each[key] for key in made)
    ready = f"{counted(count, one)} {'is' if count == 1 else 'are'} ready" if count else ""
    if count < len(each):
        ready = f"{count} of {counted(len(each), one)} {'is' if count == 1 else 'are'} ready"
    out = [f"{ready}{f', for {dollars(cost)}' if cost else ''}."]
    for why in dict.fromkeys(failed.values()):
        names = [called(p, key) for key in failed if failed[key] == why]
        out.append(f"No {one} of {listed(names)}: {_plain(why, p.root)}")
    return " ".join(out)


def following(p: Project, of: Collection[str] = ()) -> str:
    """What a show needs next, for its agent: the steps that ``offer``, ``ask`` and ``propose`` can
    offer.

    Args:
        p: The show.
        of: Only these parts of it, for a thread that brings them to their end. Else the parts
            that have such a thread are left to it.
    """
    mine = set(_inside(p, of or p.of_kind("episode")))
    draws = list(cast.next_ones(p))
    if of:
        shown = {one for shot in mine for one in uses(p, shot)}
        draws = [one for one in draws if one in shown or one in of]
    if draws:
        return f"offer the pictures of {', '.join(draws)} (vinci.olf_make)"
    taken = {} if of else _taken(p)
    mine -= set(_inside(p, taken))
    split = [] if of else _side_by_side(p, mine)
    if split:
        return (
            f"propose a thread for each of {', '.join(split)} (vinci.olf_propose), so that they go "
            "on at the same time"
        )
    for episode in sorted(p.of_kind("episode")):
        every = play_order(p, episode)
        shots = [shot for shot in every if shot in mine]
        where = [one for one in of if one.split("/")[0] == episode] or [episode]
        if not of and len(shots) < len(every):  # the scenes that no thread has
            where = list(dict.fromkeys(shot.rsplit("/", 1)[0] for shot in shots))
        if any(not takes(p, shot, "keyframe") for shot in shots):
            return f"offer the first pictures of the shots of {', '.join(where)} (vinci.olf_make)"
        drafts = [take for shot in shots if (take := _undecided(p, shot))]
        if drafts:
            return f"when they are good, ask for the approval of {', '.join(drafts)}"
        # Bug fixed (in 0.7.0, found in a test, 0 reports, COREPRODUC-1090): a thread about one shot
        # was told to offer its video for ever, because a shot by its own ID is made again.
        scenes = dict.fromkeys(shot.rsplit("/", 1)[0] for shot in shots)
        if set(_shots(p, "videos", list(scenes))) & mine:
            return f"offer the videos of {', '.join(where)} (vinci.olf_make)"
    left = [f"{key} to {thread}" for key, thread in taken.items()]
    return f"leave {', '.join(left)}: these threads bring them to the end" if left else ""


def _inside(p: Project, of: Collection[str]) -> list[str]:
    """The shots of these parts of a show: of an episode, of a scene, or named by their own ID."""
    shots = p.of_kind("shot")
    return [shot for shot in shots if any(f"{shot}/".startswith(f"{one}/") for one in of)]


def _taken(p: Project) -> dict[str, str]:
    """The parts that open threads bring to their end, each with its thread, while it needs that."""
    rows = threads(p.root, open_only=True)
    parts = {key: row["id"] for row in rows for key in row.get("of", ())}
    return {key: parts[key] for key in sorted(parts) if following(p, [key])}


def _side_by_side(p: Project, shots: Collection[str]) -> list[str]:
    """The parts that threads can make at the same time: the episodes that need pictures, or the
    scenes when it is one episode. None when one thread can make all of it."""
    bare = [shot for shot in shots if not takes(p, shot, "keyframe")]
    if len(bare) <= SMALL:
        return []
    for depth in (1, 2):
        parts = sorted({"/".join(shot.split("/")[:depth]) for shot in bare})
        if len(parts) > 1:
            return parts
    return []


def takes_words(p: Project, given: list[str]) -> str:
    """``6 pictures``, ``2 pictures and 1 video``: takes by their kind."""
    kinds = [ONE[str(p.docs[take].data.get("kind"))] for take in given]
    return listed([counted(kinds.count(kind), kind) for kind in dict.fromkeys(kinds)])


def dollars(amount: float) -> str:
    """``$0.08``, or ``$0.0016`` for less than a cent: the words of ``price`` in the Studio."""
    return f"${amount:.5f}".rstrip("0") if 0 < amount < 0.01 else f"${amount:.2f}"


def counted(count: int, one: str) -> str:
    """``3 pictures``, ``1 video``."""
    return f"{count} {one}{'' if count == 1 else 's'}"


def listed(names: list[str]) -> str:
    """``Mira, Jon and the lamp``."""
    return " and ".join(filter(None, [", ".join(names[:-1]), *names[-1:]]))


def called(p: Project, key: str) -> str:
    """An entry or a shot as the director knows it: ``Mira``, or ``Shot 03 of Low Tide``."""
    if key not in p.docs:
        return key
    if p.kind(key) != "shot":
        return entry_name(p, key)
    episode = key.split("/")[0]
    of = f" of {films.called(p, episode)}" if len(p.of_kind("episode")) > 1 else ""
    return f"Shot {play_order(p, episode).index(key) + 1:02d}{of}"


def _shots(p: Project, kind: str, ids: list[str]) -> list[str]:
    """The shots that a step makes, in play order: each one that ``ids`` names, and of a scene or an
    episode the ones that have none, or only old ones."""
    named = {one for one in ids if p.kind(one) == "shot"}
    out: list[str] = []
    for episode in sorted({one.split("/")[0] for one in ids}):
        places = [one for one in ids if one.split("/")[0] == episode and one not in named]
        order = play_order(p, episode)
        needs = {job["shot"] for job in jobs(p, episode, "stale") if job["kind"] == MAKES[kind]}
        if kind == "voices":
            needs |= {s for s in order if _speaks(p, s) and not usable_takes(p, s, "audio")}
        else:
            mode = {"pictures": "keyframes", "videos": "animate"}[kind]
            needs |= {job["shot"] for job in jobs(p, episode, mode) if job["kind"]}
        if kind == "videos":  # "animate" has only the shots that start from their picture
            needs |= {s for s in order if _no_picture(p, s) and not usable_takes(p, s, "video")}
        inside = {shot for shot in needs for place in places if shot.startswith(f"{place}/")}
        out += [shot for shot in order if shot in named or shot in inside]
    return out


def _no_picture(p: Project, shot: str) -> bool:
    """True when the video of a shot does not start from its picture. A broken one: the errors name
    it."""
    with suppress(OlfError):
        return not from_keyframe(resolve(p, shot))
    return False


def _speaks(p: Project, shot: str) -> bool:
    """True when somebody speaks in a shot. A broken one says nothing: the errors name it."""
    with suppress(OlfError):
        return bool(resolve(p, shot).get("dialogue"))
    return False


def _not_yet(p: Project, shot: str, makes: str) -> str:
    """Why a video of a shot has to wait, or "". A render with no approved picture would draw, and
    charge for, a new one."""
    if makes != "video" or not from_keyframe(view := resolve(p, shot)):
        return ""
    chosen = f"{shot}/{(view.get('select') or {}).get('keyframe')}"
    if chosen in p.docs and p.docs[chosen].data.get("status") == "approved":
        old = "its picture does not fit the words of now: offer a new picture first"
        return old if stale(p, chosen) else ""
    has = "its picture is not approved: ask for that first, with vinci.olf_approve"
    return has if usable_takes(p, shot, "keyframe") else "it has no picture: offer that first"


def _all_there(p: Project, kind: str, ids: list[str]) -> str:
    """Why a scene or an episode has nothing for a step."""
    waits = [
        shot
        for shot in {shot for one in ids for shot in play_order(p, one.split("/")[0])}
        if any(shot.startswith(f"{one}/") for one in ids) and _not_yet(p, shot, MAKES[kind])
    ]
    if waits:
        return f"no picture of {', '.join(sorted(waits)[:5])} is approved (vinci.olf_approve)"
    return f"each shot has its {ONE[MAKES[kind]]}: name a shot by its ID to make another one"


def _undecided(p: Project, shot: str) -> str:
    """The take of a shot that waits for the director's approval, or "": its newest video, else its
    newest picture, when it is not old and no other good one is approved or chosen
    (``undecidedTake`` in lib/shows.ts)."""
    chosen = (p.docs[shot].data.get("select") or {}).values()
    with suppress(OlfError):  # a broken shot: the errors name it
        for kind in ("video", "keyframe"):
            rows = [take for take in usable_takes(p, shot, kind) if not stale(p, take)]
            done = {take for take in rows if p.docs[take].data.get("status") == "approved"}
            good = done | {take for take in rows if take.rsplit("/", 1)[1] in chosen}
            if rows:
                return "" if rows[-1] in done or good - {rows[-1]} else rows[-1]
    return ""


def _now(p: Project, one: str, makes: str) -> str:
    """The picture of an entry, or the last take of a shot, at the time of an offer; "" for none."""
    if makes == "picture":
        return first_picture(one, p.docs[one].data)
    return next(reversed(takes(p, one, makes)), "")


def _plain(why: str, root: Path) -> str:
    """An error for a message in the show, which can go to other people: with no path of this
    computer, and without the ID of the run."""
    if "awaiting_approval" in why:
        return "it is over a spend limit. Approve or cancel it on the Cost page."
    text = re.sub(r"^run \S+ is \w+: ", "", why).replace(str(root), "the show")
    text = " ".join(text.replace(str(Path.home()), "~").split())[:MOST_WORDS].rstrip(".")
    return f"{text}."

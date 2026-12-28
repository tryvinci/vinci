"""The next step of a show, as an agent offers it in its thread: make pictures, videos or voices, or
approve takes.

It takes the place of the one button of a plan (COREPRODUC-1044): the person talks with the agent,
the agent says what comes next, and the person answers with a press in the talk. An offer is a
proposal of the agent's message (``proposal.STEPS``). What was made is never stored: the takes and
the entries say it (``proposal.add_state``).

``offer`` and ``ask`` are the agent's half: they write that message and spend nothing. ``make`` and
``approve`` are the director's half: no tool calls them. The daemon calls them after a press, and
``make`` for a step that costs nothing or fits in the budget that the director set.
"""

from __future__ import annotations

import logging
import re
from contextlib import suppress
from pathlib import Path
from typing import Any

from vinci_olf import cast
from vinci_olf.batch import jobs
from vinci_olf.cut import join, play_order, takes, usable_takes
from vinci_olf.edit import set_select, set_take
from vinci_olf.project import OlfError, Project, first_picture, load
from vinci_olf.proposal import STEPS
from vinci_olf.render import at_work, render
from vinci_olf.resolve import from_keyframe, resolve, stale
from vinci_olf.threads import post, threads
from vinci_olf.world import KINDS as ENTRIES
from vinci_olf.world import entry_name

log = logging.getLogger(__name__)
MAKES = {"pictures": "keyframe", "videos": "video", "voices": "audio"}  # what an agent can offer
ONE = {"picture": "picture", "keyframe": "picture", "video": "video", "audio": "voice"}
MOST_WORDS = 300  # characters of why one was not made


def offer(
    p: Project,
    *,
    kind: Any,
    of: Any,
    text: Any,
    by: dict[str, str],
    thread: str,
    engine: Any,
    reopen: bool = True,
) -> dict[str, Any]:
    """Offer the director to make something (``vinci.olf_make``). Nothing runs.

    Args:
        p: The show.
        kind: ``pictures``, ``videos`` or ``voices``.
        of: The IDs of what to make: characters, places and things (their picture), or shots,
            scenes and episodes. A scene or an episode is each of its shots that has none, or only
            old ones. A shot by its own ID is made again too.
        text: What the agent says to the director.
        by, thread, reopen: As ``threads.post`` takes them.
        engine: The runtime, for the price.

    Returns:
        ``post``'s answer with ``price`` (``price``), and ``cannot``: why some are not in the step.

    Raises:
        OlfError: What the agent has to change. No message is written then.
    """
    if kind not in MAKES:
        raise OlfError(f"kind must be one of {', '.join(MAKES)}")
    if not isinstance(of, list) or not of:
        raise OlfError('of: give the IDs of what to make, for example ["char/mira"] or ["e01"]')
    ids = list(dict.fromkeys(str(one) for one in of))
    known = (*ENTRIES, "shot", "scene", "episode")
    if wrong := [one for one in ids if one not in p.docs or p.kind(one) not in known]:
        raise OlfError(f"no {wrong[0][:60]} in this show: give the IDs that vinci.olf_plan shows")
    world = [one for one in ids if p.kind(one) in ENTRIES]
    if world and (kind != "pictures" or len(world) < len(ids)):
        raise OlfError(
            "a step makes pictures of characters, places and things, or it makes shots: not both. "
            "Offer the characters and things first, and the shots after that"
        )
    makes = "picture" if world else MAKES[kind]
    cannot: dict[str, str] = {}
    if world:
        asked = [one for one in world if cast.wants(p, one)]
        has = "it has its picture: for another look, use vinci.olf_recast"
        cannot |= {one: has for one in world if one not in asked}
    else:
        asked = _shots(p, kind, ids)
        cannot |= {shot: why for shot in asked if (why := _not_yet(p, shot, makes))}
    now = {one: _now(p, one, makes) for one in asked if one not in cannot}
    costs = price(p, makes, list(now), engine)
    if not costs["connect"]:  # else the director adds a model, and then all of it can be made
        cannot |= costs["cannot"]
        now = {one: was for one, was in now.items() if one not in cannot}
    if not now:
        reasons = "; ".join(f"{one}: {why}" for one, why in list(cannot.items())[:5])
        raise OlfError(f"nothing to make: {reasons or _all_there(p, kind, ids)}")
    log.info("step in %s: %d %s offered, $%.2f", thread, len(now), kind, costs["total"])
    row = {"kind": "make", "makes": makes, "of": now}
    sent = post(p, by=by, thread=thread, text=text, proposal=row, reopen=reopen)
    return sent | {"price": costs, "cannot": cannot}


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
    if step["state"] != "open" or not step["current"]:
        error = OlfError("this step is answered already, or a newer one is there")
        error.status = 409
        raise error
    return dict(step)


def price(p: Project, makes: str, left: list[str], engine: Any) -> dict[str, Any]:
    """What it costs to make these entries or shots of an offer (``makes``). Nothing runs.

    Returns:
        ``plan``: a row for each model (``node``, ``model``, ``amount``, ``count``). ``total``,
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
        for model in dict.fromkeys(row["model"] for row in rows):
            line = {"node": f"{ONE[makes]}s", "model": model, "amount": 0.0, "count": 0}
            line = plan.setdefault(model, line)
            line["amount"] += sum(row["amount"] for row in rows if row["model"] == model)
            line["count"] += 1

    if makes == "picture":
        cannot = {one: "its picture fits its words now" for one in left if not cast.wants(p, one)}
        for row in cast.draw(p, engine=engine, entries=left, dry_run=True)["characters"]:
            if row["error"]:
                cannot[row["character"]] = row["error"]
                continue
            add(row["character"], row["amount"], [row])
            unpriced |= {row["model"]} if row["unpriced"] else set()
    else:
        for shot in left:
            try:
                got = render(p, shot, kind=makes, dry_run=True, engine=engine)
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
    root: Path, makes: str, each: dict[str, float], work: dict[str, Any], engine: Any
) -> tuple[list[str], dict[str, str]]:
    """Make the entries or shots of an offer, one after the other, in the show as it is then.

    Args:
        root: The show.
        makes: ``makes`` of the offer.
        each: What to make, with the most that each one may cost (``price``).
        work: How far it is, for the page: this writes ``n`` and ``now``. With ``stop`` in it, the
            one in work is the last one.
        engine: The runtime.

    Returns:
        The IDs that were made, and why the others were not. One that a stop left out is in neither.
    """
    made: list[str] = []
    failed: dict[str, str] = {}
    for n, (one, most) in enumerate(each.items(), 1):
        if work.get("stop"):
            break
        work |= {"n": n, "now": one}
        limits = {"yes": True, "max_total": most, "engine": engine}
        try:
            p = load(root)
            if makes == "picture":
                rows = cast.draw(p, entries=[one], **limits)["characters"]
                if rows and (why := rows[0]["error"]):
                    raise OlfError(why)
            else:
                with at_work(p.root, [(one, makes)], alone=True) as mine:
                    if not mine:
                        raise OlfError("it is made in another window now")
                    render(p, one, kind=makes, **limits)
            made.append(one)
        except Exception as exc:  # noqa: BLE001 - the next one can still be made
            failed[one] = str(exc) or type(exc).__name__
            log.warning("step: %s of %s was not made: %s", makes, one, exc)
    return made, failed


def approve(root: Path, given: list[str]) -> tuple[list[str], list[str]]:
    """Approve takes as the director does on the page of a shot: the take is the chosen one, it is
    approved, and it goes in the film.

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
            set_take(p, take, status="approved", renew=True)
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


def following(p: Project) -> str:
    """What a show needs next, for its agent: the steps that ``offer`` and ``ask`` can offer."""
    draws = list(cast.next_ones(p))
    if draws:
        return f"offer the pictures of {', '.join(draws)} (vinci.olf_make)"
    for episode in sorted(p.of_kind("episode")):
        shots = play_order(p, episode)
        if any(not takes(p, shot, "keyframe") for shot in shots):
            return f"offer the first pictures of the shots of {episode} (vinci.olf_make)"
        drafts = [take for shot in shots if (take := _undecided(p, shot))]
        if drafts:
            return f"when they are good, ask for the approval of {', '.join(drafts)}"
        if _shots(p, "videos", [episode]):
            return f"offer the videos of {episode} (vinci.olf_make)"
    return ""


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
    more = len(p.of_kind("episode")) > 1
    title = str(p.docs[episode].data.get("title") or episode)
    return f"Shot {play_order(p, episode).index(key) + 1:02d}{f' of {title}' if more else ''}"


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
        inside = {shot for shot in needs for place in places if shot.startswith(f"{place}/")}
        out += [shot for shot in order if shot in named or shot in inside]
    return out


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

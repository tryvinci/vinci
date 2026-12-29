"""Another look for a character, a location, a prop or the style: an agent proposes the changed
bible entry, and the director confirms the new takes of the shots that use it (COREPRODUC-912).

``try_entry`` is the agent's half (``vinci.olf_recast``): it writes one message and spends
nothing. ``confirm`` (``POST /olf/recast``), ``use`` (``POST /olf/recast/use``) and
``put_back`` (``POST /olf/recast/back``) are the director's half: no tool calls them.

A look that no take shows yet has no ``shots`` (COREPRODUC-1040): the director draws its new
picture and looks at it, and ``use`` gives the entry the new words and the new picture, for $0. Bug
fixed (in each version with ``vinci.olf_recast``, found in a real test on 2026-12-28, 0 reports):
the tool refused such a proposal. So before the first pictures, an agent could not propose another
look of a person whose picture the director had given.

When the entry's file changes. Its shots render from memory, one after another. The file gets the
new words, and the new reference pictures, with the record of the **first** new take
(``write_entry``, from ``render._record_takes``). So a confirm that is refused, or that makes no
take, leaves every file as it was; and each new take is fresh from its first second. At the end of
the job would be too late: a job that stops in the middle would leave paid takes that show as
stale. Each shot without a new take shows as stale from then on, which is true: it has the old look.

When the director changes the same words during the job, those words stay. The render that runs then
is kept as a draft that shows as stale, and no more shots start.
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import math
import os
import re
import tempfile
from dataclasses import replace
from pathlib import Path
from typing import Any

from vinci_olf.api import file_of
from vinci_olf.cut import play_order, revision_of, takes
from vinci_olf.edit import _save, set_takes, take_problem
from vinci_olf.marks import MAX_NAME, MAX_TEXT, _words
from vinci_olf.project import ASSET_REF, Doc, OlfError, Project, _plain, first_picture, load
from vinci_olf.proposal import (
    CONFIRMING,
    ENTRY_FIELDS,
    _run_state,
    entry_job,
    entry_operation,
    entry_says,
    shot_plays,
    tried,
)
from vinci_olf.render import (
    _RECORDING,
    EXT,
    _lock_entry,
    _stage,
    at_work,
    plan_render,
    references,
    render,
    run_one,
    take_license,
)
from vinci_olf.resolve import from_keyframe, inputs_hash, resolve
from vinci_olf.retake import _LOCK, _plan, _start_from, offer_of
from vinci_olf.threads import post
from vinci_olf.validate import validate

log = logging.getLogger(__name__)
KINDS = ("character", "location", "prop", "style")
_JOBS: set[str] = set()  # the shows whose entry renders now: one at a time for each show


def try_entry(
    p: Project,
    *,
    engine: Any,
    entry: Any = "",
    changes: Any = None,
    keep_pictures: Any = False,
    propose: Any = False,
    text: Any = "",
    thread: Any = "",
    agent: Any = "",
    reopen: bool = True,
) -> dict[str, Any]:
    """Look at a bible entry and what uses it, price a change of it, or propose that change.

    Args:
        p: The show.
        engine: The runtime, for the prices. Nothing runs.
        entry: A character, location or prop by its ID, or ``style``.
        changes: The new words by field (``_checked``).
        keep_pictures: Do not draw the entry's reference pictures again.
        propose: Post the change in ``thread``, for the director to confirm.
        text: What the proposal says to the director.
        thread: The thread of the director's note.
        agent: The agent's name, as the Studio shows it.
        reopen: See ``threads.post``.

    Returns:
        ``entry``, ``kind``, ``name``, ``fields`` (the words that can change), ``pictures`` (the
        reference pictures by their place in the entry) and ``used_by`` (each shot, in every
        episode, with ``clips``: how often the film plays it). With ``changes``: ``changes`` and
        ``before``, ``pictures`` (the ones to draw again), ``shots`` (what each affected shot
        renders, as ``confirm`` gives it) and ``price``. A proposal adds ``thread``, ``id`` and
        ``proposal``.

    Raises:
        OlfError: No such entry or field, a value the show cannot have, or nothing to propose.
            Nothing is written then.
    """
    entry = _words(entry, MAX_TEXT, "entry")
    kind = p.kind(entry)
    if kind not in KINDS or entry not in p.docs:
        every = ", ".join(sorted(key for key in p.docs if p.kind(key) in KINDS))
        raise OlfError(f"give entry, one of: {every}")
    doc = p.docs[entry]
    fields = _fields(doc.data)
    views = _views(p)
    out: dict[str, Any] = {"entry": entry, "kind": kind, "name": str(doc.data.get("name") or entry)}
    if changes is None:
        if propose is True:
            raise OlfError("a proposal needs changes: the new words of the entry")
        order = [one for episode in sorted(p.of_kind("episode")) for one in play_order(p, episode)]
        away = _unresolved(p, entry, views)
        users = [
            one for one in order if one in away or (one in views and _in_picture(views[one], entry))
        ]
        out |= {"fields": fields, "pictures": _shown(p, entry, _pictures(doc.data))}
        out["used_by"] = [{"shot": shot, "clips": len(_plays(p, shot))} for shot in users]
        log.info("entry proposal: looked at %s, %d shots", entry, len(users))
        return out
    after = _checked(entry, fields, changes)
    before = entry_says(doc.data, after)
    asked = after
    after = {key: value for key, value in after.items() if value != before[key]}
    # The words of now still change a picture that a person gave, or that shows other words.
    same = not after and keep_pictures is not True and not _shows_words(p, entry)
    after = asked if same else after
    before = {key: before[key] for key in after}
    if not after:
        raise OlfError(f"these changes change nothing: {entry} has these words now")
    if lost := _lost(p, _unresolved(p, entry, views)):
        raise OlfError(
            f"the picture of {' and '.join(lost)} is lost, and shots with {entry} need it: first "
            "get it back with vinci.olf_world (do find), or ask the director for a picture"
        )
    new = _with(p, entry, after)
    _no_new_error(p, new)
    write_words(doc, after, dry_run=True)  # the file can take it: no surprise after the payment
    affected = _affected(views, _views(new))
    if same:
        affected = {shot: view for shot, view in views.items() if _in_picture(view, entry)}
    pictures = [] if keep_pictures is True else _old_look(p, entry, views, affected, after)
    if same and not pictures:
        raise OlfError(
            f"these changes change nothing: {entry} has these words, and no picture of its own to "
            "draw again. The director draws the first one on the page"
        )
    offer: dict[str, Any] = {"kind": "entry", "entry": entry, "changes": after, "before": before}
    offer |= {"pictures": pictures} if pictures else {}
    plan, _ = _price(p, offer | {"id": "", "renders": []}, engine, {})
    offer["shots"] = [row["shot"] for row in plan["shots"] if row["kind"]]
    out |= {"changes": after, "before": before, "pictures": _shown(p, entry, pictures)}
    keys = ("shot", "kind", "clips", "total", "error", "notes")
    out["shots"] = [{key: row[key] for key in keys} for row in plan["shots"]]
    out["price"] = {"total": plan["total"], "unpriced": plan["unpriced"]}
    if propose is True:
        words, thread = str(text or "").strip(), _words(thread, MAX_TEXT, "thread")
        if not words or not thread:
            raise OlfError("a proposal needs thread, and text that says what changes and why")
        done = post(
            p,
            by={"role": "agent", "name": _words(agent, MAX_NAME, "agent") or "Agent"},
            thread=thread,
            text=words,
            proposal=offer,
            reopen=reopen,
        )
        message = done["message"]
        out |= {"thread": done["thread"], "id": message["id"], "proposal": message["proposal"]}
    did = "proposed" if "proposal" in out else "tried"
    log.info("entry proposal: %s %s of %s, %d shots", did, sorted(after), entry, len(affected))
    return out


def confirm(
    p: Project,
    thread: str,
    message: str,
    *,
    engine: Any,
    shots: list[str] | None = None,
    attempt: int | None = None,
    model: str | None = None,
    keyframe_model: str | None = None,
    pictures: bool = False,
    max_total: float | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """The director's word on a proposed entry: each shot and its price, or the renders.

    There are two steps (COREPRODUC-1024): ``pictures`` draws only the entry's reference pictures,
    and the show stays as it is. The next confirm renders the shots with those pictures: the
    runtime gives them again for $0.

    New takes are drafts. No cut changes and nothing is approved: ``use`` puts them in the film.

    Args:
        p: The show.
        thread: The thread.
        message: The message with the proposal.
        engine: The runtime that renders.
        shots: The shots to render. None: all that have no new take. The others show as stale.
        attempt: ``attempt`` of the dry run. One attempt renders once: when it is not the next one
            any more, this answers with the state only.
        model: The director's model for the videos. Default: the one of each shot's take now.
        keyframe_model: The same, for the first pictures and the reference pictures.
        pictures: Draw the reference pictures, and stop there.
        max_total: The price that the director saw (``total`` of the dry run).
        dry_run: Only the price. Nothing runs or is written.

    Returns:
        ``proposal`` with its state now (``proposal._entry_state``). A dry run adds ``shots`` (a
        row for each affected shot, see ``_row``), ``pictures`` (the reference pictures to draw),
        ``chosen`` and ``left`` (shots that render, and shots that will show as stale), ``total``,
        ``unpriced`` and ``attempt``.

    Raises:
        OlfError: No such proposal, one that does not fit the show now (``status`` 409), or the
            price. Nothing ran then. A render that fails does not raise: ``proposal`` says why.
    """
    root = str(p.root)
    with _LOCK:
        offer = offer_of(p, thread, message, engine, "entry")
        n, runs, _ = tried(p.root, message, engine)
        if offer["state"] == "rendering" or not (dry_run or attempt in (None, n)):
            log.info("entry proposal %s: %s already", message, offer["state"])
            return {"proposal": offer}
        why = ""
        if not offer["current"]:
            why = "A newer change of this entry is proposed in this thread: use that one"
        elif offer["state"] == "stale" or offer["entry"] not in p.docs:
            why = f"{offer['entry']} changed after this proposal: ask for a new one"
        elif not dry_run and root in _JOBS:
            why = "Another new look renders now: confirm this one when it is done"
        if why:
            raise _conflict(why)
        if not dry_run:
            CONFIRMING.add((root, message))  # from here a second press sees "rendering"
            _JOBS.add(root)
    try:
        job = offer | {"id": message}
        plan, limits = _price(p, job, engine, runs, shots, model, keyframe_model)
        if pictures:  # the first step: no shot, and the price of the pictures only
            rows = plan["pictures"]
            plan |= {"chosen": [], "total": sum(row["amount"] for row in rows)}
            plan["unpriced"] = sorted({row["model"] for row in rows if row["unpriced"]})
        if dry_run:
            return {"proposal": offer} | plan | {"attempt": n}
        if max_total is None or attempt is None:
            raise OlfError("send max_total and attempt: the price that you saw in the dry run")
        if pictures and not plan["pictures"]:
            raise OlfError("this look has no picture to draw: render the shots")
        if not pictures and not plan["chosen"]:
            raise OlfError("choose at least one shot to render")
        if plan["unpriced"]:
            raise OlfError(
                f"{', '.join(plan['unpriced'])} has no flat price, so there is no price to "
                "confirm. Pick another model"
            )
        if plan["total"] > max_total + 1e-9:
            raise OlfError(
                f"the price changed: these renders cost ${plan['total']:.2f}, more than the "
                f"${max_total:.2f} you confirmed. Check the price again"
            )
        log.info(
            "entry proposal %s: attempt %d renders %d pictures and %s at $%.2f",
            message,
            n,
            len(plan["pictures"]),
            plan["chosen"],
            plan["total"],
        )
        steps = [row["path"] for row in plan["pictures"]] + plan["chosen"]
        with at_work(p.root, [(one, limits[one]["options"]["kind"]) for one in plan["chosen"]]):
            _run(p, job, engine, n, steps, limits)
    finally:
        if not dry_run:
            with _LOCK:
                CONFIRMING.discard((root, message))
                _JOBS.discard(root)
    return {"proposal": offer_of(p, thread, message, engine, "entry")}


def use(
    p: Project,
    thread: str,
    message: str,
    *,
    engine: Any,
    revisions: dict[str, str],
    shots: list[str] | None = None,
    undo: bool = False,
) -> dict[str, Any]:
    """Put the new takes of a proposed entry in the film, or take exactly that change back.

    Only the take of a clip changes, in one write for each episode: its place, trim, transition,
    sound and grade stay. A shot whose new take does not fit one of its clips keeps its take.
    The entry keeps the new look after ``undo`` (``put_back``). When it has the old one again, the
    first new take in the film brings the new one back: the take would show as stale without it.
    With no clip to change, ``put_back`` brings it back too.

    Args:
        p: The show.
        thread: The thread.
        message: The message with the proposal.
        engine: The runtime: the run of a shot keeps which takes the clips had (``was``).
        revisions: The revision of the cut of each episode, as the caller saw it.
        shots: Only these shots. None: each shot that can change.
        undo: Give the clips the takes back that they had before. A look with no shots: ``_give``,
            and ``undo`` is ``put_back``.

    Returns:
        ``proposal`` with its state now, ``changed`` (the shots) and ``left``: ``{"shot", "why"}``
        of each shot that stays as it was.

    Raises:
        OlfError: No shot can change, or a cut is not the one the caller saw (``status`` 409).
            Nothing is written then.
    """
    with _LOCK:
        offer = offer_of(p, thread, message, engine, "entry")
        runs = tried(p.root, message, engine)[1]
        if not offer["shots"]:
            if undo:
                _put_back(p, offer)
            else:
                _give(p, offer, runs, engine)
            now = offer_of(p, thread, message, engine, "entry")
            return {"proposal": now, "changed": [], "left": []}
        state = "in_film" if undo else "ready"
        rows = [row for row in offer["renders"] if row["state"] == state and row["clips"]]
        rows = [row for row in rows if shots is None or row["shot"] in shots]
        if not rows:
            raise OlfError("no clip plays a new take of this" if undo else "no new take to use")
        cuts = {row["shot"].split("/")[0]: list[dict[str, Any]]() for row in rows}
        for episode in cuts:
            cuts[episode] = p.docs[episode].data.get("cut") or []
            if revisions.get(episode) != revision_of(cuts[episode]):
                raise _conflict(
                    "The cut changed after you opened it. Look at the new cut, then try again"
                )
        picks: dict[str, dict[int, str]] = {episode: {} for episode in cuts}
        changed, left = [], []
        for row in rows:
            episode, new = row["shot"].split("/")[0], row["new_take"]
            places = shot_plays(cuts[episode], new)
            olf = (runs.get(row["shot"]) or {}).get("olf") or {}
            want: list[str] = (olf.get("was") or []) if undo else [new] * len(places)
            why = ""
            if len(want) != len(places) or not set(want) <= set(p.docs):
                why = "Vinci does not know its take from before: pick it on the Cut page"
            for place, take in zip(places, want, strict=False):
                why = why or take_problem(p, dict(cuts[episode][place]), take)
            if why:
                left.append({"shot": row["shot"], "why": why})
                continue
            changed.append(row["shot"])
            picks[episode] |= dict(zip(places, want, strict=True))
            if not undo and olf:  # before the cut changes: a stop between the two loses nothing
                olf["was"] = [str(cuts[episode][place]["take"]) for place in places]
                run = runs[row["shot"]] or {}
                engine.store.put_run(str(run["id"]), run, run["state"])
        if changed and not undo and offer["worn"] == "old":
            _wear(p, offer, "new")
        for episode, clips in picks.items():
            if clips:
                set_takes(p, episode, clips)
    log.info("entry proposal %s: undo=%s %s, left %s", message, undo, changed, left)
    now = offer_of(p, thread, message, engine, "entry")
    return {"proposal": now, "changed": changed, "left": left}


def put_back(
    p: Project, thread: str, message: str, *, engine: Any, look: str = "old"
) -> dict[str, Any]:
    """Give an entry the words and pictures back that it had before a proposed look, for $0
    (COREPRODUC-1040), or with ``look="new"`` the proposed ones again after that. The takes made
    with that look are fresh again, and the ones with the other look show as stale. The film does
    not change, and no file goes.

    Bugs fixed before release (first occurrence each, found in two reviews, 0 reports): after
    **Undo all** the entry kept the new look with no word about it, and the way back was a new
    picture and new takes. Then only ``use`` brought the new look again. It needs a clip that can
    play a new take, so with first pictures only, the paid takes stayed stale for good.

    Returns:
        ``proposal`` with its state now. An entry that has this look stays as it is.

    Raises:
        OlfError: The entry changed since, a picture of this look is gone, no take shows the new
            look yet, or a look renders now (409). Nothing is written then.
    """
    with _LOCK:
        _put_back(p, offer_of(p, thread, message, engine, "entry"), look)
    return {"proposal": offer_of(p, thread, message, engine, "entry")}


def _put_back(p: Project, offer: dict[str, Any], look: str = "old") -> None:
    """The write of ``put_back``. The caller has ``_LOCK``."""
    if offer["worn"] == look:
        return  # a second press, or another window
    if offer["state"] == "rendering" or str(p.root) in _JOBS:
        raise _conflict("A new look renders now: try again when it is done")
    if not offer["worn"]:
        raise _conflict(f"{offer['entry']} changed after this look. Look at it again")
    if look == "new" and not any(row["new_take"] for row in offer["renders"]):
        raise _conflict("No take shows this look yet: draw it, and use it")
    _wear(p, offer, look)


def _give(p: Project, offer: dict[str, Any], runs: dict[str, Any], engine: Any) -> None:
    """Give an entry the look of a proposal that no take showed: its words, and the picture that the
    director drew and looked at. A second press changes nothing.

    A take can come between the proposal and this press. It stays, and it shows as stale: it has the
    old look.

    Raises:
        OlfError: It renders, its picture is not drawn, or the entry or the proposal is another one
            now (409). Nothing is written then.
    """
    entry, state = offer["entry"], offer["state"]
    if state == "used":
        return
    if state == "stale":
        raise _conflict(f"{entry} changed after this proposal: ask for a new one")
    if not offer["current"]:
        raise _conflict("A newer change of this entry is proposed in this thread: use that one")
    if state in ("rendering", "failed") or (state == "open" and offer.get("pictures")):
        raise _conflict("Draw the new picture first, and look at it")
    ours: dict[str, Any] = {key: offer[key] for key in ("entry", "changes", "before")}
    ours["pictures"], blobs = {}, {}
    for one in offer["drawn"]:
        new = one["asset"]
        old = f"asset/{entry_job(runs[one['path']])['old']}"
        ours["pictures"][one["path"]] = {"old": old, "new": new}
        blobs[new] = engine.cas.get(new)
    with _RECORDING:
        now = load(p.root, hashes=p.known)
        if not _fits(now, ours):
            raise _conflict(f"{entry} changed now: look at it again")
        write_entry(now, ours, blobs)


def _wear(p: Project, offer: dict[str, Any], look: str) -> None:
    """Write the ``old`` or the ``new`` look of a proposal in its entry: the words and the pictures.

    Raises:
        OlfError: A picture of that look is gone (409).
    """
    entry, old = offer["entry"], look == "old"
    with _RECORDING:
        doc = load(p.root, hashes=p.known).docs[entry]
        values = dict(offer["before"] if old else offer["changes"])
        for one in offer["drawn"]:
            if not (file := one["old" if old else "file"]):
                raise _conflict(f"A picture of the {look} look is gone, so {entry} stays as it is")
            values[one["path"]] = Path(os.path.relpath(p.root / file, doc.path.parent)).as_posix()
        write_words(doc, values)
    log.info("entry proposal: %s has its %s look: %s", entry, look, sorted(values))


def write_entry(p: Project, ours: dict[str, Any], blobs: dict[str, bytes]) -> None:
    """Put the new words and pictures of an entry in the bible, once. ``render`` calls this when it
    writes the first new take, so that take is fresh.

    An old picture stays in the show beside the new one. An entry that the director changed during
    the render, or deleted, stays as it is: the new take is kept, and it shows as stale.
    """
    entry, changes = ours["entry"], ours["changes"]
    if not _fits(p, ours):
        log.warning("entry proposal: %s changed during the render, its words stay", entry)
        return
    doc = p.docs[entry]
    rows = ours["pictures"].items()
    has = all(_asset(p, entry, path) == f"asset/{row['new']}" for path, row in rows)
    if entry_says(doc.data, changes) == changes and has:
        return
    values, lock = dict(changes), {}
    for path, row in ours["pictures"].items():
        blob = blobs[row["new"]]
        old = p.root / str(file_of(p, row["old"]))
        target, mime = _beside(p, old, blob)
        values[path] = Path(os.path.relpath(target, doc.path.parent)).as_posix()
        uri = p.rel(target)
        lock[f"asset/{row['new']}"] = _lock_entry(
            uri, row["new"], mime, "generated", take_license(p)
        )
    write_words(doc, values)
    p.add_to_lock(lock)
    log.info("entry proposal: %s has its new look: %s", entry, sorted(values))


def write_words(doc: Doc, values: dict[str, Any], dry_run: bool = False) -> dict[str, Any]:
    """Write other values in an entry's file.

    Args:
        doc: The entry.
        values: The values by field.
        dry_run: Only check that the file can take them.

    Returns:
        What the file says with them.

    Raises:
        OlfError: The file cannot take them. Nothing is written.
    """
    want = _set(doc.data, values)
    text = entry_text(doc.path.read_text(encoding="utf-8"), values)
    lines = text.splitlines(keepends=True)
    _save(doc.path, lines, lambda data: _plain(data) == want, dry_run)  # a date is text in ``want``
    return want


def entry_text(text: str, values: dict[str, Any]) -> str:
    """The text of an entry's file with other values. Each other byte stays, also the comments. A
    field that it does not have comes after the last one of its group, and None takes one out.

    Raises:
        OlfError: The file has no place for a field.
    """
    from ruamel.yaml import YAML

    top = YAML(typ="rt", pure=True).compose(text)
    spans = []
    for key, value in values.items():
        node, start, space, group, at = top, 0, "", None, None
        for step in key.split("."):
            group = node
            if node is not None and node.id == "sequence" and step.isdigit():
                node = node.value[int(step)] if int(step) < len(node.value) else None
                start, space = (node.start_mark.index if node else 0), ""
                continue
            pairs = node.value if node is not None and node.id == "mapping" else []
            at, node = next((pair for pair in pairs if pair[0].value == step), (None, None))
            start, space = (text.index(":", at.end_mark.index) + 1 if at else 0), " "
        if value is None:
            if at is not None and node is not None and group is not None:
                spans.append((*_without(text, group, at, node), ""))
            continue
        words = json.dumps(value, ensure_ascii=False)
        if node is not None:
            end = start + len(text[start : node.end_mark.index].rstrip())
            spans.append((start, end, space + words))
            continue
        if group is None or group.id != "mapping" or not group.value:
            raise OlfError(f"the entry has no place for {key}")
        name, (before, last) = key.rpartition(".")[2], group.value[-1]
        while not group.flow_style and last.id != "scalar" and not last.flow_style and last.value:
            before, last = last.value[-1] if last.id == "mapping" else (last, last.value[-1])
        if last.start_mark.index == last.end_mark.index:  # no value: its place is the next field
            last = before
        start = last.start_mark.index
        end = start + len(text[start : last.end_mark.index].rstrip())
        if group.flow_style:
            spans.append((end, end, f", {json.dumps(name)}: {words}"))
            continue
        end = text.find("\n", end) if "\n" in text[end:] else len(text)  # after a comment there
        spans.append((end, end, f"\n{' ' * group.value[0][0].start_mark.column}{name}: {words}"))
    for start, end, new in sorted(spans, reverse=True):
        text = text[:start] + new + text[end:]
    return text


def _without(text: str, group: Any, key: Any, value: Any) -> tuple[int, int]:
    """The place of one field in the text of an entry, with its line, or with its comma."""
    start = key.start_mark.index
    end = start + len(text[start : value.end_mark.index].rstrip())
    if not group.flow_style:
        after = text.find("\n", end)
        return text.rfind("\n", 0, start) + 1, len(text) if after < 0 else after + 1
    if comma := re.match(r"\s*,\s*", text[end:]):
        return start, end + comma.end()
    return len(text[:start].rstrip().removesuffix(",")), end


def _run(
    p: Project,
    offer: dict[str, Any],
    engine: Any,
    n: int,
    steps: list[str],
    limits: dict[str, dict[str, Any]],
) -> None:
    """Draw the pictures and render the shots of one confirm, one after another.

    Each step is a run of its own with an ID that the message, the attempt and its place give. So a
    step runs once, and a restart finds each one. The first run also holds the list of the steps,
    and why some of them have no run.

    Raises:
        OlfError: The first step did not start: nothing ran.
    """
    ours = {"proposal": offer["id"], "pictures": {}}
    ours |= {key: offer[key] for key in ("entry", "changes", "before")}
    held: dict[str, str] = {}
    first = engine._stable_run_id(entry_operation(p.root, offer["id"], n, 0))
    stop = ""  # why the steps after this one do not start
    with tempfile.TemporaryDirectory(prefix="olf-recast-") as tmp:
        for place, step in enumerate(steps):
            if not stop and place:  # each step sees the show as it is now
                p = load(p.root, hashes=p.known)
                stop = "" if _fits(p, ours) else "The entry changed during the render."
            if stop:
                held[step] = stop
                continue
            operation = entry_operation(p.root, offer["id"], n, place)
            mine = ours | {"operation": operation} | ({} if place else {"steps": steps})
            error = ""
            try:
                if "/" in step:
                    files = {row["new"]: Path(tmp, row["new"]) for row in ours["pictures"].values()}
                    looks = {path: f"asset/{row['new']}" for path, row in ours["pictures"].items()}
                    new = _with(p, offer["entry"], offer["changes"] | looks, files)
                    limit = limits[step]
                    if limit["redraw"]:
                        _start_from(new, step, None)
                    opts = {"yes": True, "max_total": limit["total"], "retake": mine}
                    render(new, step, **opts, **limit["options"])
                else:
                    was = _asset(p, offer["entry"], step)
                    # The file too: the lock file does not know each picture of a place or a thing.
                    mine |= {"old": was.removeprefix("asset/"), "old_file": file_of(p, was)}
                    olf = {"path": str(p.root), "recorded": True, "retake": mine}
                    done = _draw(p, offer, step, engine, limits[step], (operation, olf))
                    digest = hashlib.sha256(done["output"]).hexdigest()
                    Path(tmp, digest).write_bytes(done["output"])
                    old = _asset(p, offer["entry"], step)
                    ours["pictures"][step] = {"old": old, "new": digest}
            except Exception as exc:  # noqa: BLE001 - the next shot can still render
                error = str(exc)
                log.warning("entry proposal %s: %s ended: %s", offer["id"], step, error)
            run = engine.store.get_run(engine._stable_run_id(operation))
            if run is None:
                if not place:
                    raise OlfError(error or f"{step} did not start")
                held[step] = error[:300]
            elif run["state"] == "awaiting_approval":
                stop = "A spend limit stopped the renders before this one."
            if error and not stop and "/" not in step:
                why = _run_state(run, engine)[1] if run else error
                stop = f"A reference picture was not drawn: {why}"[:300]
    if held:
        with _RECORDING:
            run = engine.store.get_run(first)
            entry_job(run)["held"] = held
            engine.store.put_run(first, run, run["state"])


def _price(
    p: Project,
    offer: dict[str, Any],
    engine: Any,
    runs: dict[str, Any],
    shots: list[str] | None = None,
    model: str | None = None,
    keyframe_model: str | None = None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """What a proposed entry renders and costs, and for each step how to start it (``limits``).

    A look with no shots (``offer["shots"]`` is empty) renders none, also when one has a take since:
    it only draws the pictures."""
    entry, changes = offer["entry"], offer["changes"]
    old, new = _with(p, entry, offer["before"]), _with(p, entry, changes)
    limits: dict[str, dict[str, Any]] = {}
    made = {row["shot"]: row["new_take"] for row in offer["renders"] if row["new_take"]}
    picks = (model, keyframe_model)
    views, hit = _views(new), set[str]()
    if offer.get("shots") != []:
        hit = set(_affected(_views(old), views)) | _showing(p, entry, offer, views)
    rows = [
        _row(p, new, shot, view, made.get(shot), engine, limits, shot in runs, picks)
        for shot, view in views.items()
        if shot in hit
    ]
    can = [row["shot"] for row in rows if row["shot"] in limits]
    if shots is not None and (wrong := sorted(set(shots) - set(can))):
        raise _conflict(f"{wrong[0][:40]} has nothing to render now. Check the price again")
    chosen = can if shots is None else [shot for shot in can if shot in shots]
    # The words do not say it: an agent can have written them in the plan before.
    written = offer.get("worn") == "new"
    unused = not chosen and any(row["kind"] for row in rows)  # the director chose no shot
    pictures = []
    for path in () if written or unused else offer.get("pictures", ()):
        if not _asset(p, entry, path):
            continue
        limits[path] = _picture(p, offer, path, engine, keyframe_model)
        file = file_of(p, _asset(p, entry, path))
        pictures.append({"path": path, "file": file, **limits[path]["row"]})
    paid = [row for row in rows if row["shot"] in chosen]
    left = [row["shot"] for row in rows if row["kind"] and not row["new_take"]]
    return {
        "shots": rows,
        "pictures": pictures,
        "chosen": chosen,
        "left": [shot for shot in left if shot not in chosen],
        "total": sum(row["total"] for row in paid) + sum(row["amount"] for row in pictures),
        "unpriced": sorted(
            {name for row in paid for name in row["unpriced"]}
            | {row["model"] for row in pictures if row["unpriced"]}
        ),
    }, limits


def _row(
    p: Project,
    new: Project,
    shot: str,
    view: dict[str, Any],
    made: str | None,
    engine: Any,
    limits: dict[str, dict[str, Any]],
    again: bool,
    picks: tuple[str | None, str | None],
) -> dict[str, Any]:
    """One affected shot: ``shot``, ``take`` (what it has now: in the film, else the chosen or the
    newest one), ``file`` (a picture of it), ``clips``, ``new_take``, ``kind`` (what renders, or
    None: the shot has no take yet, so it gets the new look when it first renders), ``plan``,
    ``total``, ``unpriced``, ``notes`` and ``error``. Adds the render to ``limits``.

    A video draws a new first picture too, when it starts from one. ``again``: a render of it
    failed before, so a part that is made already costs nothing (``_made_before``). ``picks``: the
    director's models for the video and for the pictures.
    """
    plays = _plays(p, shot)
    take = plays[0] if plays else _newest(p, shot)
    kind = str(p.docs[take].data.get("kind")) if take else None
    row: dict[str, Any] = {"shot": shot, "take": take, "clips": len(plays), "new_take": made}
    row |= {"file": _still(p, take), "kind": kind, "plan": [], "total": 0.0}
    row |= {"unpriced": [], "notes": [], "error": ""}
    if made or not take:
        return row
    camera, control = view.get("camera") or {}, view.get("control") or {}
    base, redraw = take, kind == "video" and from_keyframe(view)
    if redraw and camera.get("render") == "reference":
        row["kind"], redraw = "keyframe", False
        first = str((p.docs[take].data.get("inputs") or {}).get("first_frame") or "")
        base = first if first in p.docs else next(iter(takes(p, shot, "keyframe")), "")
        row["notes"] = ["its video follows a reference video: approve the new first picture first"]
    elif kind == "video" and not redraw and str(control.get("first_frame")).startswith("asset/"):
        row["notes"] = ["its video starts from a picture of its own, which keeps the old look"]
    if redraw:
        _start_from(new, shot, None)
    if row["kind"] == "keyframe":  # the last step of this render draws the picture
        picks = (picks[1], None)
    try:
        if not base:
            raise OlfError(f"{shot} has no first picture: draw one on its page")
        made = str(p.docs[base].data.get("kind"))
        plan, options = _plan(p, new, (shot, made, base), engine, *picks)
    except OlfError as exc:
        row["error"] = str(exc)
        return row
    # The run may cost the whole plan: ``total`` below leaves out only what the runtime has.
    limits[shot] = {"total": plan["total"], "options": options, "redraw": redraw}
    if again:
        have = _made_before(engine, new, shot, options)
        for step in plan["plan"]:
            step |= {"amount": 0.0, "made": True} if step["node"] in have else {}
        plan["total"] = sum(step["amount"] for step in plan["plan"])
    row |= {key: plan[key] for key in ("plan", "total", "unpriced")}
    row["notes"] += plan.get("notes") or []
    return row


def _made_before(engine: Any, new: Project, shot: str, options: dict[str, Any]) -> set[str]:
    """The nodes of a shot's render that a run made before it failed. The runtime gives the same
    request the same result for $0 (``Engine._run_generate``)."""
    job = plan_render(new, shot, **{k: v for k, v in options.items() if v is not None})[1]
    outputs: dict[str, str] = {}

    def stored(value: Any) -> Any:
        if isinstance(value, list):
            return [stored(one) for one in value]
        if isinstance(value, str):
            for node, output in outputs.items():
                value = output if value == f"{{{{nodes.{node}.output}}}}" else value
            return value.removeprefix("asset/")
        return value

    for node in job["nodes"]:
        if node.get("type") == "generate" and node.get("model_id"):
            params = {key: stored(value) for key, value in node["params"].items()}
            if output := _output_of(engine, node["model_id"], params):
                outputs[node["id"]] = output
    return set(outputs)


def _output_of(engine: Any, model: str, params: dict[str, Any]) -> str | None:
    """The output that the runtime gives again for a request, or None when it must run."""
    from vinci_core.cost import idempotency_key

    job = engine.store.find_by_idempotency(idempotency_key(model, params))
    spec = next((m for m in engine.catalog().models if m.id == model), None)
    if job is None or spec is None:
        return None
    if job.receipt and job.receipt.pricing_snapshot_at != spec.pricing.snapshot_at:
        return None
    return str(job.outputs[0])


def _picture(
    p: Project, offer: dict[str, Any], path: str, engine: Any, model: str | None
) -> dict[str, Any]:
    """How to draw one reference picture of an entry again: ``params``, ``model`` and its price.

    The model gets the old picture, so the person, the place and the layout stay, and the new words.
    """
    entry, asset = offer["entry"], _asset(p, offer["entry"], path)
    data = _set(p.docs[entry].data, offer["changes"])
    form = path.split(".")[1] if path.startswith("forms.") else None
    words = [data.get("description")]
    words += [(data.get("forms") or {}).get(form, {}).get("description")] if form else []
    words += [value for key, value in offer["changes"].items() if key != "description"]
    look = " ".join(", ".join(w) if isinstance(w, list) else str(w).strip() for w in words if w)
    prompt = (
        f"Redraw this reference picture of {data.get('name') or 'the show'}. Keep its layout, each "
        "view and pose in it, the face, the proportions and the way it is drawn. Change the look "
        f"so that it agrees with these words, and change nothing else: {look}"
    )
    if entry == "style":
        prompt = (
            "Redraw this picture in another look. Keep what it shows and where each thing is. "
            f"The new look: {look}"
        )
    digest = asset.removeprefix("asset/")
    # The same request on a second try: the runtime has its result (``_output_of``).
    params = {"prompt": prompt, "image": digest, "image_urls": [digest]}
    params["olf_take"] = f"{offer['id']}/{path}"
    plan = run_one("i2i", params, model=model, dry_run=True, engine=engine)
    model = str(plan["plan"][0]["model"])
    if shape := _shape(p, asset, engine, model):
        params["aspect_ratio"] = shape
    made = _output_of(engine, model, params) if offer["id"] else None
    row = {"model": model, "label": plan["plan"][0]["label"]}
    row["amount"] = 0.0 if made else plan["total"]
    row |= {"unpriced": bool(plan["unpriced"])} | ({"made": True} if made else {})
    return {"params": params, "model": model, "total": plan["total"], "row": row}


def _draw(
    p: Project,
    offer: dict[str, Any],
    path: str,
    engine: Any,
    limit: dict[str, Any],
    own: tuple[str, dict[str, Any]],
) -> dict[str, Any]:
    """Draw one reference picture (``_picture``). Its file comes with the first new take."""
    _stage(engine, p, _asset(p, offer["entry"], path))
    opts = {"model": limit["model"], "yes": True, "max_total": limit["total"], "engine": engine}
    return run_one("i2i", limit["params"], **opts, own=own)


def _shape(p: Project, asset: str, engine: Any, model: str) -> str | None:
    """The aspect ratio of a picture, as the nearest one that the model draws."""
    from PIL import Image

    try:
        with Image.open(p.local_file(asset)) as image:
            size = image.size
    except (OSError, OlfError):
        return None
    return nearest_shape(size, engine, model)


def nearest_shape(size: tuple[int, int], engine: Any, model: str) -> str | None:
    """The aspect ratio that a model draws and that is nearest to ``size``, or None."""
    spec = next((m for m in engine.catalog().models if m.id == model), None)
    ratios = list(getattr(getattr(spec, "constraints", None), "aspect_ratios", None) or [])
    pairs = [(r, r.split(":")) for r in ratios if re.fullmatch(r"[1-9]\d*:[1-9]\d*", r)]
    want = math.log(size[0] / size[1])
    near = [(abs(math.log(int(w) / int(h)) - want), ratio) for ratio, (w, h) in pairs]
    return min(near)[1] if near else None


def _fits(p: Project, ours: dict[str, Any]) -> bool:
    """True while the entry is as the confirm saw it, or as its first new take left it."""
    entry = ours["entry"]
    now = entry_says(p.docs[entry].data, ours["changes"]) if entry in p.docs else None
    rows = [(_asset(p, entry, path), row) for path, row in ours["pictures"].items()]
    if now == ours["before"] and all(asset == row["old"] for asset, row in rows):
        return True
    looks = all(asset in (row["old"], f"asset/{row['new']}") for asset, row in rows)
    return now == ours["changes"] and looks


def _beside(p: Project, old: Path, blob: bytes) -> tuple[Path, str]:
    """Write a new picture beside the old one, as ``sheet-2.png``: its path, and its type."""
    from vinci_provider_sdk.local_image import sniff_media_mime

    mime = sniff_media_mime(blob) or "image/png"
    stem = re.sub(r"-\d+$", "", old.stem)
    n = 2
    while True:
        target = p.inside(old.with_name(f"{stem}-{n}.{EXT.get(mime, 'png')}"))
        if not target.exists():
            target.write_bytes(blob)
            return target, mime
        if target.read_bytes() == blob:  # a stop came before the entry's file: the same picture
            return target, mime
        n += 1


def _fields(data: dict[str, Any]) -> dict[str, Any]:
    """The words of an entry that can change, by field (``proposal.ENTRY_FIELDS``)."""
    names = ["description", "negative", *(f"look.{key}" for key in data.get("look") or {})]
    for group in ("forms", "outfits"):
        names += [f"{group}.{name}.description" for name in data.get(group) or {}]
    says = entry_says(data, [name for name in names if ENTRY_FIELDS.fullmatch(name)])
    return {key: value for key, value in says.items() if value}


def _checked(entry: str, fields: dict[str, Any], changes: Any) -> dict[str, Any]:
    """``changes`` of a call, with values of the right type. A field can also be new in the entry:
    its description, and for the style its negative words and each field of the look.

    Raises:
        OlfError: No change, another field that the entry does not have, or a value of another type.
    """
    if not isinstance(changes, dict) or not changes:
        raise OlfError("changes must name at least one field of the entry and its new words")
    look = entry == "style"
    new = re.compile(r"negative|look\.[a-z0-9_-]+" if look else "description")
    asked = set(map(str, changes)) - set(fields)
    if wrong := sorted(key for key in asked if not new.fullmatch(key)):
        can = dict.fromkeys([*fields, *(["negative", "look.<name>"] if look else ["description"])])
        raise OlfError(f"{wrong[0][:60]} cannot change in {entry}. These can: {', '.join(can)}")
    out: dict[str, Any] = {}
    for key, value in changes.items():
        old = fields.get(key, [] if key in ("negative", "look.palette") else "")
        many = isinstance(old, list)
        rows = value if many and isinstance(value, list) else [value]
        if not rows or not all(isinstance(one, str) and one.strip() for one in rows):
            raise OlfError(f"{key} must be {'a list of words' if many else 'text'}, not empty")
        if many != isinstance(value, list) or sum(map(len, rows)) > MAX_TEXT:
            what = "a list of words" if many else "text"
            raise OlfError(f"{key} must be {what} of at most {MAX_TEXT} characters")
        clean = [one.strip() for one in rows]
        # A folded text ends with a line end: the same words are not a change.
        same = not many and clean[0] == str(old).strip()
        out[key] = clean if many else old if same else clean[0]
    return out


def _no_new_error(p: Project, new: Project) -> None:
    """Look at a change before it is in a file: the page shows such an error after an edit.

    Raises:
        OlfError: ``new`` has an error that ``p`` does not have.
    """
    known = {(i.where, i.message) for i in validate(p) if i.level == "error"}
    for issue in validate(new):
        if issue.level == "error" and (issue.where, issue.message) not in known:
            raise OlfError(f"{issue.where}: {issue.message}")


def _set(data: Any, values: dict[str, Any]) -> dict[str, Any]:
    """A copy of an entry's data with other values. None takes a field out: the entry did not have
    it before (``before`` of a proposal)."""
    out: dict[str, Any] = copy.deepcopy(data)
    for key, value in values.items():
        *above, last = key.split(".")
        node: Any = out
        for step in above:
            node = node[int(step)] if isinstance(node, list) else node.get(step)
        if isinstance(node, list):
            node[int(last)] = value
        elif not isinstance(node, dict):
            raise OlfError(f"the entry has no place for {key}")
        elif value is None:
            node.pop(last, None)
        else:
            node[last] = value
    return out


def _with(
    p: Project, entry: str, values: dict[str, Any], files: dict[str, Path] | None = None
) -> Project:
    """The show in memory, with other values in a bible entry. ``p`` and the files stay."""
    doc = p.docs[entry]
    docs = p.docs | {entry: Doc(_set(doc.data, values), doc.path)}
    return replace(p, docs=docs, files=p.files | (files or {}))


def _views(p: Project) -> dict[str, dict[str, Any]]:
    """Each shot of the show as it resolves, in play order. One that does not is an issue."""
    out = {}
    for episode in sorted(p.of_kind("episode")):
        for shot in play_order(p, episode):
            try:
                out[shot] = resolve(p, shot)
            except OlfError as exc:
                log.info("entry proposal: %s is left out: %s", shot, exc)
    return out


def _unresolved(p: Project, entry: str, views: dict[str, Any]) -> set[str]:
    """The shots with this entry that do not resolve now: one whose character lost its picture
    still has the character."""
    from vinci_olf.world import uses  # it needs this file

    away = (shot for shot in p.of_kind("shot") if shot not in views)
    return {shot for shot in away if entry == "style" or entry in uses(p, shot)}


def _lost(p: Project, shots: set[str]) -> list[str]:
    """The entries of these shots whose picture is gone."""
    from vinci_olf.world import media_of, uses

    named = sorted({one for shot in shots for one in uses(p, shot) if one in p.docs})
    return [one for one in named if any(row["lost"] for row in media_of(p, one))]


def _affected(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """The shots whose picture or video is another one with the new look, in play order."""
    both = {shot: view for shot, view in new.items() if shot in old}
    was = {shot: inputs_hash(old[shot], "video") for shot in both}
    return {shot: view for shot, view in both.items() if inputs_hash(view, "video") != was[shot]}


def _pictures(data: Any, at: str = "") -> list[str]:
    """The places of an entry's media files, as ``sheet`` or ``references.0``."""
    if isinstance(data, str):
        return [at] if ASSET_REF.match(data) else []
    if not isinstance(data, dict | list):
        return []
    rows = data.items() if isinstance(data, dict) else enumerate(data)
    return [one for key, value in rows for one in _pictures(value, f"{at}.{key}".lstrip("."))]


def _shows_words(p: Project, entry: str) -> bool:
    """True when Vinci drew the picture of an entry from the words that it has now."""
    from vinci_olf.cast import _drawn, words_hash  # it needs this file

    return _drawn(p, entry) == words_hash(p, entry)


def _showing(
    p: Project, entry: str, offer: dict[str, Any], views: dict[str, dict[str, Any]]
) -> set[str]:
    """The shots that hold a picture of a proposal, which draws it again with the words of now."""
    if offer["before"] != offer["changes"]:
        return set()
    assets = [_asset(p, entry, path) for path in offer.get("pictures", ())]
    return {shot for shot, view in views.items() if any(a and _has(view, a) for a in assets)}


def _old_look(
    p: Project,
    entry: str,
    views: dict[str, dict[str, Any]],
    affected: dict[str, Any],
    changes: dict[str, Any],
) -> list[str]:
    """The pictures of an entry to draw again: a model gets them with an affected shot, so they
    would show it the old look. A picture that another shot uses too stays, as that shot does.

    When no shot has the entry yet, it is the picture that a render would take first; for the words
    of a form or an outfit, the first one of that form or outfit."""
    if not any(_has(view, entry) for view in views.values()):
        inside = [key.removesuffix("description") for key in changes if key.count(".") == 2]
        first = first_picture(entry, p.docs[entry].data)
        for path in _pictures(p.docs[entry].data):
            mine = any(map(path.startswith, inside)) if inside else _ref(p, entry, path) == first
            if mine and _asset(p, entry, path):
                return [path]
        return []
    out = []
    for path in _pictures(p.docs[entry].data):
        asset = _asset(p, entry, path)
        users = {shot for shot, view in views.items() if _has(view, asset)}
        sent = any(asset in references(views[shot]) for shot in affected)
        if sent and users <= set(affected):
            out.append(path)
    return out


def _shown(p: Project, entry: str, paths: list[str]) -> list[dict[str, Any]]:
    """Pictures of an entry, each with its file."""
    return [{"path": path, "file": file_of(p, _asset(p, entry, path))} for path in paths]


def _asset(p: Project, entry: str, path: str) -> str:
    """The asset ID of a picture of an entry as it is now, or ""."""
    try:
        return str(p.asset_id(_ref(p, entry, path), p.docs[entry].path.parent) or "")
    except OlfError:  # its file is gone
        return ""


def _ref(p: Project, entry: str, path: str) -> str:
    """A picture of an entry as its file names it, or ""."""
    return str(entry_says(p.docs[entry].data, [path])[path] or "")


def _in_picture(view: dict[str, Any], entry: str) -> bool:
    """True when the picture of a resolved shot has the entry. A voice alone shows nobody."""
    return _has({k: v for k, v in view.items() if k not in ("dialogue", "heard")}, entry)


def _has(value: Any, wanted: str) -> bool:
    """True when a resolved shot holds a text: an entry's ID, or an asset."""
    if isinstance(value, dict):
        return any(_has(one, wanted) for one in value.values())
    if isinstance(value, list):
        return any(_has(one, wanted) for one in value)
    return bool(value == wanted)


def _plays(p: Project, shot: str) -> list[str]:
    """The takes with a picture that the clips of a shot play in the film, in cut order."""
    rows = p.docs[shot.split("/", 1)[0]].data.get("cut") or []
    played = [str(rows[n]["take"]) for n in shot_plays(rows, shot)]
    return [take for take in played if take in p.docs]


def _newest(p: Project, shot: str) -> str | None:
    """The chosen take of a shot that no clip plays, else its newest one: a video first."""
    select = p.docs[shot].data.get("select") or {}
    for kind in ("video", "keyframe"):
        if rows := takes(p, shot, kind):
            chosen = f"{shot}/{select.get(kind)}"
            return chosen if chosen in rows else rows[-1]
    return None


def _still(p: Project, take: str | None) -> str | None:
    """The file that shows a take in a list: its picture, or the first picture of a video."""
    data = p.docs[take].data if take else {}
    first = p.docs.get(str((data.get("inputs") or {}).get("first_frame")))
    output = (first.data if first else data).get("output")
    return file_of(p, str(output)) if output else None


def _conflict(why: str) -> OlfError:
    """A refusal because the show changed since the director looked (HTTP 409)."""
    error = OlfError(why)
    error.status = 409
    return error

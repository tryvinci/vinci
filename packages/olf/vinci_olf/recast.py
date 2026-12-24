"""Another look for a character, a location, a prop or the style: an agent proposes the changed
bible entry, and the director confirms the new takes of the shots that use it (COREPRODUC-912).

``try_entry`` is the agent's half (``vinci.olf_recast``): it writes one message and spends
nothing. ``confirm`` (``POST /olf/recast``) and ``use`` (``POST /olf/recast/use``) are the
director's half: no tool calls them.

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
from vinci_olf.project import ASSET_REF, Doc, OlfError, Project, load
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
        changes: The new words by field (``proposal.ENTRY_FIELDS``); a field that the entry has.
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
        users = [shot for shot, view in views.items() if _has(view, entry)]
        out |= {"fields": fields, "pictures": _shown(p, entry, _pictures(doc.data))}
        out["used_by"] = [{"shot": shot, "clips": len(_plays(p, shot))} for shot in users]
        log.info("entry proposal: looked at %s, %d shots", entry, len(users))
        return out
    after = _checked(entry, fields, changes)
    before = entry_says(doc.data, after)
    after = {key: value for key, value in after.items() if value != before[key]}
    before = {key: before[key] for key in after}
    if not after:
        raise OlfError(f"these changes change nothing: {entry} has these words now")
    new = _with(p, entry, after)
    known = {(i.where, i.message) for i in validate(p) if i.level == "error"}
    for issue in validate(new):  # the bible page shows these after an edit; here, before one
        if issue.level == "error" and (issue.where, issue.message) not in known:
            raise OlfError(f"{issue.where}: {issue.message}")
    entry_text(doc.path.read_text(encoding="utf-8"), after)  # the file can take it: not a surprise
    affected = _affected(views, _views(new))
    pictures = [] if keep_pictures is True else _old_look(p, entry, views, affected)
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
        if not offer["shots"]:
            raise OlfError(f"no take shows {entry} yet: the director can change it on its page")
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
    max_total: float | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """The director's word on a proposed entry: each shot and its price, or the renders.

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
            why = "Another change of the bible renders now: confirm this one when it is done"
        if why:
            raise _conflict(why)
        if not dry_run:
            CONFIRMING.add((root, message))  # from here a second press sees "rendering"
            _JOBS.add(root)
    try:
        job = offer | {"id": message}
        plan, limits = _price(p, job, engine, runs, shots, model, keyframe_model)
        if dry_run:
            return {"proposal": offer} | plan | {"attempt": n}
        if max_total is None or attempt is None:
            raise OlfError("send max_total and attempt: the price that you saw in the dry run")
        if not plan["chosen"]:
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

    Args:
        p: The show.
        thread: The thread.
        message: The message with the proposal.
        engine: The runtime: the run of a shot keeps which takes the clips had (``was``).
        revisions: The revision of the cut of each episode, as the caller saw it.
        shots: Only these shots. None: each shot that can change.
        undo: Give the clips the takes back that they had before.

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
        for episode, clips in picks.items():
            if clips:
                set_takes(p, episode, clips)
    log.info("entry proposal %s: undo=%s %s, left %s", message, undo, changed, left)
    now = offer_of(p, thread, message, engine, "entry")
    return {"proposal": now, "changed": changed, "left": left}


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
    if entry_says(doc.data, changes) == changes:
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
    want = _set(doc.data, values)
    text = entry_text(doc.path.read_text(encoding="utf-8"), values)
    _save(doc.path, text.splitlines(keepends=True), lambda data: data == want)
    p.add_to_lock(lock)
    log.info("entry proposal: %s has its new look: %s", entry, sorted(values))


def entry_text(text: str, values: dict[str, Any]) -> str:
    """The text of an entry's file with other values for fields that it has. Each other byte stays,
    also the comments.

    Raises:
        OlfError: The file has no such field.
    """
    from ruamel.yaml import YAML

    top = YAML(typ="rt", pure=True).compose(text)
    spans = []
    for key, value in values.items():
        node, start, space = top, 0, ""
        for step in key.split("."):
            if node is not None and node.id == "sequence" and step.isdigit():
                node = node.value[int(step)] if int(step) < len(node.value) else None
                start, space = (node.start_mark.index if node else 0), ""
                continue
            pairs = node.value if node is not None and node.id == "mapping" else []
            at, node = next((pair for pair in pairs if pair[0].value == step), (None, None))
            start, space = (text.index(":", at.end_mark.index) + 1 if at else 0), " "
        if node is None:
            raise OlfError(f"the entry has no {key} to change")
        end = start + len(text[start : node.end_mark.index].rstrip())
        spans.append((start, end, space + json.dumps(value, ensure_ascii=False)))
    for start, end, new in sorted(spans, reverse=True):
        text = text[:start] + new + text[end:]
    return text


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
    """What a proposed entry renders and costs, and for each step how to start it (``limits``)."""
    entry, changes = offer["entry"], offer["changes"]
    old, new = _with(p, entry, offer["before"]), _with(p, entry, changes)
    limits: dict[str, dict[str, Any]] = {}
    made = {row["shot"]: row["new_take"] for row in offer["renders"] if row["new_take"]}
    picks = (model, keyframe_model)
    rows = [
        _row(p, new, shot, view, made.get(shot), engine, limits, shot in runs, picks)
        for shot, view in _affected(_views(old), _views(new)).items()
    ]
    can = [row["shot"] for row in rows if row["shot"] in limits]
    if shots is not None and (wrong := sorted(set(shots) - set(can))):
        raise _conflict(f"{wrong[0][:40]} has nothing to render now. Check the price again")
    chosen = can if shots is None else [shot for shot in can if shot in shots]
    # The entry has its new pictures when it has its new words: one write put both there.
    written = entry_says(p.docs[entry].data, changes) == changes
    pictures = []
    for path in () if written or not chosen else offer.get("pictures", ()):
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
        plan, options = _plan(p, new, base, engine, *picks)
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
    row = {"model": model, "amount": 0.0 if made else plan["total"]}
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

    spec = next((m for m in engine.catalog().models if m.id == model), None)
    ratios = list(getattr(getattr(spec, "constraints", None), "aspect_ratios", None) or [])
    pairs = [(r, r.split(":")) for r in ratios if re.fullmatch(r"[1-9]\d*:[1-9]\d*", r)]
    try:
        with Image.open(p.local_file(asset)) as image:
            size = math.log(image.width / image.height)
    except (OSError, OlfError):
        return None
    near = [(abs(math.log(int(w) / int(h)) - size), ratio) for ratio, (w, h) in pairs]
    return min(near)[1] if near else None


def _fits(p: Project, ours: dict[str, Any]) -> bool:
    """True while the entry is as the confirm saw it, or as its first new take left it."""
    entry = ours["entry"]
    now = entry_says(p.docs[entry].data, ours["changes"]) if entry in p.docs else None
    same = all(_asset(p, entry, path) == row["old"] for path, row in ours["pictures"].items())
    return now == ours["changes"] or (now == ours["before"] and same)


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
    """``changes`` of a call, with values of the right type.

    Raises:
        OlfError: No change, a field the entry does not have, or a value of another type.
    """
    if not isinstance(changes, dict) or not changes:
        raise OlfError("changes must name at least one field of the entry and its new words")
    if wrong := sorted(set(map(str, changes)) - set(fields)):
        raise OlfError(f"{wrong[0][:60]} cannot change in {entry}. These can: {', '.join(fields)}")
    out: dict[str, Any] = {}
    for key, value in changes.items():
        many = isinstance(fields[key], list)
        rows = value if many and isinstance(value, list) else [value]
        if not rows or not all(isinstance(one, str) and one.strip() for one in rows):
            raise OlfError(f"{key} must be {'a list of words' if many else 'text'}, not empty")
        if many != isinstance(value, list) or sum(map(len, rows)) > MAX_TEXT:
            what = "a list of words" if many else "text"
            raise OlfError(f"{key} must be {what} of at most {MAX_TEXT} characters")
        clean = [one.strip() for one in rows]
        # A folded text ends with a line end: the same words are not a change.
        same = not many and clean[0] == str(fields[key]).strip()
        out[key] = clean if many else fields[key] if same else clean[0]
    return out


def _set(data: Any, values: dict[str, Any]) -> dict[str, Any]:
    """A copy of an entry's data with other values for fields that it has."""
    out: dict[str, Any] = copy.deepcopy(data)
    for key, value in values.items():
        *above, last = [int(step) if step.isdigit() else step for step in key.split(".")]
        node: Any = out
        for step in above:
            node = node[step]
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


def _affected(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """The shots whose picture or video is another one with the new look, in play order."""
    both = {shot: view for shot, view in new.items() if shot in old}
    was = {shot: inputs_hash(old[shot], "video") for shot in both}
    return {shot: view for shot, view in both.items() if inputs_hash(view, "video") != was[shot]}


def _pictures(data: Any, at: str = "") -> list[str]:
    """The places of an entry's media files, as ``sheet`` or ``references.0``."""
    if isinstance(data, str):
        return [at] if ASSET_REF.match(data) else []
    rows = data.items() if isinstance(data, dict) else enumerate(data or ())
    if not isinstance(data, dict | list):
        return []
    return [one for key, value in rows for one in _pictures(value, f"{at}.{key}".lstrip("."))]


def _old_look(
    p: Project, entry: str, views: dict[str, dict[str, Any]], affected: dict[str, Any]
) -> list[str]:
    """The pictures of an entry to draw again: a model gets them with an affected shot, so they
    would show it the old look. A picture that another shot uses too stays, as that shot does."""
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
    doc = p.docs[entry]
    value = entry_says(doc.data, [path])[path]
    try:
        return str(p.asset_id(str(value or ""), doc.path.parent) or "")
    except OlfError:  # its file is gone
        return ""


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

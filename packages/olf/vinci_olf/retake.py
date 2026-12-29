"""A new take of one clip's shot with changed directions, or the next keyframe, video or voice of a
shot (COREPRODUC-1012): an agent proposes it, and the director confirms its price (COREPRODUC-910).

``try_take`` is the agent's half (``vinci.olf_retake``): it looks at the shot's directions, and puts
changed ones as a proposal in a review thread. It writes only that message and spends nothing.
``confirm`` is the director's half (``POST /olf/retake``): no tool calls it.

The render uses the changed directions from memory. The shot's file gets them only when the new take
is there, together with the record of that take (``write_changes``, from ``render._record_takes``).
So a render that is refused, fails or is cancelled leaves every file of the show as it was, and a
new take is fresh at once. The old take keeps its approval and its clip: only ``PATCH /olf/cut``
puts the new one in the film. It shows as stale from then on, because the shot has other directions
now, and the dry run says so first (``stale``). It keeps its length and its words (``edit.keep``).
A new voice leaves the videos of its shot as they are (``_plays_on``).
"""

from __future__ import annotations

import logging
import shutil
import tempfile
import threading
from pathlib import Path
from typing import Any

from vinci_olf.author import CAMERA, SHOT_LISTS, _node, set_shot, set_shot_direction
from vinci_olf.cut import dialogue_take, takes
from vinci_olf.edit import KEPT, _save, keep
from vinci_olf.explain import keep_take
from vinci_olf.marks import MAX_NAME, MAX_TEXT, _clip, _words
from vinci_olf.project import Doc, OlfError, Project, load, read
from vinci_olf.proposal import CONFIRMING, FIELDS, attempts, make, stated, target
from vinci_olf.render import prompt, render
from vinci_olf.resolve import MOTION, from_keyframe, heard_words, inputs_hash, resolve, stale
from vinci_olf.threads import post, threads
from vinci_olf.validate import validate

log = logging.getLogger(__name__)
# A video that starts from its keyframe cannot change these: they need a new keyframe first.
PICTURE = ("framing", "angle", "lens", "characters", "props")
FIXED = ("template", "canvas")  # camera fields to know about, not to change here
MAKES = {"keyframe": "keyframe", "video": "video", "voice": "audio"}  # what an agent can ask for
_LOCK = threading.Lock()


def try_take(
    p: Project,
    *,
    engine: Any,
    episode: Any = "",
    clip: Any = None,
    take: Any = "",
    time: Any = None,
    shot: Any = "",
    kind: Any = "",
    changes: Any = None,
    new_keyframe: Any = False,
    propose: Any = False,
    text: Any = "",
    thread: Any = "",
    agent: Any = "",
    reopen: bool = True,
) -> dict[str, Any]:
    """Look at the directions of a shot, price changed ones, or propose them.

    The shot is the one of a clip in the cut, or ``shot`` with the ``kind`` of its next take.

    Args:
        p: The show.
        engine: The runtime, for the price of the render. Nothing runs.
        episode: The episode whose cut has the clip; empty: the episode of ``take``.
        clip: The clip's place in the cut, from 0. Empty: the one clip that plays ``take``.
        take: The take of a cited frame. With ``clip``, that clip must play it.
        time: Seconds in the take's file, to tell two plays of one take apart.
        shot: In place of a clip: a shot, also one with no take or with drafts only.
        kind: With ``shot``: ``keyframe``, ``video`` or ``voice``.
        changes: The directions to change (``proposal.FIELDS``); None in it takes a field off the
            shot, so the scene or the camera template says it again. With ``shot`` it can be empty:
            the take of the shot as it is written.
        new_keyframe: Draw a new first picture too, also when no field of ``PICTURE`` changes.
        propose: Post the changes in ``thread``, for the director to confirm.
        text: What the proposal says to the director.
        thread: The thread of the director's note.
        agent: The agent's name, as the Studio shows it.
        reopen: See ``threads.post``.

    Returns:
        ``episode``, ``clip``, ``take``, ``shot``, ``kind`` (of the new take), ``starts_from`` (the
        keyframe that a video animates, or None), ``directions`` (each field that can change:
        ``now``, and ``one_of`` when only some values are allowed) and ``fixed`` (what it cannot
        change, with the clip's own ``trim`` and the seconds of its ``voice``). With ``shot``,
        ``take`` is its last one of that kind, or None, and there is no ``clip``. With ``changes``:
        ``changes`` and ``before`` as the shot's file has them, ``new_keyframe`` and ``price`` (the
        dry run of the render). A proposal adds ``thread``, ``id`` and ``proposal``.

    Raises:
        OlfError: No such clip or shot, a value that the shot's editor refuses, or nothing to
            propose. Nothing is written then.
    """
    take, episode = _words(take, MAX_TEXT, "take"), _words(episode, MAX_TEXT, "episode")
    shot, kind = _words(shot, MAX_TEXT, "shot"), _words(kind, MAX_TEXT, "kind")
    free = bool(shot or kind)  # no clip has to play the new take
    seen: dict[str, Any]
    played: str | None
    if free:
        if take or clip is not None:
            raise OlfError("give a clip (or its take), or a shot and a kind: not both")
        if shot not in p.of_kind("shot") or kind not in MAKES:
            raise OlfError(f"give a shot of this show and a kind: {', '.join(MAKES)}")
        episode, makes = shot.split("/")[0], MAKES[kind]
        played = next(reversed(takes(p, shot, makes)), None)
        out = {"episode": episode, "take": played, "shot": shot, "kind": kind}
        seen = {"episode": episode, "shot": shot, "makes": makes, "last": played}
    else:
        episode = episode or take.split("/")[0]
        if p.kind(episode) != "episode" or episode not in p.docs:
            raise OlfError("give episode and clip, the take of a cited frame, or shot and kind")
        rows = p.docs[episode].data.get("cut") or []
        index = _clip(p, episode, rows, clip, take, time)
        played = str(rows[index].get("take") or "")
        doc, shot = p.of_kind("take").get(played), played.rsplit("/", 1)[0]
        if doc is None or shot not in p.of_kind("shot"):
            raise OlfError(f"clip {index} of {episode} plays {played or 'nothing'}: it is missing")
        kind = makes = str(doc.data.get("kind"))
        out = {"episode": episode, "clip": index, "take": played, "shot": shot, "kind": kind}
        seen = make(episode, rows, index, str(doc.data.get("output") or ""), {})
    view, starts = resolve(p, shot), _first_picture(p, shot, played)
    out |= _directions(p, view, makes, starts) | heard_words(view)
    if not free:  # what a longer or a shorter take meets in the film
        row = rows[index]
        trim = {key: row[key] for key in ("in", "out") if key in row}
        speech = dialogue_take(p, shot) if row.get("audio") == "separate" else None
        out["fixed"] |= {"trim": trim} if trim else {}
        out["fixed"] |= {"voice": speech["length"]} if speech else {}
    if changes is None and not (free and propose is True):
        if propose is True:
            raise OlfError("a proposal needs changes: the directions of the shot to change")
        log.info("take proposal: looked at %s", shot)
        return out
    changes = {} if changes is None else changes
    if not isinstance(changes, dict) or not (changes or free):
        raise OlfError("changes must name at least one direction and its new value")
    if wrong := sorted(set(map(str, changes)) - set(out["directions"])):
        can = ", ".join(out["directions"])
        raise OlfError(f"{wrong[0][:40]} cannot change for a new {kind} here. These can: {can}")
    new = _directed(p, shot, changes)
    # "Mira speaks." follows a new cast (`script.follow_cast`), and the director sees that too. Bug
    # fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1047): it
    # stayed, so the prompts of the new take named the person who was gone.
    if (words := new.docs[shot].data.get("description")) != p.docs[shot].data.get("description"):
        changes = {**changes, "description": words}
    after, before = stated(new.docs[shot].data, changes), stated(p.docs[shot].data, changes)
    # Only what is new: a field sent with the value it has is not a change.
    after = {key: value for key, value in after.items() if value != before[key]}
    before = {key: before[key] for key in after}
    same = inputs_hash(view, makes) == inputs_hash(resolve(new, shot), makes)
    if same and (after or not free):
        raise OlfError(f"these changes make no other {kind}: the shot has these directions now")
    known = {(i.where, i.message) for i in validate(p) if i.level == "error"}
    for issue in validate(new):  # the shot page shows these after an edit; here, before one
        if issue.level == "error" and (issue.where, issue.message) not in known:
            raise OlfError(f"{issue.where}: {issue.message}")
    redraw = new_keyframe is True or any(key in after for key in PICTURE)
    redraw = redraw and makes == "video" and from_keyframe(view)
    if redraw and out["directions"]["render"]["now"] == "reference":  # it looks as its keyframe
        if new_keyframe is True:
            raise OlfError(f"{shot} follows a reference video: it keeps its chosen keyframe")
        redraw = False
    out.pop("only_heard", None)
    out |= heard_words(resolve(new, shot))  # an agent that forgot somebody sees it here
    _start_from(new, shot, None if redraw else starts)
    offer: dict[str, Any] = {"kind": "take", "changes": after, "before": before}
    offer |= {"new_keyframe": True} if redraw else {}
    out |= {"changes": after, "before": before, "new_keyframe": redraw}
    try:
        plan = _plan(p, new, (shot, makes, played), engine)[0]
        out["price"] = {key: plan[key] for key in ("total", "plan", "unpriced")}
    except OlfError as exc:
        if not exc.pick:
            raise
        out["price"] = {"error": str(exc)}  # the director picks the model with the price
    if propose is True:
        words, thread = str(text or "").strip(), _words(thread, MAX_TEXT, "thread")
        if not words or not thread:
            raise OlfError("a proposal needs thread, and text that says what changes and why")
        done = post(
            p,
            by={"role": "agent", "name": _words(agent, MAX_NAME, "agent") or "Agent"},
            thread=thread,
            text=words,
            proposal=seen | offer,
            reopen=reopen,
        )
        message = done["message"]
        out |= {"thread": done["thread"], "id": message["id"], "proposal": message["proposal"]}
    did = "proposed" if "proposal" in out else "tried"
    log.info("take proposal: %s %s of %s, changes %s", did, kind, shot, sorted(after))
    return out


def confirm(
    p: Project,
    thread: str,
    message: str,
    *,
    engine: Any,
    model: str | None = None,
    keyframe_model: str | None = None,
    max_total: float | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """The director's word on a proposed take: its exact price, or the render at that price.

    The render makes a draft take. It changes no cut and approves nothing.

    Args:
        p: The show.
        thread: The thread.
        message: The message with the proposal.
        engine: The runtime that renders.
        model: The model that the director picked. Default: the one that made the take in the film,
            when it is connected and can make this one, else routing as in ``render``.
        keyframe_model: The same, for the new keyframe of a video.
        max_total: The price that the director saw (``total`` of the dry run). A higher one now is
            refused.
        dry_run: Only the price. Nothing runs or is written.

    Returns:
        ``proposal`` with its state now (``proposal.add_state``). A dry run adds ``render``'s
        ``plan``, ``total``, ``unpriced`` and ``notes``, and ``stale``: the takes of the shot that
        are fresh now and are not after this render. A proposal that renders, or has its take, only
        answers with its state: a second press starts nothing.

    Raises:
        OlfError: No such proposal, one that does not fit the show now (``status`` 409), or the
            price. Nothing ran then. A render that fails does not raise: ``proposal`` says why.
    """
    key = (str(p.root), message)
    with _LOCK:
        offer = offer_of(p, thread, message, engine)
        if offer["state"] not in ("open", "failed", "stale"):
            log.info("take proposal %s: %s already", message, offer["state"])
            return {"proposal": offer}
        if offer["state"] == "stale" or not offer["current"]:
            why = f"The {'takes' if 'shot' in offer else 'clip'} or the directions of this shot "
            why += "changed after this proposal"
            old = OlfError(
                f"{why}: ask for a new one"
                if offer["state"] == "stale"
                else "A newer take is proposed in this thread: use that one"
            )
            old.status = 409
            raise old
        # Before the mark, outside the `try`: an error here must not leave "rendering" for good.
        operation = attempts(p.root, message, engine)[0]
        if not dry_run:
            CONFIRMING.add(key)  # from here a second press sees "rendering"
    try:
        shot = target(offer)[0]
        if "shot" in offer:  # after the newest take of now: there can be one since the proposal
            makes = offer["makes"]
            old_take = next(reversed(takes(p, shot, makes)), None)
        else:
            old_take = offer["clip"]["take"]
            makes = str(p.docs[old_take].data.get("kind"))
        new, plan, options = ready(p, (shot, makes, old_take), offer, engine, model, keyframe_model)
        if dry_run:
            kinds = ("keyframe", "video", "audio")
            same = _plays_on(p, new, shot) if makes == "audio" else []
            mine = [take for kind in kinds for take in takes(p, shot, kind) if take not in same]
            turned = [take for take in mine if stale(new, take) and not stale(p, take)]
            return {"proposal": offer} | plan | {"stale": turned}
        if plan["unpriced"]:
            raise OlfError(
                f"{', '.join(plan['unpriced'])} has no flat price, so there is no price to "
                "confirm. Pick another model"
            )
        if max_total is None:
            raise OlfError("send max_total: the price that you saw in the dry run")
        ours = {"operation": operation, "proposal": message}
        ours |= {"changes": offer["changes"], "before": offer["before"]}
        log.info("take proposal %s: render of %s at $%.2f", message, shot, plan["total"])
        render(new, shot, yes=True, max_total=max_total, retake=ours, **options)
    except Exception as exc:
        if dry_run or attempts(p.root, message, engine)[0] == operation:  # no run: nothing began
            raise
        log.warning("take proposal %s: the render ended: %s", message, exc)
    finally:
        if not dry_run:
            CONFIRMING.discard(key)
    return {"proposal": offer_of(p, thread, message, engine)}


def ready(
    p: Project,
    asked: tuple[str, str, str | None],
    offer: dict[str, Any],
    engine: Any,
    model: str | None = None,
    keyframe_model: str | None = None,
) -> tuple[Project, dict[str, Any], dict[str, Any]]:
    """The show in memory with the changed directions of an ``offer`` (``changes`` and
    ``new_keyframe``), the price of the take that they make, and the options of its render.

    ``asked``, ``model``, ``keyframe_model``: As ``_plan`` takes them.
    """
    shot, _, take = asked
    new = _directed(p, shot, offer["changes"])
    _start_from(new, shot, None if offer.get("new_keyframe") else _first_picture(p, shot, take))
    return new, *_plan(p, new, asked, engine, model, keyframe_model)


def _plays_on(p: Project, new: Project, shot: str) -> list[str]:
    """The videos of a shot that a new voice leaves as they are: the ones that are fresh now, when
    a video model gets the same words for the shot of ``new``.

    A video that starts from a picture gets only whose mouth moves, not what that person says, or
    how. A video made from words alone has the lines in its prompt.

    Bug fixed before a release (since the first proposed voice, 2026-12-27, found in a real test on
    2026-12-28, COREPRODUC-1052): "slow, close to a whisper" made the finished video stale, and the
    button of the plan went from **Play the movie** to a paid **Render 1 video**.
    """
    was, now = resolve(p, shot), resolve(new, shot)
    first = from_keyframe(was) or bool((was.get("control") or {}).get("first_frame"))
    if prompt(was, "video", from_frame=first) != prompt(now, "video", from_frame=first):
        return []
    return [take for take in takes(p, shot, "video") if not stale(p, take)]


def write_changes(
    p: Project,
    shot: str,
    changes: dict[str, Any],
    before: dict[str, Any],
    new: list[str],
    *,
    voice: bool = False,
) -> None:
    """Put the directions of the ``new`` takes in the shot's file, once. ``render`` calls this when
    they are written, so they are fresh. The older takes keep the length and the words of before.
    ``voice``: the new take is one, so the videos of ``_plays_on`` stay fresh.

    A shot that the director changed during the render, or deleted, stays as it is: the new take
    is kept, and it shows as stale because the shot asks for something else.
    """
    doc = p.docs.get(shot)
    now = stated(_node(read(doc.path), shot), changes) if doc else None
    if doc is None or now not in (before, changes):
        log.warning("take proposal: %s changed during the render, its directions stay", shot)
    elif now == before:
        same: list[str] = []
        try:
            if voice:
                same = _plays_on(p, _directed(p, shot, changes), shot)
        except OlfError as exc:  # a picture of the shot is gone: the new words must still be saved
            log.warning("take proposal: the videos of %s are not compared: %s", shot, exc)
        try:
            text = _edited(p, shot, changes)
            if was := {key: before[key] for key in KEPT if key in changes}:
                keep(p, shot, was, new)  # first: a stop between the two writes changes no clip
        except OlfError as exc:  # a name left the bible: the take is made, so keep it
            log.warning("take proposal: the directions of %s stay: %s", shot, exc)
            return
        _save(doc.path, text.splitlines(keepends=True), lambda _: True)
        log.info("take proposal: %s has the directions of its new take: %s", shot, sorted(changes))
        for take in same:
            keep_take(p, take)


def offer_of(
    p: Project, thread: str, message: str, engine: Any, kind: str = "take"
) -> dict[str, Any]:
    """The proposal of a message (its ``kind``), with its state now.

    Raises:
        OlfError: The message has none.
    """
    for row in threads(p.root, engine=engine):
        for one in row["messages"] if row["id"] == thread else ():
            if one["id"] == message and one.get("proposal", {}).get("kind") == kind:
                found: dict[str, Any] = one["proposal"]
                return found
    what = "change" if kind in ("entry", "film") else kind
    raise OlfError(f"no proposed {what} in this message: load the thread again")


def _directions(p: Project, view: dict[str, Any], kind: str, starts: str | None) -> dict[str, Any]:
    """What a shot says now and what can change for a take of ``kind``, for an agent."""
    camera = view.get("camera") or {}
    bible = {key: sorted(p.of_kind(what)) for key, what in SHOT_LISTS.items()}
    lenses = (view.get("style") or {}).get("lenses") or []
    fields: dict[str, Any] = {}
    for key in FIELDS:
        if kind == "keyframe" and key in (*MOTION, *KEPT):  # a still does not move or speak
            continue
        if kind == "audio" and key != "dialogue":
            continue
        if key in KEPT:
            fields[key] = {"now": view.get(key)}
            continue
        if key in SHOT_LISTS:
            fields[key] = {"now": [row["id"] for row in view.get(key) or []], "one_of": bible[key]}
            continue
        now = view.get(key) if key == "description" else camera.get(key)
        fields[key] = {"now": now or "model" if key == "render" else now}
        if allowed := lenses if key == "lens" else CAMERA.get(key, {}).get("enum"):
            fields[key]["one_of"] = allowed
    fixed = {key: view[key] for key in KEPT if view.get(key) and key not in fields}
    fixed |= {key: camera[key] for key in FIXED if key in camera}
    if isinstance(fixed.get("template"), dict):
        fixed["template"] = fixed["template"]["id"]
    return {
        "starts_from": starts if kind == "video" and from_keyframe(view) else None,
        "directions": fields,
        "fixed": fixed,
    }


def _directed(p: Project, shot: str, changes: dict[str, Any]) -> Project:
    """The show in memory, with changed directions on a shot. No file changes."""
    new = load(p.root, hashes=p.known)
    _edited(new, shot, changes)
    return new


def _first_picture(p: Project, shot: str, take: str | None) -> str | None:
    """The keyframe that a video in the place of ``take`` starts from: the first picture of
    ``take``, or the chosen keyframe when the director approved it after ``take`` was made, or
    when the shot has no such take yet.
    Never a rejected one; with none left, None: the render draws a new one.

    A chosen keyframe with no approval is no newer decision: **Withdraw approval** leaves
    ``select.keyframe`` as it is, so the files cannot tell the two apart.

    Bugs fixed (first occurrences, reviews of #954 on 2026-12-24 and 25, 0 reports, COREPRODUC-953):
    it was always the chosen one, so after a take with a new picture the next note paid for a take
    with the old picture; and a chosen keyframe that was rejected, or whose approval was withdrawn,
    came back.
    """
    made = p.docs[take].data if take else {}
    chosen: str | None = (p.docs[shot].data.get("select") or {}).get("keyframe")
    own = str((made.get("inputs") or {}).get("first_frame") or "")
    first = p.docs[own].data if own in p.docs and own.rsplit("/", 1)[0] == shot else {}
    picked = p.docs[f"{shot}/{chosen}"].data if f"{shot}/{chosen}" in p.docs else {}
    if first.get("kind") != "keyframe" or first.get("status") == "rejected":
        return None if picked.get("status") == "rejected" else chosen
    drawn, made_at = (str((d.get("provenance") or {}).get("created") or "") for d in (picked, made))
    # An approval with no time was typed in the file, or is from before 2026-12-22, when the engine
    # began to write it: it is not before the keyframe was drawn.
    approved_at = str(picked.get("approved_at") or max(drawn, "2026-12-22"))
    newer = picked.get("status") == "approved" and approved_at > made_at
    return chosen if newer else own.rsplit("/", 1)[1]


def _start_from(new: Project, shot: str, keyframe: str | None) -> None:
    """Choose the keyframe of a video render in memory. With None the render draws a new one."""
    doc = new.docs[shot]
    select = {**(doc.data.get("select") or {}), "keyframe": keyframe}
    select = {key: name for key, name in select.items() if name}
    new.docs[shot] = Doc({**doc.data, "select": select}, doc.path)  # not a change of the old data


def _edited(p: Project, shot: str, changes: dict[str, Any]) -> str:
    """The text of a shot's file with ``changes``, by the editors of the shot page and with their
    checks. They work on a copy, so the file stays. ``p`` has the changes in memory after this.

    Raises:
        OlfError: A value is not allowed, or an ID is not in the bible.
    """
    doc = p.docs[shot]
    path = doc.path
    lists = {k: value for k, value in changes.items() if k in SHOT_LISTS or k == "dialogue"}
    rest = {key: value for key, value in changes.items() if key not in lists}
    with tempfile.TemporaryDirectory(prefix="olf-take-") as tmp:
        doc.path = Path(shutil.copy(path, tmp))
        try:
            if rest:
                set_shot(p, shot, **rest)
            if lists:
                set_shot_direction(p, shot, **lists)
            return doc.path.read_text(encoding="utf-8")
        finally:
            doc.path = path


def _plan(
    p: Project,
    new: Project,
    asked: tuple[str, str, str | None],
    engine: Any,
    model: str | None = None,
    keyframe_model: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The dry run of a proposed take, and its options for ``render``.

    ``asked``: the shot, the kind of the take, and the one that it follows, or None. The models that
    made that one make the new one, so its look stays, and with None the routing picks. A model that
    is gone, or cannot do this step, gives its place to the routing of ``render``. The director's
    pick wins.

    Raises:
        OlfError: No connected model can make it.
    """
    shot, kind, take = asked
    made = p.docs[take].data if take else {}
    first = p.docs.get(str((made.get("inputs") or {}).get("first_frame")))
    connected = engine.routing_providers()
    usable = {m.id for m in engine.catalog().models if m.provider in connected}

    def maker(data: dict[str, Any]) -> str | None:
        name = (data.get("provenance") or {}).get("model")
        return name if name in usable else None

    options: dict[str, Any] = {"kind": kind, "engine": engine}
    picked: dict[str, Any] = {"model": model, "keyframe_model": keyframe_model}
    same: dict[str, Any] = {"model": model or maker(made)}
    same |= {"keyframe_model": keyframe_model or maker(first.data if first else {})}
    if same != picked:
        try:
            return render(new, shot, dry_run=True, **options, **same), options | same
        except OlfError as exc:
            log.info("take proposal: %s cannot use the models of %s: %s", shot, take, exc)
    return render(new, shot, dry_run=True, **options, **picked), options | picked

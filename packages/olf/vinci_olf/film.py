"""Another film of an episode: an agent proposes it, and the director uses it (COREPRODUC-1023).

``try_film`` is the agent's half (``vinci.olf_cut``): it reads the film, plays another list of clips
and sounds in memory, and puts it as a proposal in a review thread. It writes only that message.
``confirm`` is the director's half (``POST /olf/film``): no tool calls it. It writes the ``cut`` and
the ``audio`` of the episode in one save, and with ``undo`` the lines that were there before.

The agent gives the film as it must be, not steps. The engine compares it with the film of now: that
gives the words of the card, and the seconds where the film changes (``changes``).

A new sound costs money. It renders after the director confirms its price, once for each message and
place, also with two presses. It goes in the show as a cue with one take, and only then in the film.
So a render that fails changes nothing, and a sound that is made is never paid for again.
"""

from __future__ import annotations

import logging
import threading
from contextlib import AbstractContextManager
from typing import Any

from vinci_olf.cues import MAX_SECONDS, add_cue, record_cue
from vinci_olf.cut import cut_view, dialogue_take, film_lists, film_revision, play_order
from vinci_olf.edit import _pairs, clean_cut, cut_rows, list_text, set_lists, span, trim_problem
from vinci_olf.export import cues
from vinci_olf.marks import MAX_NAME, MAX_TEXT, _words
from vinci_olf.names import first_name
from vinci_olf.project import OlfError, Project, load, seconds
from vinci_olf.proposal import (
    CONFIRMING,
    attempts,
    film_sounds,
    placed,
)
from vinci_olf.recast import _conflict, _output_of
from vinci_olf.render import run_one, take_license
from vinci_olf.resolve import cue_view
from vinci_olf.retake import offer_of
from vinci_olf.sounds import HEARD, line_times, measure, sounds, take_lines
from vinci_olf.threads import post

log = logging.getLogger(__name__)
CLIP = ("clip", "take", "in", "out", "transition", "audio")  # the fields of an entry of ``clips``
SOUND = ("sound", "take", "kind", "description", "duration", "start", "volume", "duck")
NEAR = 0.05  # seconds that nobody sees or hears
LEAD = 1.0  # seconds that a preview plays before the first change
_LOCK = threading.Lock()
Rows = list[dict[str, Any]]


def try_film(
    p: Project,
    *,
    engine: Any,
    episode: Any = "",
    clips: Any = None,
    audio: Any = None,
    propose: Any = False,
    text: Any = "",
    thread: Any = "",
    agent: Any = "",
    reopen: bool = True,
) -> dict[str, Any]:
    """Read the film of an episode, try another one, or propose it. Changes no film.

    Args:
        p: The show.
        engine: The runtime, for the price of a new sound. Nothing runs.
        episode: The episode; empty: the only one that has a film.
        clips: The whole new list of clips, in order (``_cut``). None: the clips stay.
        audio: The whole new list of music and effects (``_audio``). None: they stay.
        propose: Post the new film in ``thread``, for the director to use.
        text: What the proposal says to the director.
        thread: The thread of the director's note.
        agent: The agent's name, as the Studio shows it.
        reopen: See ``threads.post``.

    Returns:
        ``episode``, ``length``, ``clips`` and ``sounds``: the film (``_film``). Without a list also
        what is not in it: ``more_takes`` (approved) and ``more_sounds``. With a list, the new film,
        and ``length_now``, ``changes`` (the words of the card), ``problems`` (what must be right
        before it can be proposed), ``notes`` (what the agent may not expect: words that a trim
        cuts, a sound that is now under another picture) and ``price`` when it has new sounds. A
        proposal adds ``thread``, ``id`` and ``proposal``.

    Raises:
        OlfError: No such episode, or nothing to propose. Nothing is written then.
    """
    episode = _episode(p, _words(episode, MAX_TEXT, "episode"))
    now = {key: cut_rows(p, episode, key) for key in ("cut", "audio")}
    view = cut_view(p, episode)
    if clips is None and audio is None:
        if propose is True:
            raise OlfError("a proposal needs clips, audio or both: the film as it must be")
        log.info("film proposal: looked at %s", episode)
        return _film(p, view) | _more(p, episode, now)
    problems: list[str] = []
    new = dict(now)
    if clips is not None:
        new["cut"] = _cut(p, episode, now["cut"], clips, problems)
    if audio is not None:
        new["audio"] = _audio(p, episode, now["audio"], audio, problems)
    after = cut_view(p, episode, new)
    changes = _changes(now, new, view, after)
    for sound in after["audio"]:
        if sound["start"] >= after["duration"] - NEAR:
            problems.append(
                f"{sound['label'][:60]!r} starts at {_clock(sound['start'])}, after the end of the "
                f"film ({_clock(after['duration'])}): give audio with another start, or without it"
            )
    out = _film(p, after) | {"length_now": round(view["duration"], 2)}
    out |= {"changes": [one["text"] for one in changes], "problems": problems}
    out["notes"] = _notes(p, now, new, view, after, moved=audio is None)
    if any("take" not in row for row in new["audio"]):
        try:
            plan = _price(p, "", new["audio"], engine)
            out["price"] = {key: plan[key] for key in ("total", "sounds", "unpriced")}
        except OlfError as exc:
            problems.append(f"{exc}: a new sound needs a connected model")
    if propose is True:
        words, thread = str(text or "").strip(), _words(thread, MAX_TEXT, "thread")
        if problems:
            raise OlfError("this film cannot be proposed yet. " + ". ".join(problems))
        if not changes:
            raise OlfError("this is the film as it is now: there is nothing to propose")
        if not words or not thread:
            raise OlfError("a proposal needs thread, and text that says what changes and why")
        offer = {"kind": "film", "episode": episode, "revision": film_revision(now)} | new
        offer["before"] = {key: list_text(p, episode, key) for key in ("cut", "audio")}
        offer |= {"changes": changes, "length": [view["duration"], after["duration"]]}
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
    log.info("film proposal: %s %s: %s, problems %s", did, episode, out["changes"], problems)
    return out


def confirm(
    p: Project,
    thread: str,
    message: str,
    *,
    engine: Any,
    lock: AbstractContextManager[Any],
    revision: str | None = None,
    undo: bool = False,
    max_total: float | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """The director's word on a proposed film: its price, use it, or bring the old one back.

    Args:
        p: The show.
        thread: The thread.
        message: The message with the proposal.
        engine: The runtime that renders the new sounds.
        lock: The lock of the show. It is held for each write, not during a render.
        revision: The film that the director saw (``at`` of the proposal). None: no check.
        undo: Put the lines back that the film had before.
        max_total: The price that the director saw. Needed when a new sound costs money.
        dry_run: Only the price of the new sounds. Nothing runs or is written.

    Returns:
        ``proposal`` with its state now. A dry run adds ``total``, ``sounds`` and ``unpriced``. A
        proposal that is in the film already, or renders, only answers with its state: a second
        press changes and pays nothing. A render that fails does not raise: ``proposal`` says why.

    Raises:
        OlfError: No such proposal, the film changed (``status`` 409), or the price. The film is as
            it was then.
    """
    key = (str(p.root), message)
    with _LOCK:
        offer = offer_of(p, thread, message, engine, "film")
        if offer["state"] == "rendering" or offer["state"] == ("open" if undo else "in_film"):
            log.info("film proposal %s: %s already", message, offer["state"])
            return {"proposal": offer}
        _fits(p, offer, revision, undo)
        paid = offer["to_make"] and not undo and not dry_run
        if paid:
            CONFIRMING.add(key)  # from here a second press sees "rendering"
    if dry_run:
        return {"proposal": offer} | _price(p, message, offer["audio"], engine)
    try:
        if paid and not _render(p, message, offer, engine, lock, max_total):
            paid = False  # a sound was not made: the card says why
            CONFIRMING.discard(key)
            return {"proposal": offer_of(p, thread, message, engine, "film")}
        with lock:
            p = load(p.root, hashes=p.known)
            _write(p, message, offer, undo)
    finally:
        if paid:
            CONFIRMING.discard(key)
    return {"proposal": offer_of(p, thread, message, engine, "film")}


def preview(p: Project, thread: str, message: str, engine: Any = None) -> dict[str, Any]:
    """The proposed film for the viewer: what an export of it gives. Writes nothing.

    Returns:
        ``cut_view`` of the proposed lists, ``sounds`` and ``captions`` (``sounds.sound_view``),
        ``from`` (the second where the preview starts: just before the first change) and ``marks``
        (the seconds of all changes).

    Raises:
        OlfError: No such proposal, or the film changed since then (``status`` 409).
    """
    offer = offer_of(p, thread, message, engine, "film")
    if offer["state"] == "stale":
        raise _conflict("The film changed since then")
    view = cut_view(p, offer["episode"], {"cut": offer["cut"], "audio": offer["audio"]})
    captions = [
        [round(a, 3), round(b, 3), words] for a, b, words in cues(view, times=line_times(p, view))
    ]
    marks = sorted({one["at"] for one in offer["changes"]})
    log.info("film proposal %s: preview of %d clips", message, len(view["clips"]))
    more = {"sounds": sounds(p, view), "captions": captions, "marks": marks}
    return view | more | {"from": max(marks[0] - LEAD, 0.0)}


def _not_approved(p: Project, offer: dict[str, Any]) -> str:
    """Why a take that a proposed film brings in cannot go in it now, or "".

    Bug fixed before release (first occurrence, found in a review, COREPRODUC-1023): a take that the
    director rejected after the proposal went into the film.
    """
    now = {row.get("take") for row in film_lists(p.docs[offer["episode"]].data)["cut"]}
    good = {key for key, doc in p.of_kind("take").items() if doc.data.get("status") == "approved"}
    bad = next((row["take"] for row in offer["cut"] if row["take"] not in now | good), "")
    fix = "approve it again, or ask for a new proposal"
    return f"{bad} is not an approved take now: {fix}" if bad else ""


def _fits(p: Project, offer: dict[str, Any], revision: str | None, undo: bool) -> None:
    """Refuse a press on a card that does not fit the film of now."""
    why = ""
    if offer["state"] == "stale":
        why = "The film changed since then"
        why += ": Undo cannot bring the old one back" if undo else ": ask for a new proposal"
    elif not undo and not offer["current"]:
        why = "A newer change of the film is proposed in this thread: use that one"
    elif revision is not None and revision != offer["at"]["revision"]:
        why = "The film changed after you opened it. Look at it again, then try again"
    elif not undo:
        why = _not_approved(p, offer)
    if why:
        raise _conflict(why)


def _write(p: Project, message: str, offer: dict[str, Any], undo: bool) -> None:
    """Write the film of a proposal, or the one from before, in one save. The show is locked.

    Raises:
        OlfError: Somebody changed the film after the last look (``status`` 409).
    """
    episode = offer["episode"]
    now = film_lists(p.docs[episode].data)
    made = film_sounds(p.root, message, offer)
    new = {"cut": offer["cut"], "audio": [placed(one) for one in made]}
    if undo:
        was = offer["revision"]
        if film_revision(now) == was:
            return  # a second press
        if now != new:
            raise _conflict("The film changed since then: Undo cannot bring the old one back")
        set_lists(p, episode, offer["before"], lambda d: film_revision(film_lists(d)) == was)
    elif now != new:
        why = _not_approved(p, offer)
        if film_revision(now) != offer["revision"]:
            why = "The film changed since then: ask for a new proposal"
        if why:
            kept = ". The new sound is made and stays in the show" if offer["to_make"] else ""
            raise _conflict(why + kept)
        clean_cut(p, new["cut"])  # a take can be gone since the proposal
        set_lists(p, episode, new, lambda d: film_lists(d) == new)
    log.info("film proposal %s: %s undo=%s", message, episode, undo)


def _render(
    p: Project,
    message: str,
    offer: dict[str, Any],
    engine: Any,
    lock: AbstractContextManager[Any],
    max_total: float | None,
) -> bool:
    """Make the new sounds of a proposed film. False: one of them failed, and its run says why.

    Raises:
        OlfError: The price is not the one that the director saw, or the first render did not start.
    """
    plan = _price(p, message, offer["audio"], engine)
    if plan["unpriced"]:
        names = ", ".join(plan["unpriced"])
        raise OlfError(f"{names} has no flat price, so there is no price to confirm")
    if max_total is None:
        raise OlfError("send max_total: the price that you saw in the dry run")
    if plan["total"] > max_total + 1e-9:
        raise OlfError(
            f"the price changed: the new sound costs ${plan['total']:.2f}, more than the "
            f"${max_total:.2f} you confirmed. Check the price again"
        )
    take_license(p)
    for row in plan["sounds"]:
        n, sound = row["sound"], offer["audio"][row["sound"]]
        operation = attempts(p.root, f"{message}/{n}", engine)[0]
        log.info("film proposal %s: renders sound %d with %s", message, n, row["model"])
        try:
            done = run_one(
                sound["kind"],
                _params(message, n, sound),
                model=row["model"],
                yes=True,
                max_total=row["price"],
                engine=engine,
                own=(operation, {"path": str(p.root), "recorded": True}),
            )
        except Exception as exc:
            if engine.store.get_run(engine._stable_run_id(operation)) is None:
                raise  # no run: nothing began
            log.warning("film proposal %s: sound %d was not made: %s", message, n, exc)
            return False
        with lock:
            p = load(p.root, hashes=p.known)
            words, length = sound["description"], seconds(sound["duration"])
            cue = add_cue(p, offer["episode"], sound["kind"], words, length)
            p = load(p.root, hashes=p.known)
            ours = {"proposal": message, "sound": n}
            record_cue(p, cue, done["output"], done["provenance"], ours)
    return True


def _params(message: str, n: int, sound: dict[str, Any]) -> dict[str, Any]:
    """The request for a new sound. It names the message, so a second try gets the same result."""
    words = {"prompt": sound["description"], "duration": seconds(sound["duration"])}
    return words | {"olf_take": f"{message}/{n}"}


def _price(p: Project, message: str, audio: Rows, engine: Any) -> dict[str, Any]:
    """What the new sounds of a film cost that have no file yet: ``total``, ``unpriced``, and for
    each of ``sounds`` its place (``sound``), ``description``, ``model`` and ``price``."""
    rows, unpriced = [], set[str]()
    for n, sound in enumerate(audio):
        if "take" in sound:
            continue
        params = _params(message, n, sound)
        plan = run_one(sound["kind"], params, dry_run=True, engine=engine)
        model = str(plan["plan"][0]["model"])
        made = bool(message and _output_of(engine, model, params))  # it ran, and was not written
        unpriced |= set() if made else set(plan["unpriced"])
        row = {"sound": n, "description": sound["description"], "model": model}
        row["label"] = plan["plan"][0]["label"]
        rows.append(row | {"price": 0.0 if made else plan["total"]})
    total = sum(row["price"] for row in rows)
    return {"total": total, "sounds": rows, "unpriced": sorted(unpriced)}


def _episode(p: Project, episode: str) -> str:
    """The episode of a call; with none, the only one that has a film.

    Raises:
        OlfError: No such episode, or it is not clear which one.
    """
    films = sorted(key for key, doc in p.of_kind("episode").items() if doc.data.get("cut"))
    if not episode and len(films) == 1:
        return films[0]
    if not episode or p.kind(episode) != "episode" or episode not in p.docs:
        raise OlfError(f"give the episode: {', '.join(films) or 'none has a film yet'}")
    if episode not in films:
        raise OlfError(f"{episode} has no film yet: an approved take goes in it by itself")
    return episode


def _cut(p: Project, episode: str, now: Rows, clips: Any, problems: list[str]) -> Rows:
    """The rows of the cut that a list of clips asks for. What is wrong goes in ``problems``.

    An entry names a clip of now by its place (``clip``) or its take, and says what is different; a
    field with None goes back to its default. Any other approved take of the episode is a new clip.
    When it takes the place of a clip of the same shot, it gets the color of that clip.
    """
    if not isinstance(clips, list) or not clips:
        problems.append("clips must be the whole list of the clips of the film, in order")
        return now
    named = [row.get("clip") for row in clips if isinstance(row, dict)]
    left = [n for n in range(len(now)) if n not in named]  # not in the new list, so far
    rows: Rows = []
    for place, entry in enumerate(clips):
        try:
            rows.append(_row(p, episode, now, place, entry, left))
        except OlfError as exc:
            problems.append(f"clips[{place}]: {exc}")
            named_now = entry.get("clip") if isinstance(entry, dict) else None
            if type(named_now) is int and 0 <= named_now < len(now):
                rows.append(now[named_now])  # so the rest of the answer is about the other entries
    for row in rows:
        shot = row["take"].rpartition("/")[0]
        was = next((n for n in left if _shot(now[n]) == shot), None)
        if row not in now and was is not None and row["take"] != now[was]["take"]:
            left.remove(was)
            row |= {"grade": now[was]["grade"]} if "grade" in now[was] else {}
    if not rows:
        problems.append("the film needs at least one clip")
    return rows or now


def _row(p: Project, episode: str, now: Rows, place: int, entry: Any, left: list[int]) -> Any:
    """One row of the new cut (``_cut``), as the file has it.

    Raises:
        OlfError: What is wrong with the entry.
    """
    if not isinstance(entry, dict) or ("clip" in entry) == ("take" in entry):
        raise OlfError("name a clip of now by its place (clip), or a take: one of the two")
    if wrong := sorted(set(map(str, entry)) - set(CLIP)):
        more = " (vinci.olf_grade changes the color)" if wrong[0] == "grade" else ""
        raise OlfError(f"no field {wrong[0][:40]!r} here{more}. These can: {', '.join(CLIP)}")
    index, take = entry.get("clip"), str(entry.get("take") or "")
    if "take" in entry:
        index = next((n for n in left if now[n].get("take") == take), None)
        if index is not None:
            left.remove(index)
    elif type(index) is not int or not 0 <= index < len(now):
        raise OlfError(f"no clip {index}: the film has clips 0 to {len(now) - 1}")
    old = dict(now[index]) if index is not None else {"take": _new_take(p, episode, take)}
    row = dict(old)
    for key in ("in", "out", "transition", "audio"):
        if key in entry:
            row[key] = entry[key]
    if index is None and "audio" not in entry:  # as an approved take that goes in by itself
        speech = dialogue_take(p, _shot(row))
        row |= {"audio": "separate"} if speech and speech["status"] == "approved" else {}
    if not place and row.get("transition") == "fade":
        if entry.get("transition") == "fade":
            raise OlfError("the first clip has nothing before it to fade from")
        del row["transition"]
    if "in" in entry and seconds(row["in"], -1) == 0:
        row.pop("in", None)
    if row.get("out") is not None and seconds(row["out"]) == 0:
        raise OlfError("out must be more than 0 s: leave the clip out of the list to remove it")
    row = clean_cut(p, [row])[0]
    if index is not None and row == clean_cut(p, [old])[0]:
        return now[index]  # as the file has it, also ``1.0s``
    if why := trim_problem(p, row):
        raise OlfError(f"{_shot(row)}: {why}")
    speech = dialogue_take(p, _shot(row))
    if entry.get("audio") == "separate" and not (speech and speech["file"]):
        raise OlfError(f"{_shot(row)} has no recorded voice: audio can only be own")
    return row


def _new_take(p: Project, episode: str, take: str) -> str:
    """A take that can go in the film of an episode.

    Raises:
        OlfError: It cannot, and why.
    """
    doc = p.of_kind("take").get(take)
    if doc is None or doc.data.get("kind") not in ("keyframe", "video"):
        raise OlfError(f"no picture or video take {take[:80] or '(empty)'} in this show")
    if take.split("/")[0] != episode:
        raise OlfError(f"{take} is a take of another episode: this is the film of {episode}")
    if doc.data.get("status") != "approved":
        raise OlfError(f"{take} is not approved: the director approves a take before the film")
    return take


def _audio(p: Project, episode: str, now: Rows, audio: Any, problems: list[str]) -> Rows:
    """The rows of the audio list that a list of sounds asks for. What is wrong goes in
    ``problems``.

    An entry names a sound of now by its place (``sound``) or its take, and says what is different.
    A new one has ``kind``, ``description``, ``duration`` and ``start``, and no take.
    """
    if not isinstance(audio, list):
        problems.append("audio must be the whole list of music and effects; [] is none")
        return now
    rows: Rows = []
    for place, entry in enumerate(audio):
        try:
            rows.append(_sound(p, episode, now, entry))
        except OlfError as exc:
            problems.append(f"audio[{place}]: {exc}")
    return rows


def _sound(p: Project, episode: str, now: Rows, entry: Any) -> dict[str, Any]:
    """One row of the new audio list (``_audio``).

    Raises:
        OlfError: What is wrong with the entry.
    """
    names = [key for key in ("sound", "take", "kind") if isinstance(entry, dict) and key in entry]
    if len(names) != 1:
        raise OlfError("name a sound of now by its place (sound), a take, or a kind for a new one")
    if wrong := sorted(set(map(str, entry)) - set(SOUND)):
        raise OlfError(f"no field {wrong[0][:40]!r} here. These can: {', '.join(SOUND)}")
    if names != ["kind"] and {"description", "duration"} & entry.keys():
        raise OlfError("a sound that is made keeps its words and its length: give kind for new one")
    old: dict[str, Any] = {}
    if names == ["sound"]:
        index = entry["sound"]
        if type(index) is not int or not 0 <= index < len(now):
            raise OlfError(f"no sound {index}: the film has {len(now)} sounds, from 0")
        old = now[index]
    elif names == ["take"]:
        take = str(entry["take"])
        if not take.startswith(f"{episode}/cue/") or take not in p.of_kind("take"):
            raise OlfError(f"no music or effect {take[:80]} in {episode}")
        same = [row for row in now if row.get("take") == take]
        old = same[0] if same else {"take": take}
    else:
        kind, words = entry["kind"], _words(entry.get("description"), MAX_TEXT, "description")
        if kind not in MAX_SECONDS or not words:
            raise OlfError("a new sound has kind music or sfx, and a description of what it is")
        length = _number(entry.get("duration"), "duration", 0.5, MAX_SECONDS[kind])
        old = {"kind": kind, "description": words, "duration": length}
    if "start" not in old and "start" not in entry:
        raise OlfError("give start: the second of the film where it begins")
    row = dict(old)
    if "start" in entry:
        start = _number(entry["start"], "start", 0, None)
        if "start" not in old or abs(start - seconds(old["start"])) > 1e-6:
            row["start"] = f"{round(start, 3):g}s"
    # What the file means when it does not say it; and for a sound that comes in, a usual start.
    loud, low = 1.0, False
    if "start" not in old:
        music = (old.get("kind") or cue_view(p, _shot(old))["kind"]) == "music"
        loud, low = (0.6, True) if music else (1.0, False)
        row |= {"volume": loud, "duck_under_dialogue": low}
    volume = _number(entry.get("volume", old.get("volume", loud)), "volume", 0, 4)
    duck = entry.get("duck", old.get("duck_under_dialogue", low))
    if not isinstance(duck, bool):
        raise OlfError("duck must be true or false")
    if volume != old.get("volume", loud):
        row["volume"] = round(volume, 3)
    if duck != old.get("duck_under_dialogue", low):
        row["duck_under_dialogue"] = duck
    return row


def _number(value: Any, name: str, least: float, most: float | None) -> float:
    number = seconds(value, -1.0)
    if not least <= number <= (most if most is not None else 86400):
        limit = f"{least:g} to {most:g}" if most is not None else f"{least:g} or more"
        raise OlfError(f"{name} must be {limit}, not {str(value)[:40]}")
    return number


def _changes(now: Any, new: Any, view: dict[str, Any], after: dict[str, Any]) -> Rows:
    """What is different in the new film: a sentence for each change (``text``, with shot IDs) and
    its second in the new film (``at``). ``out`` is the shot that leaves the film: the Studio then
    does not say that this shot is missing."""
    out: Rows = []

    def add(text: str, at: float, **more: str) -> None:
        out.append({"text": text, "at": round(min(at, after["duration"]), 3)} | more)

    old, rows, clips = now["cut"], new["cut"], after["clips"]
    was = _pairs(old, rows)
    still = _in_order(was)
    shots = [_shot(row) for row in rows]
    for n, row in enumerate(old):
        if n not in was:
            later = [k for k, w in enumerate(was) if w is not None and w > n]
            at = clips[min(later)]["start"] if later else after["duration"]
            if (shot := _shot(row)) in shots:
                add(f"{shot} plays one time less", at)
            else:
                add(f"{shot} goes out of the film", at, out=shot)
    for n, (clip, w) in enumerate(zip(clips, was, strict=True)):
        shot, at, row = clip["shot"], clip["start"], rows[n]
        place = f"before {shots[n + 1]}" if n + 1 < len(shots) else "at the end"
        if w is None:
            again = shot in shots[:n] or any(_shot(one) == shot for one in old)
            add(f"{shot} {'plays again' if again else 'comes in'} {place}", at)
            if clip["transition"] == "fade":
                add(f"A fade into {shot}", at)
            continue
        if w not in still:
            add(f"{shot} plays {place}", at)
        if row == old[w]:
            continue
        before = view["clips"][w]
        if clip["take"] != before["take"]:
            names = [str(one["take"]).rpartition("/")[2] for one in (clip, before)]
            add(f"{shot} plays its take {names[0]}, not {names[1]}", at)
        more = clip["length"] - before["length"]
        if abs(more) >= NEAR:
            later = clip["in"] - before["in"]
            text = f"{_size(more)} s {'longer' if more > 0 else 'shorter'}"
            if abs(later) < NEAR:  # the change is where the clip ends
                add(f"{shot} is {text}", at + min(clip["length"], before["length"]))
            elif abs(later + more) < NEAR:
                add(f"{shot} is {text} at its start", at)
            elif later * -(end := later + more) > 0:  # both ends go in, or both go out
                word = "shorter" if later > 0 else "longer"
                sizes = f"{_size(later)} s {word} at its start and {_size(end)} s at its end"
                add(f"{shot} is {sizes}", at)
            else:
                where = "later" if later > 0 else "earlier"
                add(f"{shot} starts {_size(later)} s {where} in its take and is {text}", at)
        elif abs(clip["in"] - before["in"]) >= NEAR:
            add(f"{shot} plays another part of its take, from {clip['in']:g} s", at)
        if n and clip["transition"] != before["transition"]:
            fade = clip["transition"] == "fade"
            add(f"A fade into {shot}" if fade else f"No fade into {shot}", at)
        if clip["audio"] != before["audio"]:
            own = clip["audio"] == "own"
            words = "its own sound, not the recorded voice"
            words = words if own else "the recorded voice, not its own sound"
            add(f"{shot} plays {words}", at)
    out += _sound_changes(now["audio"], new["audio"], view["audio"], after["audio"])
    if not out and (now["cut"] != rows or now["audio"] != new["audio"]):
        add("A very small change of the film", 0.0)  # less than ``NEAR``
    return out


def _sound_changes(old: Rows, new: Rows, before: Rows, after: Rows) -> Rows:
    """The changes of the music and the effects (``_changes``)."""
    out: Rows = []
    was = _pairs(old, new)
    for n, sound in enumerate(before):
        if n not in was:
            out.append({"text": f"{_label(sound)} goes out", "at": sound["start"]})
    for sound, w in zip(after, was, strict=True):
        name, at = _label(sound), sound["start"]
        said = []
        if w is None:
            said.append(f"{name} from {_clock(at)}")
            said[0] += ", quieter under the words" if sound["duck"] else ""
        elif (one := before[w]) != sound:
            if abs(at - one["start"]) >= NEAR:
                said.append(f"{name} starts at {_clock(at)}, not at {_clock(one['start'])}")
            if sound["volume"] != one["volume"]:
                louder = sound["volume"] > one["volume"]
                said.append(f"{name} is {'louder' if louder else 'quieter'}")
            if sound["duck"] != one["duck"]:
                words = "gets quieter under the words" if sound["duck"] else "stays as loud"
                said.append(f"{name} {words}{'' if sound['duck'] else ' under the words'}")
        out += [{"text": text, "at": at} for text in said]
    return out


def _in_order(was: list[int | None]) -> set[int]:
    """The clips of now that keep their order in the new film: the most that can. The others moved.
    Of two clips that change places, the later one in the new film keeps its place."""
    best: dict[int, int] = {}  # place in the new film -> how many are in order up to it
    for n, w in enumerate(was):
        if w is not None:
            less = [best[k] for k in best if (was[k] or 0) < w]
            best[n] = 1 + max(less, default=0)
    out, want = set[int](), max(best.values(), default=0)
    last = max((w for w in was if w is not None), default=0) + 1
    for n in reversed(best):
        w = was[n] or 0
        if best[n] == want and w < last:
            out.add(w)
            want, last = want - 1, w
    return out


def _film(p: Project, view: dict[str, Any]) -> dict[str, Any]:
    """A film as an agent reads it: ``length``, and each clip and each sound with its place.

    ``name`` is what the director calls the shot. ``in`` and ``out`` are seconds of the take's file,
    ``start`` is a second of the film. ``says``: the lines of the clip. With the recorded voice
    (``audio`` separate) each has ``from`` and ``to``, in seconds after the clip starts, because the
    voice starts with its clip. With its own sound, ``voice`` has the parts of the file with a
    voice.
    """
    order = play_order(p, view["episode"])
    names = {k: first_name(doc.data.get("name"), k) for k, doc in p.of_kind("character").items()}
    clips = []
    for n, clip in enumerate(view["clips"]):
        row: dict[str, Any] = {"clip": n} | _place(p, order, clip["take"])
        row |= {"start": round(clip["start"], 2), "length": round(clip["length"], 2)}
        row |= {"in": round(clip["in"], 2), "out": round(clip["out"], 2)}
        real = span(p, {"take": clip["take"]})[2]
        row |= {"file_length": round(real, 2)} if real else {"still": True}
        row |= {"transition": clip["transition"], "audio": clip["audio"]}
        heard = _lines(p, clip)
        says = heard if clip["audio"] == "separate" and heard else clip["dialogue"]
        row["says"] = [
            {"who": names.get(str(line.get("speaker")), str(line.get("speaker") or ""))}
            | {"words": str(line.get("words") or line.get("line") or "")}
            | ({"from": line["time"], "to": line["end"]} if "time" in line else {})
            for line in says
        ]
        if clip["audio"] == "own" and row["says"] and (parts := _talk(p, clip)):
            row["voice"] = parts
        if _silent(p, clip):
            row["silent"] = True
        speech = clip["dialogue_take"]
        row["recorded_voice"] = bool(speech and speech.get("file"))
        clips.append(row)
    rows = [
        {
            "sound": n,
            **({"take": one["take"]} if one["take"] else {"new": True}),
            **{key: one[key] for key in ("kind", "label", "start", "length", "volume", "duck")},
        }
        for n, one in enumerate(view["audio"])
    ]
    length = {"episode": view["episode"], "length": round(view["duration"], 2)}
    return length | {"clips": clips, "sounds": rows}


def _more(p: Project, episode: str, now: Any) -> dict[str, Any]:
    """The approved takes and the made sounds of an episode that are not in its film. A still only
    when nothing else of its shot is approved: each video has one."""
    used = {row.get("take") for row in [*now["cut"], *now["audio"]]}
    moving = {
        take.rpartition("/")[0]
        for take, doc in p.of_kind("take").items()
        if doc.data.get("kind") == "video" and doc.data.get("status") == "approved"
    }
    order, out, spare = play_order(p, episode), [], []
    for take, doc in sorted(p.of_kind("take").items()):
        if take in used or take.split("/")[0] != episode:
            continue
        kind, shot = doc.data.get("kind"), take.rpartition("/")[0]
        if "/cue/" in take:
            try:
                cue = cue_view(p, shot)
            except OlfError:
                continue
            words = {"kind": cue["kind"], "label": cue["description"]}
            length = seconds(doc.data.get("duration"))
            spare.append({"take": take} | words | {"length": round(length, 2)})
        elif kind == "keyframe" and shot in moving:
            continue
        elif kind in ("keyframe", "video") and doc.data.get("status") == "approved":
            real = seconds(doc.data.get("duration"))
            row = {"file_length": round(real, 2)} if kind == "video" else {"still": True}
            out.append(_place(p, order, take) | row)
    return {"more_takes": out, "more_sounds": spare}


def _place(p: Project, order: list[str], take: str) -> dict[str, Any]:
    """A take for an agent: its ID, the ``name`` that the director knows its shot by, and what the
    shot shows."""
    shot = take.rpartition("/")[0]
    name = {"name": f"Shot {order.index(shot) + 1:02d}"} if shot in order else {}
    words = p.docs[shot].data.get("description") if shot in p.docs else ""
    return name | {"take": take, "shows": str(words or "")[:200]}


def _lines(p: Project, clip: dict[str, Any]) -> Rows:
    """The lines of the recorded voice of a clip, with their seconds after the clip starts."""
    speech = clip["dialogue_take"]
    if clip["audio"] != "separate" or not speech or not speech.get("file"):
        return []
    return list(take_lines(p, speech["take"], clip["dialogue"])["lines"])


def _talk(p: Project, clip: dict[str, Any]) -> list[list[float]]:
    """The parts of a clip's own file with a voice, in seconds of the file."""
    if clip["kind"] != "video" or clip["missing"]:
        return []
    row = measure(p, clip["file"])
    return [[round(a, 2), round(b, 2)] for a, b in row["talk"]] if row else []


def _silent(p: Project, clip: dict[str, Any]) -> bool:
    """True when a clip has only its own sound, and nobody can hear one in its file."""
    if clip["audio"] != "own" or clip["missing"]:
        return False
    row = measure(p, clip["file"]) if clip["kind"] == "video" else {"peaks": []}
    return row is not None and max(row["peaks"], default=0) < HEARD


def _lost(p: Project, clip: dict[str, Any]) -> dict[str, str]:
    """The words of a clip that its trim cuts: what is lost, and a sentence about it."""
    shot = clip["shot"]
    if clip["audio"] == "separate":
        return {
            line["words"]: f"{shot} ends before its voice: {line['words'][:80]!r} lasts until "
            f"{line['end']:g} s after the clip starts, and the clip lasts {clip['length']:g} s"
            for line in _lines(p, clip)
            if line["end"] > clip["length"] + NEAR
        }
    if not clip["dialogue"]:
        return {}
    return {
        f"{a}-{b}": f"{shot}: the trim cuts a part where somebody speaks ({a:g} to {b:g} s of the "
        "take)"
        for a, b in _talk(p, clip)
        if a < clip["in"] - NEAR or b > clip["out"] + NEAR
    }


def _notes(
    p: Project, now: Any, new: Any, view: dict[str, Any], after: dict[str, Any], *, moved: bool
) -> list[str]:
    """What the agent may not expect of its new film: words that nobody hears now, or that a trim
    cuts now, and that were there before, and with ``moved`` each sound that is under another
    picture now."""
    out = []
    was = _pairs(now["cut"], new["cut"])
    for clip, w in zip(after["clips"], was, strict=True):
        if w is not None and new["cut"][clip["index"]] == now["cut"][w]:
            continue
        before = view["clips"][w] if w is not None else None
        if clip["dialogue"] and _silent(p, clip) and not (before and _silent(p, before)):
            out.append(f"{clip['shot']}: its own take has no sound, so nobody hears its words")
        old = _lost(p, before) if before else {}
        out += [text for key, text in _lost(p, clip).items() if key not in old]
    for sound in after["audio"] if moved else ():
        under = [_under(film, sound["start"]) for film in (view, after)]
        if under[0] != under[1]:
            out.append(
                f"{_label(sound)} still starts at {_clock(sound['start'])}. That was in {under[0]} "
                f"and is now in {under[1]}: give audio too when it must move with the picture"
            )
    return out


def _under(view: dict[str, Any], second: float) -> str:
    """The shot that a film shows at a second."""
    shown = [clip["shot"] for clip in view["clips"] if clip["start"] <= second + 1e-6]
    return shown[-1] if shown and second < view["duration"] else "no picture"


def _size(value: float) -> str:
    """Seconds without a sign, for a sentence: ``1.2``, ``2``, ``0.06``."""
    return f"{abs(value):.{1 if abs(value) >= 0.1 else 2}f}".removesuffix(".0")


def _shot(row: dict[str, Any]) -> str:
    return str(row.get("take") or "").rpartition("/")[0]


def _label(sound: dict[str, Any]) -> str:
    """The words of a sound for a sentence: the first letter large, at most 60 characters."""
    words = " ".join(str(sound["label"]).split()).rstrip(".")
    words = words if len(words) <= 60 else words[:59].rstrip() + "…"
    return words[:1].upper() + words[1:]


def _clock(second: float) -> str:
    """``0:21``, and ``0:21.5`` when it is not a whole second."""
    tenths = round(second * 10)
    rest = f".{tenths % 10}" if tenths % 10 else ""
    return f"{tenths // 600}:{tenths // 10 % 60:02d}{rest}"

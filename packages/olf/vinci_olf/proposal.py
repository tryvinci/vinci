"""What an agent proposes: for one clip of the cut a color grade (COREPRODUC-906) or a new take of
its shot with changed directions (``kind: take``, COREPRODUC-910, ``vinci_olf.retake``), the next
take of a shot that no clip has to play (``shot`` and ``makes``, COREPRODUC-1012), or a changed
bible entry with new takes of each shot that uses it (``kind: entry``, COREPRODUC-912,
``vinci_olf.recast``). Two are for an entry of the show's world and make no take
(``vinci_olf.entries``, COREPRODUC-1024): ``kind: picture``, a picture that the director gave as the
picture of an entry, and ``kind: new``, something new that is in no shot yet. Or for the whole film
of an episode: another cut and other sounds (``kind: film``, COREPRODUC-1023, ``vinci_olf.film``).
Or the next step of the show (``STEPS``, ``vinci_olf.steps``): ``kind: make``, pictures, videos or
voices, ``kind: approve``, takes for the director to approve, and ``kind: start``, threads for the
director to start (COREPRODUC-1060).

A proposal is a field of a message in a review thread (``vinci_olf.threads``). It changes no cut:
the director accepts it with ``PATCH /olf/cut``. Its state is never stored: the cut, the take files,
the shot or the entry, and the runs of the renders say it.
"""

from __future__ import annotations

import filecmp
import re
from itertools import count
from pathlib import Path
from typing import Any

from vinci_olf.cut import PREFIX, film_lists, film_revision, revision_of
from vinci_olf.edit import KEPT
from vinci_olf.grade import clean_grade, read_grade
from vinci_olf.project import KINDS, find, first_picture, own_fields, pictures_of, read, seconds

# The directions that a proposed take can change. The cut reads `duration` and `dialogue` (a clip's
# length, the subtitles), so the older takes keep theirs (`edit.keep`) and the film stays as it is.
# Not here: `template` and `canvas`, which choose how a shot is made. `render` is: a video model, or
# a free camera move over the picture (COREPRODUC-1064).
MOVE = ("move", "direction", "amount", "ease", "hold_start", "hold_end", "center", "render")
CAMERA = ("framing", "angle", "lens", *MOVE)
FIELDS = ("description", *CAMERA, "characters", "props", *KEPT)
WORLD = ("picture", "new")  # the kinds that make no take
STEPS = ("make", "approve", "start", "connect", "delete", "import", "run")  # kinds of a step
PARTS = ("character", "location", "prop", "episode", "scene", "shot")  # what a thread can be about
CONFIRMING: set[tuple[str, str]] = set()  # (show, message) of each confirm that runs now
# The same for a step: which one is in work (``now``), its number (``n``) and how many (``of``).
WORKING: dict[tuple[str, str], dict[str, Any]] = {}
FOLDERS = {"char": "characters", "loc": "locations", "prop": "props"}  # bible/, by the ID's start
# The fields of a bible entry that can change: words that a render uses. A field inside has a dot.
ENTRY_FIELDS = re.compile(
    r"description|(forms|outfits)\.[a-z0-9-]+\.description|look\.[a-z0-9_-]+|negative"
)


def make(
    episode: str, rows: list[dict[str, Any]], index: int, output: str, offer: dict[str, Any]
) -> dict[str, Any]:
    """A proposal for clip ``index`` of an episode's cut ``rows``, as the thread file keeps it.

    ``offer`` is what it proposes: ``grade`` and ``before``, or the fields of ``kind: take``.

    A cut row has no ID. So the clip is named by its take, the take's file (``output``), and which
    play of that take it is (``nth`` ``of``), with its trim to tell two plays apart.
    """
    row = rows[index]
    plays = _plays(rows, row["take"])
    clip = {"index": index, "take": row["take"], "output": output}
    clip |= {"nth": plays.index(index) + 1, "of": len(plays)}
    clip |= dict(zip(("in", "out"), _trim(row), strict=True))
    seen = {"episode": episode, "clip": clip, "revision": revision_of(rows)}
    return seen | offer


def target(row: dict[str, Any]) -> tuple[str, str]:
    """The shot of a proposal, and how the names of its new takes start (``kf``, ``v``, ``a``)."""
    if "shot" in row:
        return row["shot"], PREFIX[row["makes"]]
    shot, _, name = row["clip"]["take"].rpartition("/")
    return shot, re.sub(r"\d+$", "", name)


def shots_of(row: dict[str, Any]) -> list[str]:
    """The shots that a proposal is about: none for a film, a step, or an entry that makes no
    take."""
    if row.get("kind") in ("film", *STEPS, *WORLD):
        return []
    return list(row["shots"] if row.get("kind") == "entry" else [target(row)[0]])


def newer(row: Any) -> bool:
    """True for a proposal that version 0.5.1 does not know: another film, a step, a shot in place
    of a clip, a new length or dialogue, a field that the entry did not have, a look that no take
    shows or that has the words of now, or a kind of ``WORLD``. It hides a thread that has one in
    ``proposal`` (``threads._stored``)."""
    if row.get("kind") in ("film", *STEPS, *WORLD):
        return True
    if row.get("kind") == "entry":
        same = row.get("before") == row.get("changes")
        return same or not row.get("shots") or None in (row.get("before") or {}).values()
    changes = row.get("changes") or {}
    return row.get("kind") == "take" and ("shot" in row or not changes.keys().isdisjoint(KEPT))


def whole(row: dict[str, Any]) -> bool:
    """True when a proposal has every field in its type. The IDs become paths, so they must be IDs.

    Raises:
        KeyError, TypeError, OlfError: It does not (``threads._whole`` catches them).
    """
    if row.get("kind") == "entry":
        return _whole_entry(row)
    if row.get("kind") in WORLD:
        kinds = (KINDS["character"], KINDS["location"], KINDS["prop"])
        given = row["kind"] == "new" or (
            isinstance(row["was"], str) and re.fullmatch(r"asset/[0-9a-f]{64}", row["file"])
        )
        return bool(given and any(re.fullmatch(kind, row["entry"]) for kind in kinds))
    if row.get("kind") == "film":
        return _whole_film(row)
    if row.get("kind") in STEPS:
        return _whole_step(row)
    if "shot" in row:
        last = row["last"]
        return bool(
            re.fullmatch(KINDS["shot"], row["shot"])
            and row["episode"] == row["shot"].split("/")[0]
            and row["makes"] in PREFIX
            and (last is None or re.fullmatch(rf"{row['shot']}/{PREFIX[row['makes']]}\d+", last))
            and _whole_take(row)
        )
    clip = row["clip"]
    return bool(
        re.fullmatch(KINDS["episode"], row["episode"])
        and re.fullmatch(KINDS["take"], clip["take"])
        and isinstance(clip["output"], str)
        and isinstance(row["revision"], str)
        and all(type(clip[key]) is int for key in ("index", "nth", "of"))
        and clip["index"] >= 0
        and 1 <= clip["nth"] <= clip["of"]
        and all(type(clip[key]) in (int, float) and clip[key] >= 0 for key in ("in", "out"))
        and (_whole_take(row) if "kind" in row else _whole_grade(row))
    )


def _whole_grade(row: dict[str, Any]) -> bool:
    same = all(clean_grade(row[key]) == row[key] for key in ("grade", "before"))
    return same and row["grade"] != row["before"]


def _whole_take(row: dict[str, Any]) -> bool:
    new, old = row["changes"], row["before"]
    return bool(
        row["kind"] == "take"
        and (new or "shot" in row)
        and set(new) == set(old) <= set(FIELDS)
        and all(new[key] != old[key] for key in new)
        and row.get("new_keyframe", True) is True
    )


def _whole_entry(row: dict[str, Any]) -> bool:
    new, old = row["changes"], row["before"]
    kinds = (KINDS["character"], KINDS["location"], KINDS["prop"], "style")
    return bool(
        any(re.fullmatch(kind, row["entry"]) for kind in kinds)
        and new
        and set(new) == set(old)
        and all(ENTRY_FIELDS.fullmatch(key) for key in new)
        # The words of now, for another picture only: the agent wrote them in the plan before.
        and (all(new[key] != old[key] for key in new) or (new == old and row.get("pictures")))
        and all(isinstance(path, str) for path in row.get("pictures", []))
        and isinstance(row["shots"], list)
        and all(re.fullmatch(KINDS["shot"], shot) for shot in row["shots"])
    )


def _whole_film(row: dict[str, Any]) -> bool:
    cut, audio = row["cut"], row["audio"]
    return bool(
        re.fullmatch(KINDS["episode"], row["episode"])
        and all(isinstance(text, str) for text in (row["revision"], *row["before"].values()))
        and set(row["before"]) == {"cut", "audio"}
        and cut
        and all(re.fullmatch(KINDS["shot"], one["take"].rpartition("/")[0]) for one in cut)
        and all(re.fullmatch(KINDS["take"], one["take"]) for one in [*cut, *audio] if "take" in one)
        and all(
            one["kind"] in ("music", "sfx")
            and isinstance(one["description"], str)
            and seconds(one["duration"]) > 0
            for one in audio
            if "take" not in one
        )
        and row["changes"]
        and all(isinstance(one["text"], str) and one["at"] >= 0 for one in row["changes"])
        and len(row["length"]) == 2
        and min(row["length"]) >= 0
    )


def part(key: Any) -> bool:
    """True for the ID of a part of a show that a thread can bring to its end (``of``)."""
    return isinstance(key, str) and any(re.fullmatch(KINDS[kind], key) for kind in PARTS)


def _whole_step(row: dict[str, Any]) -> bool:
    if row["kind"] == "connect":
        return isinstance(row["provider"], str)
    if row["kind"] == "import":
        return True
    if row["kind"] == "run":
        said = [row[key] for key in ("skill", "name", "model", "makes")]
        return isinstance(row["inputs"], dict) and all(isinstance(word, str) for word in said)
    if row["kind"] == "delete":
        given = [one[key] for one in row["what"] for key in ("id", "name", "about")]
        return bool(given) and all(isinstance(word, str) for word in given)
    if row["kind"] == "start":
        words = (one[key] for one in row["threads"] for key in ("title", "text"))
        return bool(
            row["threads"]
            and all(isinstance(word, str) and word for word in words)
            and all(part(key) for one in row["threads"] for key in one["of"])
        )
    if row["kind"] == "approve":
        given = row["takes"]
        return bool(given) and all(re.fullmatch(KINDS["take"], take) for take in given)
    kinds = [KINDS["shot"]]
    if row["makes"] == "picture":
        kinds = [KINDS["character"], KINDS["location"], KINDS["prop"]]
    new = row.get("changes", {})  # other directions, by shot
    return bool(
        row["makes"] in ("picture", *PREFIX)
        and row["of"]
        and all(any(re.fullmatch(kind, one) for kind in kinds) for one in row["of"])
        and all(isinstance(was, str) for was in row["of"].values())
        and isinstance(row.get("model", ""), str)
        and (not new or (row["makes"] in PREFIX and set(new) <= set(row["of"])))
        and all(one["changes"] and _whole_take({"kind": "take", **one}) for one in new.values())
    )


def add_state(root: Path, messages: list[dict[str, Any]], engine: Any = None) -> None:
    """Put ``state``, ``at`` and ``current`` on each proposal of a thread's messages.

    ``state`` of a grade: ``open`` (the clip has the grade from before the proposal), ``in_film``
    (it has the proposed one) or ``stale`` (the clip or its take is gone or changed, or it has a
    third grade). A take has more of them, and ``new_take`` and ``why`` (``_take_state``).
    ``at``: the clip's place and the cut's revision now, for ``PATCH /olf/cut``; None when stale.
    ``current``: no newer proposal in this thread is for the same clip (a take: the same shot; an
    entry: the same entry; a film: the same episode; a step: the thread has one at a time). An entry
    has other fields in place of ``at`` (``_entry_state``), and so have a film (``_film_state``) and
    a step (``_step_state``).

    Reads the episode file, the take files and the shot's file only, each parsed again only when it
    changed. ``engine`` has the runs of the renders; without one, a render shows only when it ended.
    """
    newer = set()
    ends = {message.get("answers"): message for message in messages}
    for message in reversed(messages):
        if not (row := message.get("proposal")):
            continue
        entry, film = row.get("kind") == "entry", row.get("kind") == "film"
        clip = row.get("clip", {})
        if film:
            key = ("film", row["episode"], "")
        elif row.get("kind") in STEPS:
            key = ("step", "", "")
        elif "kind" in row:
            key = (row["kind"], *((row["entry"], "") if "entry" in row else target(row)))
        else:
            key = (row["episode"], clip["take"], clip["nth"])
        row["current"] = key not in newer and not message.get("replaced_by")
        if row["current"]:
            newer.add(key)
        if entry:
            _entry_state(root, message["id"], row, engine)
            continue
        if film:
            _film_state(root, message["id"], row, engine)
            continue
        if row.get("kind") in STEPS:
            _step_state(root, message["id"], row, ends.get(message["id"]))
            continue
        if row.get("kind") in WORLD:
            _world_state(root, row)
            continue
        rows = _file(root / "episodes" / row["episode"] / "episode").get("cut")
        rows = rows if isinstance(rows, list) else []
        if "kind" in row:
            index = _take_state(root, message["id"], row, rows, engine)
        else:
            index = _find(root, rows, clip)
            grade = read_grade(rows[index]) if index is not None else None
            same = {"in_film": row["grade"], "open": row["before"]}
            states = [name for name, value in same.items() if index is not None and value == grade]
            row["state"] = states[0] if states else "stale"
        fits = index is not None and row["state"] != "stale"
        row["at"] = {"clip": index, "revision": revision_of(rows)} if fits else None


def _take_state(
    root: Path, message: str, row: dict[str, Any], rows: list[Any], engine: Any
) -> int | None:
    """Put ``state``, ``new_take`` and ``why`` on a proposed take. Returns its clip's place now.

    - ``open``: the shot still has the directions that the proposal saw.
    - ``rendering``: the director confirmed the price. ``why`` when the render waits for something,
      and ``run`` (its ID) when that is an approval on the Cost page.
    - ``ready``: ``new_take`` is there, and the clip plays the old take.
    - ``in_film``: the clip plays ``new_take``.
    - ``failed``: no take was made (``why``). The director can confirm again.
    - ``stale``: the clip or its take is gone, or the shot has other directions now.

    A proposal for a shot has no clip, so its place is None. When ``new_take`` is there, the
    director approves or rejects it: ``ready``, then ``approved`` or ``rejected``. One that changes
    nothing in the shot is ``stale`` also when the shot got another take of that kind since.

    Bug fixed before release (first occurrence, found with a real agent, COREPRODUC-1042): one with
    changed directions was stale then too. An agent proposed a new look of a street, and with it a
    new picture of the shot; the first one drew the shot again, so nobody could use the second.

    The new take is the one whose file names the message (``extensions.x-vinci.proposal``): only
    the render of this proposal writes that.
    """
    shot, kind = target(row)
    row["new_take"] = new = _made(root, shot, kind, message)
    index, why = _find(root, rows, row["clip"], new) if "clip" in row else None, ""
    if new and "shot" in row:
        said = _file(root / "takes" / new).get("status")
        state = said if said in ("approved", "rejected") else "ready"
    elif new:
        plays = rows[index]["take"] if index is not None else ""
        state = "stale" if index is None else "in_film" if plays == new else "ready"
    elif (str(root), message) in CONFIRMING:
        state = "rendering"
    else:
        run = attempts(root, message, engine)[1]
        state, why = _run_state(run, engine)
        if run and run["state"] == "awaiting_approval":
            row["run"] = run["id"]
        if state != "rendering":
            data = _shot(root, shot)
            here = index is not None
            if "shot" in row:
                here = bool(data)
                if not row["changes"]:  # the shot as it is written: a take since did that already
                    here = here and _last(root, shot, kind) == row["last"]
            same = stated(data, row["changes"]) == row["before"]
            state = state if here and same else "stale"
    row["state"], row["why"] = state, why if state in ("rendering", "failed") else ""
    return index


def _step_state(root: Path, message: str, row: dict[str, Any], end: dict[str, Any] | None) -> None:
    """Put ``state``, ``made`` and ``left`` on an offered step. ``end`` is the message that ends it.

    - ``open``: it waits for the director. After a restart in the middle it waits for the rest.
    - ``rendering``: it is at work, and ``work`` says how far (``WORKING``). It is ``current`` then,
      also when the thread has a newer one.
    - ``done``: all that it names is made, or approved.
    - ``over``: a later message ends it (``answers``) and something is left: the director said not
      now, or its work ended.
    - ``stale``: nothing that it names is in the show, or waits, any more.

    ``made``: the new take (or picture) by the shot (or entry) that it names; of an approval, the
    approved takes; of threads, the ID of each one that the director started, by its place in
    ``threads``. ``left``: what a press would still make or approve, or the places of the threads
    that it would start.
    """
    if row["kind"] in ("connect", "delete", "import", "run"):  # only its end says how it stands
        done = (end or {}).get("event") == "done"
        ids = [one["id"] for one in row["what"]] if row["kind"] == "delete" else [row["kind"]]
        row["made"], row["left"] = (ids, []) if done else ([], ids)
        row["state"] = "done" if done else "over" if end else "open"
        if work := WORKING.get((str(root), message)):
            row["state"], row["work"], row["current"] = "rendering", dict(work), True
        return
    if row["kind"] == "start":
        begun = (end or {}).get("started", [])
        row["made"] = {str(n): thread for n, thread in enumerate(begun) if thread}
        row["left"] = [str(n) for n in range(len(row["threads"])) if str(n) not in row["made"]]
        row["state"] = "done" if row["made"] else "over" if end else "open"
        return
    if row["kind"] == "approve":
        files = {take: _file(root / "takes" / take) for take in row["takes"]}
        row["made"] = [take for take, data in files.items() if data.get("status") == "approved"]
        decided = ("approved", "rejected")
        row["left"] = [t for t, data in files.items() if data and data.get("status") not in decided]
    else:
        there, now = {}, {}
        for one in row["of"]:
            if row["makes"] == "picture":
                there[one] = entry_file(root, one)[1]
                now[one] = first_picture(one, there[one])
            else:
                there[one] = _shot(root, one)
                now[one] = _last(root, one, PREFIX[row["makes"]]) or ""
        row["made"] = {one: new for one, new in now.items() if new and new != row["of"][one]}
        row["left"] = [one for one in row["of"] if there[one] and one not in row["made"]]
    if work := WORKING.get((str(root), message)):
        row["state"], row["work"], row["current"] = "rendering", dict(work), True
    elif row["left"]:
        row["state"] = "over" if end else "open"
    else:
        row["state"] = "done" if row["made"] else "stale"


def _world_state(root: Path, row: dict[str, Any]) -> None:
    """Put ``state`` on a proposal that makes no take.

    A picture: ``picture_state``, and ``src`` is its file in the show. Something new is ``open``
    (words only), ``used`` (it has a picture) or ``stale`` (it is out of the show).
    """
    if row["kind"] == "new":
        data = entry_file(root, row["entry"])[1]
        row["state"] = "stale" if not data else "used" if pictures_of(data) else "open"
        return
    given = _given(root, row["file"])
    row["src"] = given.relative_to(root).as_posix() if given else None
    row["state"] = picture_state(root, row)


def picture_state(root: Path, row: dict[str, Any]) -> str:
    """``used``: the first picture of the entry has the bytes of the proposed one. ``open``: it is
    the picture from before (``was``). ``stale``: a third one.

    Bug fixed before release (first occurrence, found in a review, COREPRODUC-1024): the lock file
    said whose picture it is, and it has one row for the same bytes. With one picture for two
    entries, the first card said that its entry has another picture, and its Undo was refused.
    """
    home, data = entry_file(root, row["entry"])
    ref, given = first_picture(row["entry"], data), _given(root, row["file"])
    now = home / ref if ref and ".." not in ref else None
    if ref == row["file"] or (given and now and now.is_file() and filecmp.cmp(now, given, False)):
        return "used"
    return "open" if data and ref == row["was"] else "stale"


def _given(root: Path, asset: str) -> Path | None:
    """The file of a picture that is on a note of the show."""
    files = (root / "threads" / "files").glob(f"{asset.removeprefix('asset/')}.*")
    return next(files, None)


def _entry_state(root: Path, message: str, row: dict[str, Any], engine: Any) -> None:
    """Put ``state``, ``why``, ``renders``, ``clips`` and ``revisions`` on a proposed bible entry.

    ``renders`` has a row for each shot that the director confirmed, in the order of the renders:
    ``shot``, ``state``, ``new_take``, ``clips`` (how many clips of the cut show the shot),
    ``clip`` (the place of the first one), ``old`` (the take that it plays, or played before **Use
    in film**), ``why``, and ``run`` when it waits on the Cost page. A shot is ``waiting`` (its
    render comes later), ``rendering``, ``ready`` (its clips play another take), ``in_film`` (they
    all play the new one, or no clip shows the shot) or ``failed``. ``clips``: for each shot of the
    proposal, how many clips show it. ``revisions``: the cut of each episode now.

    ``state`` of the whole, the first that fits:

    - ``rendering``: at least one render is not at its end.
    - ``stale``: the entry has a third text now: not the one from before, nor the proposed one.
      Not when each new take is in the film: then there is nothing left to decide.
    - ``ready``: a new take can go in the film. ``failed``: a shot has no new take, or a picture
      was not drawn (``why``).
    - ``drawn``: the new reference pictures are there and no shot is asked yet.

    - ``in_film``: nothing is left to do. ``open``: the director did not confirm yet.
    - ``used``: only for a look with no ``shots`` (no take showed the entry): the entry has it.

    ``drawn`` has each new reference picture: ``path``, ``asset`` (its hash in the runtime's store),
    ``file`` (in the show, once the entry had it) and ``old``, the file of the picture that it takes
    the place of. Each is None when the show does not have that file. ``worn``: see ``_worn``.
    """
    _, runs, held = tried(root, message, engine)
    busy = (str(root), message) in CONFIRMING
    renders: list[dict[str, Any]] = []
    cuts: dict[str, list[Any]] = {}
    row["clips"] = {}
    # Without the runs (another process), a take that names the message says what was made.
    for shot in dict.fromkeys([*(step for step in runs if "/" in step), *row["shots"]]):
        new = _made(root, shot, "v", message) or _made(root, shot, "kf", message)
        episode = shot.split("/", 1)[0]
        if episode not in cuts:
            rows = _file(root / "episodes" / episode / "episode").get("cut")
            cuts[episode] = rows if isinstance(rows, list) else []
        places = shot_plays(cuts[episode], new or shot)
        plays = [str(cuts[episode][n]["take"]) for n in places]
        row["clips"][shot] = len(plays)
        if not new and shot not in runs:
            continue
        was = ((runs.get(shot) or {}).get("olf") or {}).get("was") or []
        one = {"shot": shot, "new_take": new, "why": "", "clips": len(plays)}
        one["clip"] = places[0] if places else None
        one["old"] = next((take for take in [*plays, *was] if take != new), None)
        if new:
            one["state"] = "in_film" if all(take == new for take in plays) else "ready"
        elif (run := runs[shot]) is None:
            one["state"] = "waiting" if busy else "failed"
            one["why"] = "" if busy else held.get(shot) or "Vinci stopped before this shot."
        else:
            one["state"], one["why"] = _run_state(run, engine)
            if one["state"] == "open":  # its take was deleted
                continue
            if run["state"] == "awaiting_approval":
                one["run"] = run["id"]
        renders.append(one)
    waits = [run for step, run in runs.items() if run and run["state"] == "awaiting_approval"]
    states = {one["state"] for one in renders}
    now = entry_says(entry_file(root, row["entry"])[1], row["changes"])
    if busy or waits or "rendering" in states:
        state = "rendering"
    elif now not in (row["before"], row["changes"]) and states != {"in_film"}:
        state = "stale"
    else:
        order = ("ready", "failed", "in_film")
        state = next((name for name in order if name in states), "open")
    pictures = {step: run for step, run in runs.items() if "/" not in step}
    done = {step: run for step, run in pictures.items() if (run or {}).get("state") == "completed"}
    row["state"], row["renders"], row["why"] = state, renders, ""
    lock = _file(root / "assets" / "lock") if done else {}
    row["drawn"] = [
        {
            "path": step,
            "asset": (asset := str(run["nodes"]["i2i"]["output"])),
            "old": _locked(root, lock, entry_job(run).get("old", ""))
            or _there(root, entry_job(run).get("old_file")),
            "file": _locked(root, lock, asset),
        }
        for step, run in done.items()
        if run
    ]
    row["worn"] = _worn(root, row, lock)
    if state == "open" and pictures:  # the first step ran, and no shot is asked yet
        lost = next((step for step in pictures if step not in done), None)
        row["state"] = "failed" if lost else "drawn"
        if lost:
            row["why"] = _run_state(pictures[lost], engine)[1] or held.get(lost, "")
    if not row["shots"] and row["state"] in ("open", "drawn"):  # one free step in place of renders
        row["state"] = {"new": "used", "": "stale"}.get(row["worn"], row["state"])
    if waits:  # a reference picture or a shot
        row["why"], row["run"] = _run_state(waits[0], engine)[1], waits[0]["id"]
    row["revisions"] = {episode: revision_of(rows) for episode, rows in cuts.items()}


def _locked(root: Path, lock: dict[str, Any], digest: str) -> str | None:
    """The file in the show of a picture that the lock file knows, or None when it is not there."""
    row = lock.get(f"asset/{digest}")
    return _there(root, row.get("uri") if isinstance(row, dict) else "")


def _there(root: Path, uri: Any) -> str | None:
    """A file of the show by its path in it, or None when it is not there."""
    uri = str(uri or "")
    return uri if uri and ".." not in uri.split("/") and (root / uri).is_file() else None


def _worn(root: Path, row: dict[str, Any], lock: dict[str, Any]) -> str:
    """Which look a bible entry has now: ``new`` or ``old`` (its words and each drawn picture).

    "" when a person changed one of them since. The film can play the other look: **Undo** changes
    the film only. With the old pictures the look is the old one, also when the new words are there
    already: an agent can write them in the plan first."""
    home, data = entry_file(root, row["entry"])
    says = entry_says(data, row["changes"])
    if says not in (row["before"], row["changes"]):
        return ""
    drawn = {one["path"]: one for one in row["drawn"]}
    refs = entry_says(data, dict.fromkeys([*row.get("pictures", []), *drawn]))
    if any(ref and path not in drawn for path, ref in refs.items()):
        return "old"  # a picture of it is not drawn yet

    def has(path: str, want: str | None) -> bool:
        ref = str(refs[path] or "").partition("#")[0]
        have = lock.get(ref) if ref.startswith("asset/") else None
        now = root / str(have["uri"]) if isinstance(have, dict) else home / ref
        # The lock file has one row for the same bytes, so two files can be the same picture.
        return bool(want and now.is_file() and filecmp.cmp(now, root / want, False))

    if says == row["changes"] and all(has(path, one["file"]) for path, one in drawn.items()):
        return "new"
    return "old" if all(has(path, one["old"]) for path, one in drawn.items()) else ""


def _film_state(root: Path, message: str, row: dict[str, Any], engine: Any) -> None:
    """Put ``state``, ``why``, ``at``, ``to_make`` and ``run`` on a proposed film.

    - ``open``: the film has the same clips and sounds as when the agent looked.
    - ``rendering``: the director confirmed the price of its new sounds. ``why`` and ``run`` as in
      ``_take_state``.
    - ``failed``: a new sound was not made (``why``). The director can confirm again.
    - ``in_film``: the film is the proposed one.
    - ``stale``: the film has other clips or sounds now.

    ``at``: the ``revision`` of the film now, for ``POST /olf/film``. ``to_make``: how many new
    sounds have no file yet. Each new row of ``audio`` that has one names it (``take``).
    """
    now = film_lists(_file(root / "episodes" / row["episode"] / "episode"))
    row["audio"] = made = film_sounds(root, message, row)
    left = [n for n, one in enumerate(made) if "take" not in one]
    row["at"], row["to_make"], row["why"] = {"revision": film_revision(now)}, len(left), ""
    fresh = row["at"]["revision"] == row["revision"]
    if (str(root), message) in CONFIRMING:
        row["state"] = "rendering"
    elif not left and now == {"cut": row["cut"], "audio": [placed(one) for one in made]}:
        row["state"] = "in_film"
    else:
        row["state"] = "open" if fresh else "stale"
        for n in left if fresh else ():
            run = attempts(root, f"{message}/{n}", engine)[1]
            state, why = _run_state(run, engine)
            if run and state != "open":
                row["state"], row["why"] = state, why
                row |= {"run": run["id"]} if run["state"] == "awaiting_approval" else {}
                break


def film_sounds(root: Path, message: str, row: dict[str, Any]) -> list[dict[str, Any]]:
    """The sounds of a proposed film. A new one that is made has its ``take`` too: the file of that
    take names the message and the place of the sound in the list (``extensions.x-vinci``)."""
    if all("take" in one for one in row["audio"]):
        return list(row["audio"])
    made = {}
    for path in (root / "takes" / row["episode"] / "cue").glob("*/a*.yaml"):
        ours = own_fields(_file(path.with_suffix("")))
        if ours.get("proposal") == message:
            made[ours.get("sound")] = f"{row['episode']}/cue/{path.parent.name}/{path.stem}"
    return [
        one | ({"take": made[n]} if "take" not in one and n in made else {})
        for n, one in enumerate(row["audio"])
    ]


def placed(sound: dict[str, Any]) -> dict[str, Any]:
    """A sound of a proposed film as the file of the episode has it. The words of a new one are in
    its cue, not in the list."""
    if "description" not in sound:
        return sound
    return {k: sound[k] for k in ("take", "start", "volume", "duck_under_dialogue")}


def shot_plays(rows: list[Any], take: str) -> list[int]:
    """The places in a cut whose clip shows the shot of ``take`` with a take of the same kind, or
    with any picture when ``take`` is a shot's ID."""
    parts = take.split("/")
    shot = "/".join(parts[:3])
    kind = re.sub(r"\d+$", "", parts[3]) if len(parts) > 3 else "(kf|v)"
    same = re.compile(rf"{re.escape(shot)}/{kind}\d+")
    ours = (n for n, row in enumerate(rows) if isinstance(row, dict))
    return [n for n in ours if same.fullmatch(str(rows[n].get("take") or ""))]


def tried(
    root: Path, message: str, engine: Any
) -> tuple[int, dict[str, dict[str, Any] | None], dict[str, str]]:
    """What the confirms of a proposed entry started.

    A confirm is a list of steps, in order: the entry's pictures, then the shots. Its first run
    holds that list (``steps``), so it is also there after a restart. The runtime accepts a run a
    moment before it has that record (``render._start``): until then the confirm did not start.

    Returns:
        The number of the next confirm; the last run of each step (None: it has none); and why a
        step has none, when Vinci knows it.
    """
    runs: dict[str, dict[str, Any] | None] = {}
    held: dict[str, str] = {}

    def run_of(n: int, place: int) -> dict[str, Any] | None:
        run_id = engine._stable_run_id(entry_operation(root, message, n, place))
        found: dict[str, Any] | None = engine.store.get_run(run_id)
        return found

    for n in count(1):
        first = run_of(n, 0) if engine else None
        if first is None or not first.get("olf"):
            return n, runs, held
        ours = entry_job(first)
        for place, step in enumerate(ours["steps"]):
            runs[step] = run_of(n, place) if place else first
            held[step] = (ours.get("held") or {}).get(step, "")
    raise AssertionError("unreachable")


def entry_operation(root: Path, message: str, n: int, place: int) -> str:
    """The operation ID of one step of a confirm, as in ``attempts``."""
    return f"olf-recast:{root}:{message}:{n}:{place}"


def entry_job(run: dict[str, Any]) -> dict[str, Any]:
    """What a run of a proposed entry holds about its confirm (``vinci_olf.recast.confirm``)."""
    found: dict[str, Any] = (run["olf"].get("job") or run["olf"])["retake"]
    return found


def attempts(root: Path, message: str, engine: Any) -> tuple[str, dict[str, Any] | None]:
    """The operation ID of the next render of a proposal, and the run of its last one.

    The ID names the show, the message and the attempt, and the runtime makes the run's ID from it.
    So one attempt is one run, also after a restart, and nothing about it is in the thread.
    """
    last = None
    for n in count(1):
        operation = f"olf-retake:{root}:{message}:{n}"
        run = engine.store.get_run(engine._stable_run_id(operation)) if engine else None
        if run is None:
            return operation, last
        last = run
    raise AssertionError("unreachable")


def _run_state(run: dict[str, Any] | None, engine: Any) -> tuple[str, str]:
    """How the last render of a proposal stands while its take is not there: ``(state, why)``."""
    state = (run or {}).get("state")
    if run is None or (state == "completed" and run["olf"].get("recorded")):  # its take was deleted
        return "open", ""
    if state == "awaiting_approval":
        return "rendering", "It is over a spend limit: approve or cancel it on the Cost page."
    if state == "completed":
        return "rendering", "The render is done. Its take comes in when the show loads again."
    if run["id"] in engine.executing:
        return "rendering", ""
    if state == "cancelled":
        return "failed", "You cancelled the render."
    if state != "failed":  # queued or running, and no thread of this daemon has it
        return "failed", "Vinci stopped during the render. The provider can still charge for it."
    error = run.get("error")
    text = error.get("message") if isinstance(error, dict) else error
    return "failed", str(text or "The render failed.")[:300]


def stated(shot: dict[str, Any], keys: Any) -> dict[str, Any]:
    """What a shot's file itself says for these ``FIELDS``; None: it says nothing."""
    camera = shot.get("camera")
    camera = camera if isinstance(camera, dict) else {}
    return {key: (camera if key in CAMERA else shot).get(key) for key in keys}


def entry_says(data: Any, keys: Any) -> dict[str, Any]:
    """What a bible entry's file says for these fields (``ENTRY_FIELDS``, or the place of a
    reference picture as ``references.0``); None: it says nothing."""
    found = {}
    for key in keys:
        value = data
        for step in key.split("."):
            if isinstance(value, list) and step.isdigit() and int(step) < len(value):
                value = value[int(step)]
            else:
                value = value.get(step) if isinstance(value, dict) else None
        found[key] = value
    return found


def entry_file(root: Path, entry: str) -> tuple[Path, dict[str, Any]]:
    """The folder of a bible entry and what its file says, {} for none (``project.load`` finds it
    in the same places)."""
    if entry == "style":
        return root / "bible", _file(root / "bible" / "style")
    kind, _, slug = entry.rpartition(":")[2].partition("/")
    home = root / "bible" / FOLDERS[kind]
    first = _file(home / slug / slug)
    if first.get("id") == entry:
        return home / slug, first
    others = ((one, _file(one / one.name)) for one in home.glob("*") if one.is_dir())
    return next((row for row in others if row[1].get("id") == entry), (home, {}))


def _shot(root: Path, shot: str) -> dict[str, Any]:
    """A shot as its file has it: in its scene's file, or in a file of its own."""
    episode, scene, name = shot.split("/")
    folder = root / "episodes" / episode / "scenes"
    inline = _file(folder / scene).get("shots")
    rows = [row for row in (inline if isinstance(inline, list) else []) if isinstance(row, dict)]
    return next((row for row in rows if row.get("id") == shot), _file(folder / scene / name))


def _made(root: Path, shot: str, kind: str, message: str) -> str | None:
    """The take of a shot that the render of this proposal made, by its kind (``kf``, ``v``)."""
    paths = sorted((root / "takes" / shot).glob(f"{kind}*.yaml"))
    found = (path.stem for path in paths if _made_for(path.with_suffix("")) == message)
    return next((f"{shot}/{name}" for name in found), None)


def _last(root: Path, shot: str, kind: str) -> str | None:
    """The newest take of a shot by its kind (``kf``, ``v``, ``a``), or None."""
    paths = (root / "takes" / shot).glob(f"{kind}*.yaml")
    numbers = [path.stem.removeprefix(kind) for path in paths]
    last = max((int(n) for n in numbers if n.isdigit()), default=None)
    return None if last is None else f"{shot}/{kind}{last}"


def _made_for(stem: Path) -> Any:
    """The message whose proposal a take was rendered for, or None."""
    return own_fields(_file(stem)).get("proposal")


def _find(root: Path, rows: list[Any], clip: dict[str, Any], new: str | None = None) -> int | None:
    """Where the clip of a proposal is in the cut now, or None when that is not sure.

    ``new``: the take that the proposal made; the clip can play it in place of its own.
    """
    plays = sorted(_plays(rows, clip["take"]) + (_plays(rows, new) if new else []))
    if len(plays) != clip["of"]:
        return None
    index = plays[clip["nth"] - 1]
    if (
        rows[index]["take"] == clip["take"]
        and _file(root / "takes" / clip["take"]).get("output") != clip["output"]
    ):
        return None
    # One play keeps its proposal after a new trim. Two plays can change places: the trim tells.
    return index if clip["of"] == 1 or _trim(rows[index]) == _trim(clip) else None


def _plays(rows: list[Any], take: str) -> list[int]:
    return [n for n, row in enumerate(rows) if isinstance(row, dict) and row.get("take") == take]


def _trim(row: dict[str, Any]) -> tuple[float, float]:
    """The trim of a cut row in seconds; 0 is no trim."""
    return seconds(row.get("in")), seconds(row.get("out"))


def _file(stem: Path) -> dict[str, Any]:
    """A show file at its place in the layout (SPEC.md); {} when it is missing or damaged."""
    try:
        path = find(stem)
        data = read(path) if path else None
    except Exception:  # noqa: BLE001 - a damaged file is an issue on the issues page
        return {}
    return data if isinstance(data, dict) else {}

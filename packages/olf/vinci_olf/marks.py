"""Agent marks: numbered boxes and arrows on a frame of a take (COREPRODUC-886, 888).

An agent looks at a frame (``frame``), then points at places in it (``annotate``). A mark is a
citation of a message in a review thread (``vinci_olf.threads``): it holds positions as fractions of
the picture, and the take's asset ID, so a mark never shows on another picture (a deleted take, or a
new file under the same take ID). ``frame`` draws the director's marks too.

Threads are files in the show folder, so they travel with it; they never change a take's state, a
hash or a price. ``try_grade`` shows a frame with a color grade and can propose that grade in a
thread. Notes that an older build kept in ``$VINCI_HOME/olf-marks/`` are not read.
"""

from __future__ import annotations

import bisect
import io
import json
import logging
import math
import subprocess
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageOps

from vinci_olf.cut import cut_view, usable_takes
from vinci_olf.edit import span
from vinci_olf.grade import clean_grade, matrix, read_grade
from vinci_olf.previs import _font
from vinci_olf.project import OlfError, Project, first_picture
from vinci_olf.resolve import from_keyframe, stale, take_inputs

log = logging.getLogger(__name__)
KINDS = {"box": ("x", "y", "w", "h"), "arrow": ("x", "y", "x2", "y2"), "point": ("x", "y")}
MAX_MARKS = 20  # marks on one message
MAX_LABEL, MAX_TEXT, MAX_NAME = 60, 1000, 40
NUDGE = 1e-5  # seconds past a frame's start: the Studio's player seeks there (`lib/shows.ts`)
MAX_SEEN = 60  # marks in one answer of `frame` (the newest), so it does not fill an agent's context
LONG_SIDE = 1280  # px of the frame an agent gets


def frame(
    p: Project,
    *,
    marks: bool = False,
    file: Any = "",
    entry: Any = "",
    engine: Any = None,
    **target: Any,
) -> dict[str, Any]:
    """Read one frame of a take, of a file on a note or of an entry's picture, for an agent. Changes
    nothing. A text file on a note gives its ``words`` and no image.

    Args:
        p: The show.
        marks: Draw the marks that are on this frame (the director's and the agents').
        file: In place of a take, a file that is attached to a note (``_attached``), or the new
            picture of a proposed look (``_look``).
        entry: In place of a take, an entry of the world (``_entry``).
        engine: The runtime, which has the new picture of a proposed look.
        **target: ``shot``, ``take``, ``episode`` and ``time`` (see ``_target``).

    Returns:
        The take, its time in seconds, the picture's size, the newest ``marks`` on this frame
        (each with its ``thread`` and ``message``; ``older_marks`` counts the ones left out), and
        ``image`` (JPEG bytes).

    Raises:
        OlfError: No such take or time, or the file does not open.
    """
    from vinci_olf.threads import threads

    if entry:
        return _entry(p, _words(entry, MAX_TEXT, "entry"), file=file, **target)
    if file:
        name = _words(file, MAX_TEXT, "file")
        return _look(p, name, engine) or _attached(p, name, **target)
    at = _target(p, **target)
    picture = _picture(at)
    here = [
        cite["mark"] | {"n": cite["n"], "thread": row["id"], "message": message["id"]}
        for row in reversed(threads(p.root))  # oldest first, so the newest marks stay
        for message in row["messages"]
        if not message["hidden"] and not message.get("replaced_by")
        for cite in message["cites"]
        if cite.get("mark")
        and cite["take"] == at["take"]
        and cite["output"] == at["output"]  # the picture that was cited, not a new file
        and cite["time"] <= at["time"] < cite["until"]
    ]
    log.info("frame %s at %.3f s: %d marks", at["take"], at["time"], len(here))
    out = _public(at) | {"marks": here[-MAX_SEEN:]}
    if len(here) > MAX_SEEN:
        out["older_marks"] = len(here) - MAX_SEEN
    return out | {"image": _jpeg(picture, out["marks"] if marks else [])}


def _entry(p: Project, entry: str, **target: Any) -> dict[str, Any]:
    """Look at the picture of an entry of the world: the one that a render takes first. So an agent
    can compare a take with the character in it (``vinci.olf_world`` says only that there is one).

    Raises:
        OlfError: No such entry, it has no picture, or the file of it is lost.
    """
    if any(target.values()):
        raise OlfError("give entry alone, or a shot, a take, an episode or a file")
    if entry not in p.docs or p.kind(entry) not in ("character", "location", "prop", "style"):
        raise OlfError(f"no such entry: {entry} (vinci.olf_world lists them)")
    doc = p.docs[entry]
    asset = p.asset_id(first_picture(entry, doc.data), doc.path.parent)
    if not asset:
        raise OlfError(f"{entry} has no picture yet")
    path = p.local_file(asset)
    at = {"take": f"the picture of {entry}", "path": path, "kind": "keyframe", "time": 0.0}
    picture = _picture(at)
    log.info("the picture of %s", entry)
    return {"entry": entry, "file": asset, "size": at["size"], "image": _jpeg(picture, [])}


def _look(p: Project, file: str, engine: Any) -> dict[str, Any] | None:
    """Look at the new picture of a look that an agent proposed here, also before the director uses
    it (``drawn`` in ``vinci.olf_threads``). None for another file."""
    from vinci_olf.threads import threads

    digest = file.removeprefix("asset/")
    offers = (
        message.get("proposal") or {}
        for thread in (threads(p.root, engine=engine) if engine else ())
        for message in thread["messages"]
    )
    drawn = ((offer["entry"], one["asset"]) for offer in offers for one in offer.get("drawn") or ())
    for entry, asset in drawn:
        if len(digest) >= 12 and asset.startswith(digest):
            at = {"take": f"the new picture of {entry}", "kind": "keyframe", "time": 0.0}
            at["path"] = io.BytesIO(engine.cas.get(asset))
            out = {"entry": entry, "file": f"asset/{asset}", "image": _jpeg(_picture(at), [])}
            return out | {"size": at["size"]}
    return None


def _attached(p: Project, file: str, time: Any = None, **target: Any) -> dict[str, Any]:
    """Look at a picture, or at a second of a video, that is attached to a note in this show.

    Args:
        p: The show.
        file: The file's ID, or its start (``asset/`` and 12 characters or more). It is looked up in
            the notes and never used as a path, so an agent can open no other file.
        time: Seconds in a video.
        **target: Must be empty: a file is not a take.

    Raises:
        OlfError: No note has this file, it is a sound, or it does not open.
    """
    from vinci_olf import attachments
    from vinci_olf.threads import folder, threads

    if any(target.values()):
        raise OlfError("give file alone (with time for a video), or a shot, a take or an episode")
    digest = file.removeprefix("asset/")
    row = next(
        (
            one
            for thread in threads(p.root)
            for message in thread["messages"]
            if not message.get("replaced_by") and len(digest) >= 12
            for one in message.get("files", ())
            if one["id"].removeprefix("asset/").startswith(digest)
        ),
        None,
    )
    if row is None:
        raise OlfError(
            "no note in this show has that file (vinci.olf_threads lists the files). For a picture "
            "of the world give entry in place of file, for example char/mira"
        )
    kind, _, _ = row["type"].partition("/")
    name = f"the file {row['id'][:18]}"
    if kind == "audio":
        raise OlfError(f"{name} is a sound, so there is no picture to look at")
    path = attachments.place(folder(p.root), row)
    if path is None:
        raise OlfError(f"{name} is not in the show folder any more")
    if row["type"] == attachments.TEXT:
        out = {key: row[key] for key in ("name", "type")} | {"file": row["id"]}
        return out | {"words": attachments.words(path.read_bytes())}
    with path.open("rb") as source:  # a show from somebody else can say one type and hold another
        if attachments.sniff(source.read(attachments.HEAD)) != row["type"]:
            raise OlfError(f"{name} is not of the type that its note says")
    at = {"take": name, "path": path, "kind": "keyframe", "time": 0.0, "duration": None}
    if kind == "video":
        at = _moment(at | {"kind": "video"}, _seconds(0 if time is None else time, "time"))
    picture = _picture(at)
    log.info("frame of %s at %.3f s", name, at["time"])
    out = {key: row[key] for key in ("name", "type")} | {"file": row["id"]}
    out |= {key: at[key] for key in ("time", "duration", "size")}
    return out | {"image": _jpeg(picture, [])}


def annotate(
    p: Project,
    *,
    marks: Any,
    text: Any = "",
    agent: Any = "",
    end: Any = None,
    replaces: Any = "",
    thread: Any = "",
    reopen: bool = True,
    **target: Any,
) -> dict[str, Any]:
    """Post an agent message with numbered marks on a frame, or on a range of a video.

    Args:
        p: The show.
        marks: ``{"kind": "box", x, y, w, h, "label"}`` or ``{"kind": "arrow", x, y, x2, y2,
            "label"}`` (the arrow points at ``x2, y2``); positions are fractions from 0 to 1.
        text: What the message says, for the director.
        agent: The agent's name, as the Studio shows it.
        end: The last second of a range, in the same time as ``time``.
        replaces: An earlier agent message that this one corrects (in its thread).
        thread: A thread ID to answer in; empty starts a new thread.
        reopen: See ``threads.post``.
        **target: See ``_target``.

    Returns:
        The message (``id``) with its ``thread``, the frame, the numbered marks, and ``image``:
        the frame with these marks, so the agent can check them.

    Raises:
        OlfError: The target or a mark is wrong. Nothing is written then.
    """
    from vinci_olf.threads import post

    at = _target(p, end=end, **target)
    clean = [_mark(row, n) for n, row in enumerate(_rows(marks), 1)]
    picture = _picture(at)
    name = _words(agent, MAX_NAME, "agent") or "Agent"
    # One citation for each mark, so "mark 3" and "[3]" name one place in the thread.
    cites = [_public(at) | {"output": at["output"], "mark": mark} for mark in clean]
    done = post(
        p,
        by={"role": "agent", "name": name},
        thread=_words(thread, MAX_TEXT, "thread"),
        text=text,
        cites=cites,
        replaces=replaces,
        reopen=reopen,
    )
    message = done["message"]
    numbered = [cite["mark"] | {"n": cite["n"]} for cite in message["cites"]]
    log.info("agent marks: %d on %s at %.3f s", len(numbered), at["take"], at["time"])
    note = _public(at) | {"thread": done["thread"], "id": message["id"], "by": name}
    note |= {"text": message["text"], "output": at["output"], "marks": numbered}
    return note | {"image": _jpeg(picture, numbered)}


def try_grade(
    p: Project,
    *,
    episode: Any = "",
    clip: Any = None,
    take: Any = "",
    time: Any = None,
    grade: Any = None,
    propose: Any = False,
    text: Any = "",
    thread: Any = "",
    agent: Any = "",
    reopen: bool = True,
) -> dict[str, Any]:
    """Look at a frame of a clip with a color grade, or propose that grade. Changes no cut.

    Args:
        p: The show.
        episode: The episode whose cut has the clip; empty: the episode of ``take``.
        clip: The clip's place in the cut, from 0. Empty: the one clip that plays ``take``.
        take: The take of a cited frame. With ``clip``, that clip must play it.
        time: Seconds in the take's file; empty: the clip's first frame.
        grade: The whole grade to try (``vinci_olf.grade``); {} is no grade. None: the clip's own.
        propose: Post the grade in ``thread``, for the director to accept.
        text: What the proposal says to the director.
        thread: The thread of the director's note.
        agent: The agent's name, as the Studio shows it.
        reopen: See ``threads.post``.

    Returns:
        ``episode``, ``clip``, the frame, ``now`` (the clip's grade in the film), ``grade`` (the
        one on the picture), and ``image`` (JPEG bytes): the frame with that grade, by the matrix
        of the export. A proposal adds ``thread``, ``id`` and ``proposal``.

    Raises:
        OlfError: No such clip or frame, a wrong grade, or nothing to propose. Nothing is written.
    """
    from vinci_olf.proposal import make
    from vinci_olf.threads import post

    take, episode = _words(take, MAX_TEXT, "take"), _words(episode, MAX_TEXT, "episode")
    episode = episode or take.split("/")[0]
    if p.kind(episode) != "episode" or episode not in p.docs:
        raise OlfError("give episode and clip, or the take of a cited frame")
    rows = p.docs[episode].data.get("cut") or []
    index = _clip(p, episode, rows, clip, take, time)
    row = rows[index]
    now = read_grade(row)
    new = now if grade is None else clean_grade(grade)
    played = str(row.get("take") or "")
    at = _target(p, take=played, time=span(p, row)[0] if time is None else time)
    picture = _picture(at)
    keys = ("take", "kind", "time", "duration", "size")
    out = {"episode": episode, "clip": index} | {key: at[key] for key in keys}
    out |= {"now": now, "grade": new}
    if propose is True:
        words, thread = str(text or "").strip(), _words(thread, MAX_TEXT, "thread")
        if grade is None or new == now:
            raise OlfError(f"give a grade that is not the clip's own ({now or 'none'})")
        if not words or not thread:
            raise OlfError("a proposal needs thread, and text that says what changes and why")
        done = post(
            p,
            by={"role": "agent", "name": _words(agent, MAX_NAME, "agent") or "Agent"},
            thread=thread,
            text=words,
            proposal=make(episode, rows, index, at["output"], {"grade": new, "before": now}),
            reopen=reopen,
        )
        message = done["message"]
        out |= {"thread": done["thread"], "id": message["id"], "proposal": message["proposal"]}
    did = "proposed" if "proposal" in out else "tried"
    log.info("grade %s: %s clip %d (%s), %s -> %s", did, episode, index, played, now, new)
    return out | {"image": _jpeg(_graded(picture, new), [])}


def _graded(image: Image.Image, grade: dict[str, int] | None) -> Image.Image:
    """A picture with a color grade on it, by the matrix that the export uses."""
    numbers = matrix(grade)
    if numbers is None:
        return image
    # Pillow counts from 0 to 255, so the offset of each row does too.
    return image.convert("RGB", tuple(n * 255 if i % 4 == 3 else n for i, n in enumerate(numbers)))


def _clip(p: Project, episode: str, rows: list[Any], clip: Any, take: str, time: Any) -> int:
    """The place in the cut of the clip that a call names (``try_grade``).

    Raises:
        OlfError: No such clip, or the take plays more than once, with the places to choose from.
    """
    if clip is not None:
        if type(clip) is not int or not 0 <= clip < len(rows):
            raise OlfError(f"the cut of {episode} has {len(rows)} clips, from 0: check clip")
        if take and rows[clip].get("take") != take:
            raise OlfError(f"clip {clip} of {episode} plays {rows[clip].get('take')}, not {take}")
        return clip
    plays: dict[int, tuple[float, float]] = {
        n: span(p, row)[:2] for n, row in enumerate(rows) if row.get("take") == take
    }
    if not plays:
        raise OlfError(
            f"{take or 'no take'} is not in the cut of {episode}: this works on a clip of a cut"
        )
    if len(plays) > 1 and time is not None:  # the ones that show this second
        second = _seconds(time, "time")
        plays = {n: at for n, at in plays.items() if at[0] <= second <= at[1]} or plays
    if len(plays) > 1:
        places = ", ".join(f"clip {n} ({a:g} to {b:g} s)" for n, (a, b) in plays.items())
        raise OlfError(f"{take} plays more than once in the cut of {episode}: give {places}")
    return next(iter(plays))


def _seconds(value: Any, name: str) -> float:
    try:
        number = math.nan if isinstance(value, bool | str) else float(value)
    except (TypeError, ValueError, OverflowError):
        number = math.nan
    if not math.isfinite(number):
        raise OlfError(f"{name} must be a number of seconds")
    if number < 0:
        raise OlfError(f"{name} must be 0 or more, not {number:g}")
    return number


def _frames(path: Path, take: str) -> tuple[list[float], float, float]:
    """When each frame of a video starts, the length of the file, and where the file starts.

    The real times, not an average rate: a phone or screen recording holds frames for longer, and
    its sound can be longer than its picture. This reads the index and decodes nothing.

    The times are a browser's: a file that starts late (0.083 s) keeps its times, and its first
    frame is on screen from 0. ``ffmpeg -ss`` counts from the file's start, the third value.
    """
    from vinci_media.ops import FFPROBE

    entries = "packet=pts_time,flags:format=start_time,duration"
    command = [FFPROBE, "-v", "error", "-select_streams", "V:0"]  # V: not a cover picture
    command += ["-show_entries", entries, "-of", "json", str(path)]
    try:
        done = subprocess.run(command, capture_output=True, check=True, timeout=60)
        data = json.loads(done.stdout)
        begin = float(data["format"].get("start_time") or 0)
        first = min(begin, 0)
        # D: a packet that a player drops (before an edit list's start).
        shown = [row for row in data.get("packets") or [] if "D" not in row.get("flags", "")]
        times = {round(float(row["pts_time"]) - first, 6) for row in shown if "pts_time" in row}
        starts = sorted(times)
        length = float(data["format"].get("duration") or 0)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as exc:
        log.warning("cannot read %s: %s", path, exc)
        raise OlfError(f"{take} does not open: its file is damaged, or ffmpeg is missing") from exc
    if not starts:
        raise OlfError(f"{take} has no picture")
    return starts, max(length, starts[-1]), max(begin, 0)


def _on_screen(starts: list[float], second: float) -> int:
    """The frame the Studio shows at ``second``: the last one that started, else the first."""
    return max(bisect.bisect_right(starts, second + NUDGE) - 1, 0)


def _target(
    p: Project,
    *,
    shot: str = "",
    take: str = "",
    episode: str = "",
    time: Any = None,
    end: Any = None,
) -> dict[str, Any]:
    """Find the take and the second that a call names.

    Args:
        shot: A shot ID: its newest picture take (a video, else a keyframe), as the Studio opens it.
        take: A take ID (``e01/s01/sh010/v2``), or its name (``v2``) with ``shot``.
        episode: In place of ``shot`` and ``take``: ``time`` is then a time in the episode's cut.
        time: Seconds from the start of the take's file (0 when left out), or in the cut.
        end: The end of a range, in the same time as ``time``.

    Raises:
        OlfError: Nothing is there, with what to change.
    """
    start = _seconds(0 if time is None else time, "time")
    stop = None if end is None else _seconds(end, "end")
    # An ID goes into the reason when it is wrong, so it must be plain text.
    shot, take, episode = (_words(value, MAX_TEXT, "the ID") for value in (shot, take, episode))
    if stop is not None and stop <= start:
        raise OlfError(f"end ({stop:g}) must be after time ({start:g})")
    if episode:
        if shot or take:
            raise OlfError("give episode with a time in its cut, or a shot or a take, not both")
        cut = cut_view(p, episode)
        # Inside a fade the later clip wins, as in the Studio's viewer.
        clip = next((c for c in reversed(cut["clips"]) if start >= c["start"]), None)
        if clip is None:
            raise OlfError(f"{episode} has no cut yet: give a shot")
        over = clip["start"] + clip["length"] + 0.001
        if start > over:
            raise OlfError(f"the cut of {episode} ends at {cut['duration']:.2f} s")
        start = min(start, over - 0.002)  # the end of the cut is its last frame
        if stop is not None and stop > over:
            raise OlfError(
                f"the range goes past the end of {clip['take']} (at {over - 0.001:.2f} s in the "
                "cut): make one note per shot"
            )
        shift = clip["in"] - clip["start"]
        take, start = clip["take"], start + shift
        stop = None if stop is None else stop + shift
    elif not take:
        if shot not in p.of_kind("shot"):
            raise OlfError(f"no such shot: {shot or '(empty)'}. Give a shot, a take or an episode")
        if not (usable := _shown(p, shot)):
            raise OlfError(f"{shot} has no take to look at yet: render a keyframe or a video")
        take = usable[-1]
    elif "/" not in take:
        take = f"{shot}/{take}"
    doc = p.of_kind("take").get(take)
    if doc is None:
        raise OlfError(f"no such take: {take} (vinci.olf_status lists the takes)")
    kind, output = doc.data.get("kind"), str(doc.data.get("output") or "")
    if kind not in ("keyframe", "video"):
        raise OlfError(f"{take} is {kind}: only a keyframe or a video has a picture")
    path = p.local_file(output)
    at = {"take": take, "shot": take.rsplit("/", 1)[0], "kind": kind, "output": output}
    if kind == "keyframe":  # one picture, for the whole length of its clip
        return at | {"path": path, "time": 0.0, "end": None, "until": 0.001, "duration": None}
    return _moment(at | {"path": path}, start, stop)


def _shown(p: Project, shot: str) -> list[str]:
    """The takes of a shot that the Studio's director view shows (``reviewTakes`` in lib/shows.ts):
    its videos, the newest last, else its keyframes. While every video is stale and the next one
    starts from a keyframe, that one is there too, before them: the chosen one, or, when it is stale
    or none is chosen, each fresh one."""
    videos, keyframes = usable_takes(p, shot, "video"), usable_takes(p, shot, "keyframe")
    if not videos:
        return keyframes
    cache: dict[str, dict[str, Any]] = {}
    try:
        if not all(stale(p, v, cache) for v in videos) or not from_keyframe(cache[shot]):
            return videos
        made = [take_inputs(p.docs[v].data).get("first_frame") for v in videos]
        chosen = f"{shot}/{(p.docs[shot].data.get('select') or {}).get('keyframe')}"
        if chosen in keyframes and not stale(p, chosen, cache):
            keyframes = [chosen]
        else:
            keyframes = [k for k in keyframes if stale(p, k, cache) is False]
    except Exception as exc:  # an error in a file (`camera: x`): nobody knows what is stale
        log.warning("%s: its page shows the videos only: %r", shot, exc)
        return videos
    return [k for k in keyframes if k not in made] + videos


def place(
    p: Project,
    *,
    shot: Any = "",
    take: Any = "",
    episode: Any = "",
    time: Any = None,
    thread: Any = "",
) -> dict[str, Any]:
    """Check a place of the Studio's director view, for ``vinci.olf_view``. Changes nothing.

    Args:
        p: The show.
        shot: A shot: its page.
        take: A take of a shot page (``e01/s01/sh010/v2``, or ``v2`` with ``shot``).
        episode: An episode: the grid of its shots, or with ``time`` its full cut.
        time: Seconds in the take's file, or in the cut.
        thread: In place of all others, a review thread.

    Returns:
        ``episode`` and ``at`` ("" for the grid, "cut", or the shot), with the ``take`` and ``time``
        that were asked for. A voice, music or effect take has no page: it is the full cut at the
        second that plays it. A thread gives ``thread``, on the page of the first shot that it (or
        the thread that started it) cites, as ``threadShot`` in lib/shows.ts,
        or on its own page (``at`` "thread") when it cites none.

    Raises:
        OlfError: The show does not have this place, with what to change.
    """
    from vinci_olf.threads import threads

    shot, episode, thread = (_words(v, MAX_TEXT, "the ID") for v in (shot, episode, thread))
    if thread:
        if shot or take or episode or time is not None:
            raise OlfError("give thread alone, or a shot, a take or an episode")
        rows = {row["id"]: row for row in threads(p.root)}
        if thread not in rows:
            raise OlfError(f"no thread {thread} in this show (vinci.olf_threads lists them)")
        up, shots = thread, p.of_kind("shot")
        while row := rows.pop(up, None):  # each one once, also when two files name each other
            for cite in (c for m in row["messages"] for c in m["cites"] if c["shot"] in shots):
                shot = cite["shot"]
                return {"thread": thread, "episode": shot.split("/")[0], "at": shot}
            up = (row.get("started_by") or {}).get("thread", "")
        return {"thread": thread, "episode": "", "at": "thread"}  # its own page (COREPRODUC-872)
    if take and not episode and (heard := _heard(p, _words(take, MAX_TEXT, "the ID"), shot, time)):
        return heard
    if take or time is not None:
        at = _target(p, shot=shot, take=take, episode=episode, time=time)
        if episode:
            return {"episode": episode, "at": "cut", "time": _seconds(time, "time")}
        if at["take"] not in _shown(p, at["shot"]):
            raise OlfError(
                f"the director view does not show {at['take']}: it is rejected, or a keyframe of a "
                "shot that has a video"
            )
        shot = at["shot"]
        found = {"episode": shot.split("/")[0], "at": shot, "take": at["take"]}
        return found | ({} if time is None else {"time": at["time"]})
    if episode:
        if shot:
            raise OlfError("give an episode or a shot, not both")
        if episode not in p.of_kind("episode"):
            raise OlfError(f"no such episode: {episode}")
        return {"episode": episode, "at": ""}
    if shot not in p.of_kind("shot"):
        raise OlfError(f"no such shot: {shot or '(empty)'}. Give a shot, a take or an episode")
    return {"episode": shot.split("/")[0], "at": shot}


def _heard(p: Project, take: str, shot: str, time: Any) -> dict[str, Any] | None:
    """Where the full cut plays a second of an audio take (``place``). None: not an audio take.

    Raises:
        OlfError: No cut plays the take at this second.
    """
    take = take if "/" in take else f"{shot}/{take}"
    doc = p.of_kind("take").get(take)
    if doc is None or doc.data.get("kind") != "audio":
        return None
    episode, second = take.split("/")[0], _seconds(0 if time is None else time, "time")
    view = cut_view(p, episode)
    # A dialogue take starts with its clip, whatever the trim of the picture is.
    rows = [
        c
        for c in view["clips"]
        if c["audio"] == "separate" and (c["dialogue_take"] or {}).get("take") == take
    ]
    rows += [cue for cue in view["audio"] if cue["take"] == take]
    for row in rows:
        if second < row["length"]:
            return {"episode": episode, "at": "cut", "time": round(row["start"] + second, 3)}
    home = take.rsplit("/", 1)[0]
    instead = f"show {home if home in p.of_kind('shot') else episode} in its place"
    raise OlfError(
        f"{take} is a sound with no picture, and the cut of {episode} "
        + (f"does not play its second {second:g}" if rows else "does not play it")
        + f": {instead}"
    )


def _moment(at: dict[str, Any], start: float, stop: float | None = None) -> dict[str, Any]:
    """The frame of a video that is on screen at ``start``, and the end of a range (``_target``)."""
    path, take = at["path"], at["take"]
    starts, length, begin = _frames(path, take)
    for name, value in (("time", start), ("end", stop)):
        if value is not None and value > length + 0.05:
            raise OlfError(f"{name} {value:.2f} is after the end of {take} ({length:.2f} s)")
    here = _on_screen(starts, start)
    after = (here if stop is None else _on_screen(starts, stop)) + 1
    return at | {
        "seek": starts[here] - begin,
        "time": starts[here] if here else 0.0,
        "end": None if stop is None else round(min(stop, length), 3),
        # The marks show before this second: the start of the next frame. The last frame stays.
        "until": starts[after] if after < len(starts) else round(length + 1, 3),
        "duration": length or None,  # some files do not say how long they are
    }


def _public(at: dict[str, Any]) -> dict[str, Any]:
    keys = ("shot", "take", "kind", "time", "end", "until", "duration", "size")
    return {key: at[key] for key in keys}


def _picture(at: dict[str, Any]) -> Image.Image:
    """The picture at the target, upright and in RGB. Sets ``at["size"]`` (as a player shows it)."""
    from vinci_media.episode import _color
    from vinci_media.ops import FFMPEG

    try:
        if at["kind"] == "keyframe":
            image = ImageOps.exif_transpose(Image.open(at["path"])).convert("RGBA")
            image = Image.alpha_composite(Image.new("RGBA", image.size, "#808080"), image)
        else:
            command = [FFMPEG, "-v", "error", "-ss", f"{max(at['seek'] - 0.001, 0):.4f}"]
            command += ["-i", str(at["path"]), "-map", "0:V:0", "-frames:v", "1"]
            # Square pixels, and the colors of a file with no color tag, as a player shows them.
            # Bug fixed (first occurrence, 2026-12-23 code read, 0 reports, COREPRODUC-906): ffmpeg
            # read such a file as BT.601 also from 720 lines up, so an agent saw other colors than
            # the director and the graded export.
            tag, read = _color(at["path"])
            size = f"scale=iw*sar:ih:in_color_matrix={'auto' if tag else read}"
            command += ["-vf", f"{size},setsar=1"]
            command += ["-f", "image2pipe", "-c:v", "png", "-"]
            done = subprocess.run(command, capture_output=True, check=True, timeout=60)
            image = Image.open(io.BytesIO(done.stdout))
        image = image.convert("RGB")
    except (OSError, subprocess.SubprocessError, Image.DecompressionBombError) as exc:
        log.warning("no picture of %s at %s s: %s", at["take"], at["time"], exc)
        raise OlfError(f"cannot read the picture of {at['take']} at {at['time']:.2f} s") from exc
    at["size"] = list(image.size)
    return image


def _words(value: Any, most: int, name: str) -> str:
    """Plain text on one line, at most ``most`` characters."""
    clean = str(value or "").encode("utf-8", "replace").decode()  # half an emoji becomes "?"
    text = " ".join(clean.split())
    if len(text) > most:
        raise OlfError(f"{name} is {len(text)} characters long: at most {most}")
    return text


def _rows(marks: Any) -> list[Any]:
    if not isinstance(marks, list) or not marks:
        raise OlfError("marks must be a list with at least one box or arrow")
    if len(marks) > MAX_MARKS:
        raise OlfError(f"{len(marks)} marks on one message: at most {MAX_MARKS}")
    return marks


def _mark(row: Any, n: int, *, label: bool = True) -> dict[str, Any]:
    """Check one mark. Positions are fractions, so a mark fits every size of the picture.

    ``label=False`` checks a director's mark: a point is allowed too, and the label can be empty.
    """
    kind = row.get("kind") if isinstance(row, dict) else None
    if not isinstance(kind, str) or kind not in KINDS or (label and kind == "point"):
        raise OlfError(f"mark {n}: kind must be box or arrow{'' if label else ' or point'}")
    out: dict[str, Any] = {"kind": kind, "label": _words(row.get("label"), MAX_LABEL, "label")}
    if label and not out["label"]:
        raise OlfError(f"mark {n}: give a short label that says what is there")
    for key in KINDS[kind]:
        value = row.get(key)
        number = isinstance(value, int | float) and not isinstance(value, bool)
        if not number or not 0 <= value <= 1:  # also refuses NaN
            raise OlfError(
                f"mark {n}: {key} must be a number from 0 to 1 (a part of the picture, not pixels)"
            )
        out[key] = round(float(value), 4)
    if kind == "box":
        if not out["w"] or not out["h"] or max(out["x"] + out["w"], out["y"] + out["h"]) > 1.001:
            raise OlfError(f"mark {n}: the box must have a size and stay inside the picture")
    elif kind == "arrow" and (out["x"], out["y"]) == (out["x2"], out["y2"]):
        raise OlfError(f"mark {n}: the arrow must have a length")
    return out


def _jpeg(image: Image.Image, marks: list[dict[str, Any]]) -> bytes:
    """The frame for an agent, with ``marks`` drawn as the Studio draws them: white lines on a
    dark edge, and the number in a white square."""
    image = image.copy()
    image.thumbnail((LONG_SIDE, LONG_SIDE))
    draw, (wide, high) = ImageDraw.Draw(image), image.size
    line = max(round(max(wide, high) / 400), 2)
    tag = max(line * 8, 20)
    font = _font(round(tag * 0.7))
    for color, width, out in (("black", line + 4, 2), ("white", line, 0)):
        for mark in marks:
            x, y = mark["x"] * wide, mark["y"] * high
            if mark["kind"] == "box":
                corner = (x + mark["w"] * wide + out, y + mark["h"] * high + out)
                draw.rectangle((x - out, y - out, *corner), outline=color, width=width)
                continue
            if mark["kind"] == "point":  # a ring round the place; the number goes on it
                ring = tag + out
                draw.ellipse((x - ring, y - ring, x + ring, y + ring), outline=color, width=width)
                continue
            tip = (mark["x2"] * wide, mark["y2"] * high)
            draw.line((x, y, *tip), fill=color, width=width)
            turn = math.atan2(tip[1] - y, tip[0] - x)
            for side in (turn + 2.6, turn - 2.6):  # the two strokes of the head
                stroke = (tip[0] + tag * math.cos(side), tip[1] + tag * math.sin(side))
                draw.line((*tip, *stroke), fill=color, width=width)
    for mark in marks:  # the numbers last, so no line covers one
        left = min(max(mark["x"] * wide - tag / 2, 0), wide - tag)
        top = min(max(mark["y"] * high - tag / 2, 0), high - tag)
        draw.rectangle((left, top, left + tag, top + tag), fill="white", outline="black")
        middle = (left + tag / 2, top + tag / 2)
        draw.text(middle, str(mark["n"]), fill="black", font=font, anchor="mm")
    data = io.BytesIO()
    image.save(data, "JPEG", quality=88)
    return data.getvalue()

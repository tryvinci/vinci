"""Agent marks: numbered boxes and arrows on a frame of a take (COREPRODUC-886).

An agent looks at a frame (``frame``), then points at places in it (``annotate``). A note is one
message with its marks. It holds positions as fractions of the picture, and the take's asset ID, so
a note never shows on another picture (a deleted take, or a new file under the same take ID).

Notes are review talk, not the show: they stay in ``$VINCI_HOME/olf-marks/`` (one JSON file per show
folder) and never change a show file, a take's state, a hash or a price. A moved show loses them.
"""

from __future__ import annotations

import bisect
import hashlib
import io
import json
import logging
import math
import os
import subprocess
import sys
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageOps

from vinci_olf.cut import cut_view, takes
from vinci_olf.previs import _font
from vinci_olf.project import OlfError, Project

log = logging.getLogger(__name__)
KINDS = {"box": ("x", "y", "w", "h"), "arrow": ("x", "y", "x2", "y2")}
MAX_MARKS, MAX_NOTES = 20, 200  # marks on one note; notes kept per show (the oldest go first)
MAX_LABEL, MAX_TEXT, MAX_NAME = 60, 1000, 40
NUDGE = 1e-5  # seconds past a frame's start: the Studio's player seeks there (`lib/shows.ts`)
MAX_SEEN = 60  # marks in one answer of `frame` (the newest), so it does not fill an agent's context
LONG_SIDE = 1280  # px of the frame an agent gets
_LOCK = threading.Lock()  # one daemon owns $VINCI_HOME, so a thread lock covers all writers


def frame(p: Project, home: Path, *, marks: bool = False, **target: Any) -> dict[str, Any]:
    """Read one frame of a take, for an agent to look at. Changes nothing.

    Args:
        p: The show.
        home: ``$VINCI_HOME``, which holds the notes.
        marks: Draw the marks that are on this frame.
        **target: ``shot``, ``take``, ``episode`` and ``time`` (see ``_target``).

    Returns:
        The take, its time in seconds, the picture's size, the newest ``marks`` on this frame
        (``older_marks`` counts the ones left out), and ``image`` (JPEG bytes).

    Raises:
        OlfError: No such take or time, or the file does not open.
    """
    at = _target(p, **target)
    picture = _picture(at)
    here = [
        mark | {"note": note["id"]}
        for note in notes(home, p.root)
        if _on(p, note, at["take"])
        and not note["hidden"]
        and note["time"] <= at["time"] < note["until"]
        for mark in note["marks"]
    ]
    log.info("frame %s at %.3f s: %d marks", at["take"], at["time"], len(here))
    out = _public(at) | {"marks": here[-MAX_SEEN:]}
    if len(here) > MAX_SEEN:
        out["older_marks"] = len(here) - MAX_SEEN
    return out | {"image": _jpeg(picture, out["marks"] if marks else [])}


def annotate(
    p: Project,
    home: Path,
    *,
    marks: Any,
    text: Any = "",
    agent: Any = "",
    end: Any = None,
    replaces: Any = "",
    **target: Any,
) -> dict[str, Any]:
    """Put a note with numbered marks on a frame, or on a range of a video.

    Args:
        p: The show.
        home: ``$VINCI_HOME``.
        marks: ``{"kind": "box", x, y, w, h, "label"}`` or ``{"kind": "arrow", x, y, x2, y2,
            "label"}`` (the arrow points at ``x2, y2``); positions are fractions from 0 to 1.
        text: What the note says, for the director.
        agent: The agent's name, as the Studio shows it.
        end: The last second of a range, in the same time as ``time``.
        replaces: A note ID that this note corrects: that note goes.
        **target: See ``_target``.

    Returns:
        The note, and ``image``: the frame with these marks, so the agent can check them.

    Raises:
        OlfError: The target or a mark is wrong. Nothing is written then.
    """
    at = _target(p, end=end, **target)
    clean = [_mark(row, n) for n, row in enumerate(_rows(marks), 1)]
    picture = _picture(at)
    with _LOCK:
        rows = notes(home, p.root)
        replaces = _words(replaces, MAX_TEXT, "replaces")
        if replaces:
            if not any(row["id"] == replaces for row in rows):
                raise OlfError(f"no note {replaces} in this show: leave out replaces")
            rows = [row for row in rows if row["id"] != replaces]
        # One number sequence per shot, so "mark 3" names one place in the talk about that shot.
        used = [m["n"] for row in rows if row["shot"] == at["shot"] for m in row["marks"]]
        first = max(used, default=0) + 1
        numbered = [{"n": n, **mark} for n, mark in enumerate(clean, first)]
        note = _public(at) | {
            "id": uuid.uuid4().hex[:12],
            "by": _words(agent, MAX_NAME, "agent") or "Agent",
            "text": _words(text, MAX_TEXT, "text"),
            "output": at["output"],
            "hidden": False,
            "created": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "marks": numbered,
        }
        _save(home, p.root, [*rows, note])
    log.info(
        "note %s by %s: %d marks on %s at %.3f s%s",
        note["id"],
        note["by"],
        len(clean),
        at["take"],
        at["time"],
        f", replaces {replaces}" if replaces else "",
    )
    return note | {"image": _jpeg(picture, numbered)}


def notes(home: Path, root: Path | str) -> list[dict[str, Any]]:
    """The notes of the show folder ``root``, oldest first; ``[]`` when there are none.

    Raises:
        OlfError: The file is there but does not open. A damaged file reads as no notes.
    """
    path = _store(home, root)
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))["notes"]
        good = [row for row in rows if _whole(row)]
    except FileNotFoundError:
        return []
    except (ValueError, KeyError, TypeError, RecursionError) as exc:  # must not stop the page
        log.warning("the notes in %s are damaged: %s", path, exc)
        return []
    except OSError as exc:  # not "no notes": a new note would then replace the file
        log.warning("cannot open the notes in %s: %s", path, exc)
        raise OlfError("cannot open the agent notes of this show: check $VINCI_HOME") from exc
    if len(good) < len(rows):
        log.warning("%s: left out %d damaged notes", path, len(rows) - len(good))
    return good


def hide(home: Path, root: Path | str, note_id: str, hidden: bool) -> dict[str, Any]:
    """Hide or show the marks of one note. The note stays in the list.

    Raises:
        OlfError: No such note.
    """
    with _LOCK:
        rows = notes(home, root)
        for row in rows:
            if row["id"] == note_id:
                row["hidden"] = hidden
                _save(home, root, rows)
                log.info("note %s: hidden=%s", note_id, hidden)
                return row
    raise OlfError(f"no note {_words(note_id, MAX_TEXT, 'note')} in this show")


def _whole(row: Any) -> bool:
    """True when a stored note has every field that the tools and the Studio read, in its type."""
    try:
        json.dumps(row, ensure_ascii=False, allow_nan=False).encode()  # no NaN, no half an emoji
        texts = ("id", "by", "text", "shot", "take", "kind", "output", "created")
        return bool(
            all(isinstance(row[key], str) for key in texts)
            and row["kind"] in ("keyframe", "video")
            and (row["duration"] is None or _seconds(row["duration"], "duration") > 0)
            and isinstance(row["hidden"], bool)
            and _seconds(row["time"], "time") < _seconds(row["until"], "until")
            and (row["end"] is None or _seconds(row["end"], "end") >= 0)
            and len(row["size"]) == 2
            and min(row["size"]) + 0.0 > 0
            and all(isinstance(mark["n"], int) and _mark(mark, mark["n"]) for mark in row["marks"])
        )
    except (KeyError, TypeError, ValueError, RecursionError, OlfError):
        return False


def _store(home: Path, root: Path | str) -> Path:
    try:
        key = str(Path(root).expanduser().resolve())
        key.encode()
    except (OSError, RuntimeError, ValueError) as exc:  # an unknown ~user, a NUL character
        raise OlfError(f"not a folder: {root!r}") from exc
    if sys.platform == "darwin":  # an agent can type the folder in another letter case
        key = key.casefold()
    return Path(home) / "olf-marks" / f"{hashlib.sha256(key.encode()).hexdigest()[:24]}.json"


def _save(home: Path, root: Path | str, rows: list[dict[str, Any]]) -> None:
    """Write the notes in one step, so a reader never sees half a file."""
    path = _store(home, root)
    if len(rows) > MAX_NOTES:
        log.info("%s: dropped the %d oldest notes", path.name, len(rows) - MAX_NOTES)
    data = {"show": str(root), "notes": rows[-MAX_NOTES:]}
    tmp = path.with_suffix(".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    except OSError as exc:
        log.warning("cannot write the notes in %s: %s", path, exc)
        raise OlfError("cannot save the agent notes of this show: check $VINCI_HOME") from exc


def _on(p: Project, note: dict[str, Any], take_id: str) -> bool:
    """True when the note is on this take and the take still has the picture the agent saw."""
    return bool(note["take"] == take_id and note["output"] == p.docs[take_id].data.get("output"))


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
        usable = [
            t
            for kind in ("keyframe", "video")  # the last one wins: the newest video, else keyframe
            for t in takes(p, shot, kind)
            if p.docs[t].data.get("status") != "rejected"
        ]
        if not usable:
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
    starts, length, begin = _frames(path, take)
    for name, value in (("time", start), ("end", stop)):
        if value is not None and value > length + 0.05:
            raise OlfError(f"{name} {value:.2f} is after the end of {take} ({length:.2f} s)")
    here = _on_screen(starts, start)
    after = (here if stop is None else _on_screen(starts, stop)) + 1
    return at | {
        "path": path,
        "seek": starts[here] - begin,
        "time": starts[here] if here else 0.0,
        "end": None if stop is None else round(min(stop, length), 3),
        # The marks show before this second: the start of the next frame. The last frame stays.
        "until": starts[after] if after < len(starts) else round(length + 1, 3),
        "duration": length,
    }


def _public(at: dict[str, Any]) -> dict[str, Any]:
    keys = ("shot", "take", "kind", "time", "end", "until", "duration", "size")
    return {key: at[key] for key in keys}


def _picture(at: dict[str, Any]) -> Image.Image:
    """The picture at the target, upright and in RGB. Sets ``at["size"]`` (as a player shows it)."""
    from vinci_media.ops import FFMPEG

    try:
        if at["kind"] == "keyframe":
            image = ImageOps.exif_transpose(Image.open(at["path"])).convert("RGBA")
            image = Image.alpha_composite(Image.new("RGBA", image.size, "#808080"), image)
        else:
            command = [FFMPEG, "-v", "error", "-ss", f"{max(at['seek'] - 0.001, 0):.4f}"]
            command += ["-i", str(at["path"]), "-map", "0:V:0", "-frames:v", "1"]
            # Square pixels, as a player shows them.
            command += ["-vf", "scale=iw*sar:ih,setsar=1", "-f", "image2pipe", "-c:v", "png", "-"]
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
        raise OlfError(f"{len(marks)} marks on one note: at most {MAX_MARKS}")
    return marks


def _mark(row: Any, n: int) -> dict[str, Any]:
    """Check one mark. Positions are fractions, so a mark fits every size of the picture."""
    kind = row.get("kind") if isinstance(row, dict) else None
    if not isinstance(kind, str) or kind not in KINDS:
        raise OlfError(f"mark {n}: kind must be box or arrow")
    out: dict[str, Any] = {"kind": kind, "label": _words(row.get("label"), MAX_LABEL, "label")}
    if not out["label"]:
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
    elif (out["x"], out["y"]) == (out["x2"], out["y2"]):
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

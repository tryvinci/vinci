"""Agent marks: numbered boxes and arrows on a frame of a take (COREPRODUC-886, 888).

An agent looks at a frame (``frame``), then points at places in it (``annotate``). A mark is a
citation of a message in a review thread (``vinci_olf.threads``): it holds positions as fractions of
the picture, and the take's asset ID, so a mark never shows on another picture (a deleted take, or a
new file under the same take ID). ``frame`` draws the director's marks too.

Threads are files in the show folder, so they travel with it; they never change a take's state, a
hash or a price. Notes that an older build kept in ``$VINCI_HOME/olf-marks/`` are not read.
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

from vinci_olf.cut import cut_view, takes
from vinci_olf.previs import _font
from vinci_olf.project import OlfError, Project

log = logging.getLogger(__name__)
KINDS = {"box": ("x", "y", "w", "h"), "arrow": ("x", "y", "x2", "y2"), "point": ("x", "y")}
MAX_MARKS = 20  # marks on one message
MAX_LABEL, MAX_TEXT, MAX_NAME = 60, 1000, 40
NUDGE = 1e-5  # seconds past a frame's start: the Studio's player seeks there (`lib/shows.ts`)
MAX_SEEN = 60  # marks in one answer of `frame` (the newest), so it does not fill an agent's context
LONG_SIDE = 1280  # px of the frame an agent gets


def frame(p: Project, *, marks: bool = False, **target: Any) -> dict[str, Any]:
    """Read one frame of a take, for an agent to look at. Changes nothing.

    Args:
        p: The show.
        marks: Draw the marks that are on this frame (the director's and the agents').
        **target: ``shot``, ``take``, ``episode`` and ``time`` (see ``_target``).

    Returns:
        The take, its time in seconds, the picture's size, the newest ``marks`` on this frame
        (each with its ``thread`` and ``message``; ``older_marks`` counts the ones left out), and
        ``image`` (JPEG bytes).

    Raises:
        OlfError: No such take or time, or the file does not open.
    """
    from vinci_olf.threads import threads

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


def annotate(
    p: Project,
    *,
    marks: Any,
    text: Any = "",
    agent: Any = "",
    end: Any = None,
    replaces: Any = "",
    thread: Any = "",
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
    )
    message = done["message"]
    numbered = [cite["mark"] | {"n": cite["n"]} for cite in message["cites"]]
    log.info("agent marks: %d on %s at %.3f s", len(numbered), at["take"], at["time"])
    note = _public(at) | {"thread": done["thread"], "id": message["id"], "by": name}
    note |= {"text": message["text"], "output": at["output"], "marks": numbered}
    return note | {"image": _jpeg(picture, numbered)}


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
        "duration": length or None,  # some files do not say how long they are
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

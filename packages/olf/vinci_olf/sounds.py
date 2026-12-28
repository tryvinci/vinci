"""The sounds of a cut or of one take, at their real times (COREPRODUC-867, 868).

``sounds`` lists each spoken line, the own sound of a clip, the music and the effects, with the
second where each starts and ends and how loud it is. ``line_times`` gives an export the seconds of
each line, so a subtitle follows the voice.

Where the times of a line come from, the first that fits:

1. ``take``: the engine joins one speech file for each line, and the take keeps where each file
   is (``extensions.x-vinci.lines``, written by ``render``).
2. ``joined``: a take from before that has the silence that the engine put between two files. It is
   digital silence, so the file still shows it, also as an MP3.
3. ``pauses``: a take from somewhere else, when its pauses cut it in as many parts as it has lines.
4. Nothing: the take is one sound, and its subtitles share the time of the clip.

A measurement is a read of the file with ffmpeg: no model runs. It is kept in
``$VINCI_HOME/cache/olf-sounds/`` under the SHA-256 of the file. So it is never in a show, a hash or
a ``.volf``, two copies of a show share it, it is never old, and it can be deleted at any time.
"""

from __future__ import annotations

import json
import logging
import math
import subprocess
import sys
import uuid
from array import array
from pathlib import Path
from typing import Any

from vinci_olf.api import file_of
from vinci_olf.cut import cut_view, dialogue_take
from vinci_olf.edit import kept
from vinci_olf.names import first_name
from vinci_olf.project import OlfError, Project, own_fields, seconds
from vinci_olf.resolve import cue_view, resolve

log = logging.getLogger(__name__)
PER_SECOND = 12  # loudness values for each second (the Studio draws them)
RATE, STEP = 8000, 80  # samples per second that we read, and in one 10 ms window
QUIET = 0.0056  # -45 dB: below it nobody speaks
HEARD = 0.01  # the loudest value of a clip that counts as a sound
DIGITAL = 1 / 32768  # digital silence, also after an MP3
JOIN = 0.27  # seconds of digital silence that join two lines (render.LINE_GAP is 0.3)
PAUSE = 0.25  # seconds without a voice that can part two lines
LONGEST = 3600  # seconds that we read of one file
VERSION = 1  # of the cached file: another one is measured again
KINDS = ("voice", "missing", "clip", "music", "sfx")
MAX_WORDS = 500  # characters of a line that a citation keeps
Span = tuple[float, float]


def samples(path: Path) -> array[int]:
    """The first sound of a file, decoded: 16 bit, one channel, ``RATE`` per second. Empty when the
    file has no sound.

    Raises:
        OSError: ffmpeg is missing.
        subprocess.SubprocessError: The file does not open.
    """
    from vinci_media.ops import FFMPEG

    command = [FFMPEG, "-v", "error", "-t", str(LONGEST), "-i", str(path), "-map", "0:a:0?"]
    command += ["-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"]
    done = subprocess.run(command, capture_output=True, timeout=120)
    if done.returncode and b"does not contain any stream" not in done.stderr:
        raise subprocess.CalledProcessError(done.returncode, command, stderr=done.stderr)
    out = array("h")
    out.frombytes(done.stdout[: len(done.stdout) // 2 * 2])
    if sys.byteorder == "big":
        out.byteswap()
    return out


def _measured(data: array[int]) -> dict[str, Any]:
    """What a file sounds like: its ``length``, its ``peaks`` (0 to 1, ``PER_SECOND``), the parts
    with a voice (``talk``) and the digital silence (``joins``), in seconds."""

    def loud(start: int, stop: int) -> float:
        part = data[start:stop]
        return max(max(part), -min(part)) / 32768 if part else 0.0

    length = len(data) / RATE
    count = -(-len(data) * PER_SECOND // RATE)
    peaks = [
        round(loud(n * RATE // PER_SECOND, (n + 1) * RATE // PER_SECOND), 2) for n in range(count)
    ]
    steps = [loud(at, at + STEP) for at in range(0, len(data), STEP)]
    quiet = min(QUIET, max(steps, default=0) * 0.05)  # a soft recording has a lower floor

    def runs(on: list[bool]) -> list[Span]:
        out, start = [], None
        for n, here in enumerate([*on, False]):
            if here and start is None:
                start = n
            elif not here and start is not None:
                out.append((round(start * STEP / RATE, 3), round(min(n * STEP / RATE, length), 3)))
                start = None
        return out

    talk: list[Span] = []
    for start, end in runs([step > quiet for step in steps]):
        if talk and start - talk[-1][1] < PAUSE:  # a short stop inside a line
            talk[-1] = (talk[-1][0], end)
        else:
            talk.append((start, end))
    joins = [run for run in runs([step <= DIGITAL for step in steps]) if run[1] - run[0] >= JOIN]
    return {"length": round(length, 3), "peaks": peaks, "talk": talk, "joins": joins}


def measure(p: Project, file: str | None) -> dict[str, Any] | None:
    """Measure the sound of a file of the show (``_measured``), once for each file content.

    Returns:
        The measurement; ``peaks`` is empty when the file has no sound. None: the show has no such
        file here (a hosted show has only its name), ffmpeg is missing, or the file is damaged.
    """
    from vinci_core.config import default_home

    path = p.inside(p.root / file) if file else None
    if path is None or not path.is_file() or not path.stat().st_size:
        return None
    # The real digest, not the one that the take names: a show from somebody else can say
    # anything, and the cache serves every show.
    home = default_home() / "cache" / "olf-sounds"
    kept = home / f"{p.sha256(path)}.json"
    try:
        row = json.loads(kept.read_text(encoding="utf-8"))
        if row["version"] == VERSION:
            return row  # type: ignore[no-any-return]
    except (OSError, ValueError, KeyError, TypeError):
        pass  # not measured yet, or a damaged cache file
    try:
        row = _measured(samples(path)) | {"version": VERSION}
    except (OSError, subprocess.SubprocessError) as exc:
        log.warning("cannot read the sound of %s: %s", file, exc)
        return None
    log.info("measured the sound of %s: %.2f s, %d parts", file, row["length"], len(row["talk"]))
    draft = kept.with_suffix(f".{uuid.uuid4().hex[:8]}")
    try:
        home.mkdir(parents=True, exist_ok=True)
        draft.write_text(json.dumps(row), encoding="utf-8")
        draft.replace(kept)
    except OSError as exc:  # a full disk: it is measured again the next time
        log.warning("cannot keep the measurement of %s: %s", file, exc)
        draft.unlink(missing_ok=True)
    return row


def _pieces(row: dict[str, Any], kept: Any, count: int) -> tuple[list[Span], str]:
    """Where each of ``count`` lines is in a file, silence at its ends included, and how we know
    (see the top of this file). Empty when we do not know."""
    length, talk = row["length"], row["talk"]
    if count == 1:
        return [(0.0, length)], "one"
    try:
        given = [(float(a), float(b)) for a, b in kept or ()]
    except (TypeError, ValueError):  # a take file that a person changed
        given = []
    if len(given) == count and all(a < b for a, b in given):
        return given, "take"
    inside = [
        join for join in row["joins"] if talk and talk[0][0] < join[0] and join[1] < talk[-1][1]
    ]
    pauses = [(a[1], b[0]) for a, b in zip(talk, talk[1:], strict=False)]
    for gaps, source in ((inside, "joined"), (pauses, "pauses")):
        if len(gaps) == count - 1:
            starts, ends = [0.0, *(gap[1] for gap in gaps)], [*(gap[0] for gap in gaps), length]
            return list(zip(starts, ends, strict=True)), source
    return [], ""


def take_lines(p: Project, take_id: str, dialogue: list[dict[str, Any]]) -> dict[str, Any]:
    """The spoken lines of a dialogue take.

    Args:
        p: The show.
        take_id: The dialogue take.
        dialogue: The shot's lines (``speaker`` and ``line``).

    Returns:
        ``lines``: each with ``line`` (from 1), ``speaker``, ``words`` (what the take says, also
        when the script has other words now), ``time`` and ``end`` (seconds of its file where the
        voice starts and stops). Empty when there are no times. ``row`` is the measurement, or None.
    """
    data = p.docs[take_id].data
    row = measure(p, file_of(p, str(data.get("output") or "")))
    script = [line for line in dialogue if line.get("line")]
    spoken = str((data.get("provenance") or {}).get("prompt") or "").split("\n")
    # One line of the prompt for each line of the shot (render), unless a line has a line break.
    same = len(spoken) == len(script)
    words = spoken if same else [str(line["line"]) for line in script]
    out: list[dict[str, Any]] = []
    if row and script:
        pieces, source = _pieces(row, own_fields(data).get("lines"), len(script))
        for n, (start, end) in enumerate(pieces):
            voice = [part for part in row["talk"] if part[1] > start and part[0] < end]
            if not voice:  # a line with no voice in it: the count of lines is wrong
                log.info("%s: no voice in line %d of %d", take_id, n + 1, len(pieces))
                out = []
                break
            out.append(
                {
                    "line": n + 1,
                    "speaker": script[n].get("speaker"),
                    "words": words[n],
                    "time": round(max(start, voice[0][0]), 3),
                    "end": round(min(end, voice[-1][1]), 3),
                    "source": source,
                }
            )
        log.debug("%s: times of %d lines from %r", take_id, len(out), source)
    return {"lines": out, "row": row, "script": script}


def _plays(clip: dict[str, Any]) -> str | None:
    """The dialogue take that a clip plays (it has a file), or None."""
    speech = clip["dialogue_take"] or {}
    return speech["take"] if clip["audio"] == "separate" and speech.get("file") else None


def line_times(p: Project, view: dict[str, Any]) -> dict[int, list[Span]]:
    """When each spoken line of a cut is heard, in seconds of the cut, for the subtitles.

    Returns:
        Clip index -> the start and the end of each of its lines. A clip that is not there has no
        times (it plays its own sound, or nobody can say where its lines are).
    """
    out = {}
    for clip in view["clips"]:
        if take := _plays(clip):
            rows = take_lines(p, take, clip["dialogue"])["lines"]
            if rows:  # a dialogue take starts with its clip, whatever the trim of the picture is
                at = clip["start"]
                out[clip["index"]] = [(at + row["time"], at + row["end"]) for row in rows]
    return out


def sounds(p: Project, view: dict[str, Any]) -> list[dict[str, Any]]:
    """The sounds of a cut (or of a take: ``take_view``), the first one first.

    Returns:
        Each sound with ``kind``:

        - ``voice``: a line of a dialogue take, or the whole take (``line`` None) when nobody can
          say where its lines are.
        - ``missing``: a line of a shot that has no chosen dialogue take with a file yet. It has
          the share of the clip that its subtitle has, and the clip's own ``take``.
        - ``clip``: the own sound of a clip, when its file has a sound that can be heard.
        - ``music`` and ``sfx``: a cue of the audio list.

        Also ``clip`` (its index in the cut, None for a cue), ``take``, ``output`` (the take's
        file), ``speaker``, ``name`` (the first name), ``words``, ``from`` and ``to`` (seconds in
        the cut), ``time`` and ``end`` (seconds of the take's file), ``peaks`` (``PER_SECOND``) and
        ``stale``. A voice also has ``source``: how its times are known (the top of this file), ""
        when they are not.
    """
    names = {k: first_name(d.data.get("name"), k) for k, d in p.of_kind("character").items()}
    out: list[dict[str, Any]] = []

    def add(
        kind: str,
        clip: int | None,
        take: str,
        at: float,
        span: Span,
        measured: dict[str, Any] | None = None,
        *,
        line: int | None = None,
        speaker: Any = None,
        words: str = "",
        stale: bool | None = None,
        **more: Any,
    ) -> None:
        """Add the sound that plays ``span`` of the take's file from second ``at`` of the cut."""
        time, end = span
        if end - time < 0.01:  # the clip ends before it
            return
        first, last = int(time * PER_SECOND), math.ceil(end * PER_SECOND)
        doc = p.docs.get(take)
        out.append(
            {
                "kind": kind,
                "clip": clip,
                "take": take,
                "output": str(doc.data.get("output") or "") if doc else "",
                "line": line,
                "speaker": speaker,
                "name": names.get(str(speaker), str(speaker)) if speaker else "",
                "words": words,
                "from": round(at, 3),
                "to": round(at + end - time, 3),
                "time": round(time, 3),
                "end": round(end, 3),
                "peaks": measured["peaks"][first:last] if measured else [],
                "stale": stale,
            }
            | more
        )

    for clip in view["clips"]:
        index, at, length = clip["index"], clip["start"], clip["length"]
        speech = clip["dialogue_take"] or {}
        script = [line for line in clip["dialogue"] if line.get("line")]
        if take := _plays(clip):  # it starts with its clip, whatever the trim of the picture is
            found, old = take_lines(p, take, clip["dialogue"]), speech.get("stale")
            row = found["row"]
            for one in found["lines"]:
                who = {k: one[k] for k in ("line", "speaker", "words", "source")}
                span = (one["time"], min(one["end"], length))
                add("voice", index, take, at + one["time"], span, row, stale=old, **who)
            if not found["lines"]:  # the take as one sound
                speakers = {line.get("speaker") for line in script}
                who = {"speaker": speakers.pop() if len(speakers) == 1 else None, "source": ""}
                who |= {"words": " ".join(str(line["line"]) for line in script)}
                end = (row or {}).get("length") or speech.get("length") or length
                add("voice", index, take, at, (0.0, min(end, length)), row, stale=old, **who)
        elif not speech.get("file"):
            step = length / len(script) if script else 0.0
            base = 0.0 if clip["kind"] == "keyframe" else clip["in"]
            for n, one in enumerate(script):
                who = {"line": n + 1, "speaker": one.get("speaker"), "words": str(one["line"])}
                span = (base + n * step, base + (n + 1) * step)
                add("missing", index, clip["take"], at + n * step, span, **who)
        if clip["kind"] == "video" and clip["audio"] == "own" and not clip["missing"]:
            row = measure(p, clip["file"])
            if row and max(row["peaks"], default=0) >= HEARD:
                add(
                    "clip",
                    index,
                    clip["take"],
                    at,
                    (clip["in"], min(clip["out"], row["length"])),
                    row,
                )
    for cue in view["audio"]:
        kind = "sfx" if cue["kind"] == "sfx" else "music"
        span = (0.0, min(cue["length"], view["duration"] - cue["start"]))
        row = None if cue["missing"] else measure(p, cue["file"])
        what = {"words": cue["label"], "stale": cue["stale"]}
        add(kind, None, cue["take"], cue["start"], span, row, **what)
    return sorted(out, key=lambda row: (row["from"], row["to"]))


def take_view(p: Project, take_id: str) -> dict[str, Any]:
    """One take as a cut of one clip that plays all of it (``cut_view``), for ``sounds``.

    Raises:
        OlfError: No such take, or it is a take of a cue.
    """
    take, shot = p.of_kind("take").get(take_id), take_id.rsplit("/", 1)[0]
    if take is None or shot not in p.of_kind("shot"):
        raise OlfError(f"no such take of a shot: {take_id[:80] or '(empty)'}")
    kind, file = take.data.get("kind"), file_of(p, str(take.data.get("output") or ""))
    was = {k: p.docs[shot].data.get(k) for k in ("duration", "dialogue")} | kept(p, take_id)
    length = seconds(take.data.get("duration"))
    if kind == "audio":
        speech: Any = {"take": take_id, "file": file, "length": length}
        length = (measure(p, file) or {}).get("length") or length
    else:
        speech = dialogue_take(p, shot)
        length = length or seconds(was["duration"], 3.0)
    clip = {
        "index": 0,
        "take": take_id,
        "shot": shot,
        "kind": kind,
        "file": file,
        "in": 0.0,
        "out": length,
        "length": length,
        "start": 0.0,
        "audio": "separate" if kind == "audio" else "own",
        "dialogue_take": speech,
        "missing": file is None,
        "dialogue": [x for x in was["dialogue"] or [] if isinstance(x, dict)],
    }
    return {"episode": shot.split("/")[0], "clips": [clip], "duration": length, "audio": []}


def sound_view(p: Project, *, episode: str = "", take: str = "") -> dict[str, Any]:
    """The sounds of an episode's cut or of one take, and the subtitles of the cut, for the Studio.

    Returns:
        ``sounds`` (see above), and for a cut its ``revision`` and ``captions``: the start, the end
        and the words of each subtitle, as an export with sound has them.
    """
    from vinci_olf.export import cues

    if take:
        return {"take": take, "sounds": sounds(p, take_view(p, take)), "captions": []}
    view = cut_view(p, episode)
    rows = sounds(p, view)
    log.info("sounds of %s: %d in %d clips", episode, len(rows), len(view["clips"]))
    captions = [
        [round(a, 3), round(b, 3), text] for a, b, text in cues(view, times=line_times(p, view))
    ]
    return {
        "episode": episode,
        "revision": view["revision"],
        "sounds": rows,
        "captions": captions,
    }


def cited(p: Project, take_id: str, sound: Any, at: dict[str, Any]) -> dict[str, Any]:
    """Check which sound a citation points at, and say what is heard there, for the agent.

    Args:
        p: The show.
        take_id: The take whose file has the sound; for a missing line, the take on the picture.
        sound: ``kind`` (as in ``sounds``) and ``line`` (from 1; for ``voice`` it can be left out).
        at: The checked citation: its ``time`` and ``cut``.

    Returns:
        ``sound`` as the thread keeps it: ``kind``, and when they are known ``line``, ``speaker``,
        ``name``, ``words``, ``from`` and ``to`` (the whole sound in seconds of the take's file).
        For a cue also ``shot``: the shot that the director saw, because a cue has none.

    Raises:
        OlfError: The take has no such sound.
    """
    kind = sound.get("kind") if isinstance(sound, dict) else None
    line = sound.get("line") if isinstance(sound, dict) else None
    data, home = p.docs[take_id].data, take_id.rsplit("/", 1)[0]
    cue = home not in p.of_kind("shot")
    fits = {
        "voice": data.get("kind") == "audio" and not cue,
        "music": data.get("kind") == "audio" and cue,
        "sfx": data.get("kind") == "audio" and cue,
        "clip": data.get("kind") == "video",
        "missing": data.get("kind") in ("keyframe", "video") and line is not None,
    }
    if not isinstance(kind, str) or not fits.get(kind):
        raise OlfError(f"{take_id} has no such sound (sound.kind: {', '.join(fits)})")
    if line is not None and (type(line) is not int or line < 1):
        raise OlfError("sound.line counts from 1")
    out: dict[str, Any] = {"kind": kind}
    if cue:
        view = p.docs.get(str((at.get("cut") or {}).get("episode")))
        rows = (view.data.get("cut") if view else None) or []
        index = (at.get("cut") or {}).get("clip", 0)
        shot = str(rows[index].get("take") or "").rsplit("/", 1)[0] if index < len(rows) else ""
        label = str((cue_view(p, home) or {}).get("description") or home)[:MAX_WORDS]
        return {"sound": out | {"words": label}} | ({"shot": shot} if shot else {})
    if kind == "clip":
        return {"sound": out}
    said = kept(p, take_id).get("dialogue", resolve(p, home).get("dialogue"))
    rows = [x for x in said or [] if isinstance(x, dict)]
    script = [row for row in rows if row.get("line")]
    if line is not None and line > len(script):
        raise OlfError(f"{home} has {len(script)} lines of dialogue, not {line}")
    chosen = script if line is None else [script[line - 1]]
    speakers = {row.get("speaker") for row in chosen}
    out |= {"line": line, "speaker": speakers.pop() if len(speakers) == 1 else None}
    out |= {"words": " ".join(str(row["line"]) for row in chosen)}
    if kind == "voice" and line is not None:
        found = take_lines(p, take_id, rows)["lines"]
        if line <= len(found):
            row = found[line - 1]
            out |= {"words": row["words"], "from": row["time"], "to": row["end"]}
    out["words"] = out["words"][:MAX_WORDS]
    if speaker := p.docs.get(str(out["speaker"])):
        out["name"] = first_name(speaker.data.get("name"), out["speaker"])
    return {"sound": {k: v for k, v in out.items() if v not in (None, "")}}


def whole_sound(sound: Any) -> bool:
    """True when ``sound`` of a citation in a thread file has the fields that readers use."""
    span = [sound[key] for key in ("from", "to") if key in sound]
    return bool(
        sound["kind"] in KINDS
        and all(isinstance(sound.get(key, ""), str) for key in ("speaker", "name", "words"))
        and (type(sound.get("line", 1)) is int and sound.get("line", 1) > 0)
        and all(type(value) in (int, float) and value >= 0 for value in span)
        and len(span) != 1
        and (not span or span[0] < span[1])
    )


def heard(cite: dict[str, Any]) -> str:
    """What a cited sound is, in words: for an agent, and for the title of a note."""
    sound = cite["sound"]
    who, words = sound.get("name") or sound.get("speaker") or "", sound.get("words", "")
    quoted = json.dumps(words, ensure_ascii=False) if words else ""
    if sound["kind"] == "clip":
        return "the sound of the clip"
    if sound["kind"] in ("music", "sfx"):
        return f"{'music' if sound['kind'] == 'music' else 'effect'}: {quoted}"
    said = f"{who or 'a voice'} says {quoted}" if quoted else "the dialogue"
    return said if sound["kind"] == "voice" else f"no voice take in the film yet: {said}"

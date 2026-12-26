"""An episode's cut list as clips on a timeline (SPEC.md, the episode ``cut`` and ``audio`` lists).

The Studio's Cut screen and ``vinci olf export`` read ``cut_view``. ``use_approved`` puts the
approved takes in the cut; ``vinci_olf.edit.set_clip`` changes one clip. A host calls
``change_cut``, which does both and refuses a change made on an old view.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from typing import Any

from vinci_olf.api import file_of
from vinci_olf.edit import set_clip, set_cut, span, trim_problem
from vinci_olf.grade import matrix, read_grade
from vinci_olf.project import OlfError, Project, seconds
from vinci_olf.resolve import cue_view, resolve, stale

log = logging.getLogger(__name__)
FADE = 0.5  # seconds a fade overlaps the end of the clip before it (vinci_media.join_clips)
PREFIX = {"keyframe": "kf", "video": "v", "audio": "a"}  # take IDs: kf1, v1, a1


def _episode(p: Project, episode_id: str) -> Any:
    if p.kind(episode_id) != "episode" or episode_id not in p.docs:
        raise OlfError(f"{episode_id}: no such episode")
    return p.docs[episode_id]


def play_order(p: Project, episode_id: str) -> list[str]:
    """The episode's shots in play order: listed scenes first, then the others; shots by ID."""
    episode = _episode(p, episode_id)
    listed = [s for s in episode.data.get("scenes") or [] if isinstance(s, str) and s in p.docs]
    others = sorted(
        s for s in p.of_kind("scene") if s.startswith(f"{episode_id}/") and s not in listed
    )
    shots = sorted(p.of_kind("shot"))
    return [shot for scene in listed + others for shot in shots if shot.rsplit("/", 1)[0] == scene]


def takes(p: Project, shot_id: str, kind: str) -> list[str]:
    """A shot's takes of one kind (``keyframe``, ``video``, ``audio``), oldest first."""
    pattern = re.compile(rf"{re.escape(shot_id)}/{PREFIX[kind]}(\d+)")
    found = [(int(m[1]), t) for t in p.of_kind("take") if (m := pattern.fullmatch(t))]
    return [t for _, t in sorted(found)]


def rejected(p: Project, take_id: str) -> bool:
    """A person rejected the take, so nothing uses it or waits for it."""
    return bool(p.docs[take_id].data.get("status") == "rejected")


def usable_takes(p: Project, shot_id: str, kind: str) -> list[str]:
    """``takes`` without the rejected ones."""
    return [t for t in takes(p, shot_id, kind) if not rejected(p, t)]


def pick_take(p: Project, shot_id: str) -> str | None:
    """The take a shot gives the cut: an approved video (the chosen one first), else an
    approved keyframe, which plays as a still. ``None`` when nothing is approved."""
    select = p.docs[shot_id].data.get("select") or {}
    for kind in ("video", "keyframe"):
        approved = [
            t for t in takes(p, shot_id, kind) if p.docs[t].data.get("status") == "approved"
        ]
        chosen = f"{shot_id}/{select[kind]}" if select.get(kind) else None
        if chosen in approved:
            return chosen
        if approved:
            return approved[-1]
    return None


def dialogue_take(p: Project, shot_id: str) -> dict[str, Any] | None:
    """The shot's chosen dialogue take (``select.audio``), which a clip plays with
    ``audio: separate``: ``{"take", "file", "length", "status"}``, or ``None``."""
    select = p.docs[shot_id].data.get("select") if shot_id in p.docs else None
    name = select.get("audio") if isinstance(select, dict) else None  # a wrong shape is an issue
    take = p.docs.get(f"{shot_id}/{name}") if name else None
    if take is None:
        return None
    return {
        "take": f"{shot_id}/{name}",
        "file": file_of(p, str(take.data.get("output") or "")),
        "length": seconds(take.data.get("duration")),
        "status": take.data.get("status"),
    }


def use_approved(
    p: Project, episode_id: str, notes: list[str] | None = None
) -> list[dict[str, Any]]:
    """Put the approved take of each shot in the cut, and keep the director's edit.

    A clip that is in the cut keeps its place, trim, transition, sound and grade, also when its
    shot plays more than once. Only a clip whose shot has no approved take leaves the cut. An
    approved shot that is not in the cut goes after the shot before it in play order.

    A new clip whose chosen dialogue take is approved plays it as separate sound (``audio:
    separate``): the dialogue is a take of its own, and a video model's sound rarely has it.

    Args:
        p: The loaded project.
        episode_id: The episode.
        notes: Gets a sentence for each thing that the director may have to look at: a clip that
            left the cut, a trim that does not fit the new take (the clip then plays without it,
            as it cannot play a part that is not there), and approved dialogue that a kept clip
            does not play.

    Raises:
        OlfError: No shot of the episode has an approved take.
    """
    said = notes if notes is not None else []
    order = play_order(p, episode_id)
    picks = {shot: take for shot in order if (take := pick_take(p, shot))}
    if not picks:
        raise OlfError(f"{episode_id}: no approved takes yet; approve a keyframe or a video first")

    def speaks(shot: str) -> bool:
        speech = dialogue_take(p, shot)
        return speech is not None and speech["status"] == "approved"

    rows: list[dict[str, Any]] = []
    silent: list[str] = []
    for old in _episode(p, episode_id).data.get("cut") or []:
        if not isinstance(old, dict):  # a wrong shape by hand is an issue, and it holds no edit
            continue
        shot = _shot(old)
        if shot not in picks:
            said.append(f"{shot} left the cut: it has no approved take.")
            continue
        row = dict(old) | {"take": picks[shot]}
        if why := trim_problem(p, row):
            row.pop("in", None)
            row.pop("out", None)
            said.append(f"{shot} plays without its trim: {why}. Set the trim again.")
        if speaks(shot) and row.get("audio") != "separate" and shot not in silent:
            silent.append(shot)
        rows.append(row)
    if silent:
        said.append(f"Approved dialogue is not used by {', '.join(silent)}: see Audio of the clip.")
    for n, shot in enumerate(order):
        if shot in picks and shot not in map(_shot, rows):
            new = {"take": picks[shot]} | ({"audio": "separate"} if speaks(shot) else {})
            rows.insert(_place(order[:n], order[n + 1 :], [_shot(row) for row in rows]), new)
    log.info("episode %s: approved takes in the cut, notes: %s", episode_id, said)
    return set_cut(p, episode_id, rows)


def _shot(row: dict[str, Any]) -> str:
    return str(row.get("take") or "").rsplit("/", 1)[0]


def _place(before: list[str], after: list[str], cut: list[str]) -> int:
    """Where a new shot goes in the cut: after the nearest shot before it in play order (after
    all its clips in a row there), else in front of the nearest shot after it."""
    for shot in reversed(before):
        if shot in cut:
            at = cut.index(shot)
            while at < len(cut) and cut[at] == shot:
                at += 1
            return at
    return next((cut.index(shot) for shot in after if shot in cut), 0)


def revision(p: Project, episode_id: str) -> str:
    """A short name for the cut list as it is now: any change of a clip gives another one."""
    return revision_of(_episode(p, episode_id).data.get("cut") or [])


def revision_of(rows: list[Any]) -> str:
    """``revision`` of the rows of a cut list."""
    return hashlib.sha256(json.dumps(rows, sort_keys=True, default=str).encode()).hexdigest()[:12]


def change_cut(
    p: Project,
    episode_id: str,
    *,
    approved: bool = False,
    clip: int | None = None,
    fields: dict[str, Any] | None = None,
    seen: Any = None,
) -> dict[str, Any]:
    """Change the cut for a host: use the approved takes, or change one clip.

    Args:
        p: The loaded project.
        episode_id: The episode.
        approved: Run ``use_approved``.
        clip: The clip to change (from 0), with ``fields`` (``vinci_olf.edit.set_clip``).
        fields: The fields to change.
        seen: The ``revision`` of the ``cut_view`` that the caller changed, or None (no check). A
            clip has only its place as a name, so a change on an old view can hit another clip.

    Returns:
        The new ``cut_view``, with ``notes`` (sentences from ``use_approved``).

    Raises:
        OlfError: The change is wrong, or the cut is not the one the caller saw (``status`` 409).
            Nothing is written then.
    """
    if seen is not None and seen != (now := revision(p, episode_id)):
        log.info("cut %s: refused a change of revision %s, now %s", episode_id, seen, now)
        old = OlfError("The cut changed after you opened it. Look at the new cut, then try again")
        old.status = 409
        raise old
    notes: list[str] = []
    if approved:
        use_approved(p, episode_id, notes)
    elif clip is not None:
        set_clip(p, episode_id, clip, **(fields or {}))
    return cut_view(p, episode_id) | {"notes": notes}


def cut_view(p: Project, episode_id: str) -> dict[str, Any]:
    """Return the cut as clips on a timeline, for the Cut screen and for export.

    Each clip has its take, kind (a keyframe plays as a still), file, trims, length, start on
    the timeline (a fade starts ``FADE`` seconds before the clip before it ends), transition,
    audio source, the shot's chosen dialogue take (``dialogue_take``), color ``grade`` with its
    ``matrix`` (``vinci_olf.grade``; both None with no grade), stale flag and dialogue lines (for
    subtitles). ``revision`` names this state of the cut (``change_cut``).
    """
    episode = _episode(p, episode_id)
    cache: dict[str, dict[str, Any]] = {}
    clips: list[dict[str, Any]] = []
    at = 0.0
    for index, row in enumerate(episode.data.get("cut") or []):
        take_id, shot_id = str(row.get("take") or ""), _shot(row)
        take, shot = p.docs.get(take_id), p.docs.get(shot_id)
        kind = (take.data.get("kind") if take else None) or (
            "keyframe" if "/kf" in take_id else "video"
        )
        file = file_of(p, str(take.data.get("output") or "")) if take else None
        start, end, _ = span(p, row)
        fade = row.get("transition") == "fade" and index > 0
        at = max(at - FADE, 0.0) if fade else at
        speech = dialogue_take(p, shot_id) if shot else None
        grade = read_grade(row)
        try:
            view = cache.setdefault(shot_id, resolve(p, shot_id))
            dialogue = [line for line in view.get("dialogue") or [] if isinstance(line, dict)]
            is_stale = stale(p, take_id, cache) if take else None
            if speech:  # an old line in a stale dialogue take would not match the subtitles
                speech["stale"] = stale(p, speech["take"], cache)
        except OlfError:
            dialogue, is_stale = [], None
        clips.append(
            {
                "index": index,
                "take": take_id,
                "shot": shot_id,
                "kind": kind,
                "file": file,
                "in": start,
                "out": end,
                "length": max(end - start, 0.0),
                "start": round(at, 3),
                "transition": "fade" if fade else "cut",
                "audio": row.get("audio") or "own",
                "dialogue_take": speech,
                "grade": grade,
                "matrix": matrix(grade),
                "stale": is_stale,
                "missing": take is None or file is None,
                "dialogue": dialogue,
            }
        )
        at += max(end - start, 0.0)
    defaults = p.manifest.get("defaults") or {}
    return {
        "episode": episode_id,
        "file": p.rel(episode.path),
        # The export frame: 16:9 files use it, 9:16 files crop it (vinci_olf.export).
        "format": {
            "resolution": str(defaults.get("resolution") or "1920x1080"),
            "fps": defaults.get("fps") or 24,
        },
        "revision": revision(p, episode_id),
        "clips": clips,
        "duration": round(at, 3),
        # A clip is stale when its take is, or when the separate dialogue it plays is.
        "stale": sum(
            1
            for clip in clips
            if clip["stale"]
            or (clip["audio"] == "separate" and (clip["dialogue_take"] or {}).get("stale"))
        ),
        "missing": sum(1 for clip in clips if clip["missing"]),
        "audio": audio_rows(p, episode.data.get("audio")),
    }


def audio_rows(p: Project, rows: Any) -> list[dict[str, Any]]:
    """The episode's audio list as blocks on the timeline (COREPRODUC-551): each music or SFX
    take with its cue, label, file, start, length, volume, ducking and stale flag."""
    out: list[dict[str, Any]] = []
    for index, row in enumerate(rows if isinstance(rows, list) else []):
        if not isinstance(row, dict):
            continue
        take_id = str(row.get("take") or "")
        take, cue_id = p.docs.get(take_id), take_id.rsplit("/", 1)[0]
        try:
            cue = cue_view(p, cue_id)
        except OlfError:
            cue = {}
        file = file_of(p, str(take.data.get("output") or "")) if take else None
        out.append(
            {
                "index": index,
                "take": take_id,
                "cue": cue_id,
                "kind": cue.get("kind"),
                "label": cue.get("description") or cue_id,
                "file": file,
                "start": seconds(row.get("start"), 0.0),
                "length": seconds(
                    take.data.get("duration") if take else None, float(cue.get("duration") or 0)
                ),
                "volume": float(row.get("volume", 1.0)),
                "duck": bool(row.get("duck_under_dialogue")),
                "stale": stale(p, take_id) if take else None,
                "missing": file is None,
            }
        )
    return out

"""Edit OLF files the way a person does: a take's status and notes, a shot's ``select``, the cut.

SPEC.md: people SHOULD edit only ``status`` and ``notes`` in take files, and ``select``
records the chosen takes of a shot. Edits change only their own line, so the rest of a
hand-written file (comments, spacing, ``{ key: value }`` style) stays byte for byte
(SPEC.md rule 7, diff-friendly). Each edit is parsed again before it is saved.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import shutil
import tempfile
from collections.abc import Callable, Collection
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

from ruamel.yaml import YAML

from vinci_olf.grade import clean_grade
from vinci_olf.project import OlfError, Project, _plain, own_fields, read, seconds, swap

log = logging.getLogger(__name__)
STATUSES = ("draft", "candidate", "approved", "rejected")
SELECT_PREFIX = {"keyframe": "kf", "video": "v", "audio": "a"}
KEPT = ("duration", "dialogue")  # what the cut reads of a shot


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _put(
    lines: list[str], start: int, end: int, indent: str, key: str, value: str | list[str] | None
) -> None:
    """Set ``key: value`` among ``lines[start:end]`` at ``indent``; ``None`` removes the key.

    A list value is a block: ``key:`` and then those lines. A key that holds a block (deeper
    lines, or ``-`` items at its own indent) is replaced with its block.
    """
    new = (
        []
        if value is None
        else [f"{indent}{key}:\n", *value]
        if isinstance(value, list)
        else [f"{indent}{key}: {value}\n"]
    )
    head = re.compile(rf"^{re.escape(indent)}{re.escape(key)}:(\s|$)")

    def inside(line: str) -> bool:
        deeper = _indent(line) > len(indent)
        return deeper or (_indent(line) == len(indent) and line.lstrip().startswith("- "))

    for i in range(start, end):
        if head.match(lines[i]):
            j = i + 1
            while j < end and lines[j].strip() and inside(lines[j]):
                j += 1
            lines[i:j] = new
            return
    if value is not None:
        k = end
        while k > start and not lines[k - 1].strip():
            k -= 1
        if k and not lines[k - 1].endswith("\n"):
            lines[k - 1] += "\n"
        lines[k:k] = new


def shot_block(lines: list[str], shot_id: str) -> tuple[int, int, str]:
    """Return ``(first, end, indent)``: the lines that hold a shot's keys, and their indent.

    A shot in its own file is the whole file at the top level. An inline shot in its scene
    file runs from the line after ``- id: <shot>`` to the next item or a smaller indent.
    """
    item = re.compile(rf"^(\s*)-(\s+)id:\s*[\"']?{re.escape(shot_id)}[\"']?\s*(#.*)?$")
    for i, line in enumerate(lines):
        if match := item.match(line.rstrip("\n")):
            dash = len(match[1])
            end = next(
                (
                    j
                    for j in range(i + 1, len(lines))
                    if lines[j].strip() and _indent(lines[j]) <= dash
                ),
                len(lines),
            )
            return i + 1, end, " " * (dash + 1 + len(match[2]))  # keys after the "- id:" line
    return 0, len(lines), ""


def _save(
    path: Path, lines: list[str], ok: Callable[[Any], bool], dry_run: bool = False
) -> None:
    """Write ``lines`` only when they parse and ``ok`` accepts the parsed data. ``dry_run``: only
    these checks."""
    text = "".join(lines)
    try:
        data = YAML(typ="safe", pure=True).load(text)
    except Exception as exc:  # noqa: BLE001 - never save a file that no longer parses
        raise OlfError(
            f"{path.name}: the edit would break the YAML ({exc}); nothing was saved"
        ) from exc
    if not ok(data):
        raise OlfError(f"{path.name}: could not edit this file safely; nothing was saved")
    if dry_run:
        return
    # Resolve symlinks so atomic replacement updates the backing file instead of replacing the link.
    target = path.resolve() if path.is_symlink() else path
    # Bug fixed (first occurrence, found in a review, COREPRODUC-1024): one edit changed the end of
    # each line of a file from Windows.
    end = "\r\n" if target.exists() and b"\r\n" in target.read_bytes() else "\n"
    fd, tmp = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline=end) as handle:
            handle.write(text)
        if target.exists():
            shutil.copymode(target, tmp)
        swap(Path(tmp), target)
    except Exception:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def set_take(
    p: Project,
    take_id: str,
    *,
    status: str | None = None,
    notes: str | None = None,
    renew: bool = False,
    by: str = "",
) -> dict[str, Any]:
    """Change a take's ``status`` and/or ``notes`` (an empty note removes it).

    A change to ``approved`` also writes ``approved_at`` (UTC, whole seconds). An approve of a
    take that is already approved keeps the first time, so an agent that approves again changes
    nothing. Any other status removes ``approved_at``; a call with no status leaves it.

    Args:
        p: The loaded project.
        take_id: The take, for example ``e01/s01/sh010/v2``.
        status: The new OLF status, or None to keep it.
        notes: The new note ("" removes it), or None to keep it.
        renew: With ``approved``: write a new ``approved_at`` even when the take is already
            approved. The Studio sends it for a new decision of the director (Use v1 / Keep v1).
        by: With ``approved``: the agent that decides in the director's place (COREPRODUC-1090). It
            stays in the take as ``approved_by`` (``extensions.x-vinci``, so that an older version
            reads the file) until the next decision. "" is the director.

    Raises:
        OlfError: The take is missing or the status is not an OLF status.
    """
    doc = p.docs.get(take_id)
    if doc is None or p.kind(take_id) != "take":
        raise OlfError(f"{take_id}: no such take")
    if status is not None and status not in STATUSES:
        raise OlfError(f"status must be one of {', '.join(STATUSES)}, not {status!r}")
    lines = doc.path.read_text(encoding="utf-8").splitlines(keepends=True)
    note = None if notes is None else notes.strip()
    # "" keeps approved_at as it is; None removes it; a time writes it (quoted: always a string).
    at: str | None = ""
    if status == "approved" and (renew or doc.data.get("status") != "approved"):
        at = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    elif status not in (None, "approved"):
        at = None
    if status is not None:
        _put(lines, 0, len(lines), "", "status", status)
    if at != "":
        _put(lines, 0, len(lines), "", "approved_at", json.dumps(at) if at else None)
    kept = doc.data.get("extensions")
    more: dict[str, Any] = dict(kept) if isinstance(kept, dict) else {}
    ours = {key: value for key, value in own_fields(doc.data).items() if key != "approved_by"}
    ours |= {"approved_by": by} if by else {}
    if other := at != "" and ours != own_fields(doc.data):  # another one decided
        more |= {"x-vinci": ours}
        _put(lines, 0, len(lines), "", "extensions", json.dumps(more, ensure_ascii=False))
    if note is not None:
        _put(lines, 0, len(lines), "", "notes", json.dumps(note) if note else None)

    def ok(data: Any) -> bool:
        good = status is None or data.get("status") == status
        good = good and (at == "" or data.get("approved_at") == at)
        good = good and (not other or _says(more, data))
        return good and (note is None or data.get("notes", "") == note)

    _save(doc.path, lines, ok)
    said = at or ("removed" if at is None else "kept")
    log.info("take %s: status=%s approved_at=%s notes=%s", take_id, status, said, note)
    saved: dict[str, Any] = read(doc.path)
    doc.data = saved
    return saved


def set_select(p: Project, shot_id: str, **choices: str | None) -> dict[str, Any]:
    """Set or clear ``select.keyframe`` / ``select.video`` / ``select.audio`` of a shot.

    The change goes into the file that holds the shot (inline in its scene, or its own
    file), as one line in the spec's style: ``select: { keyframe: kf3, video: v2 }``.
    ``None`` clears a choice.

    Raises:
        OlfError: The shot or the named take is missing, or the take is of another kind.
    """
    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    for key, name in choices.items():
        if key not in SELECT_PREFIX:
            raise OlfError(f"select has no field {key!r}")
        if name is not None and not re.fullmatch(rf"{SELECT_PREFIX[key]}\d+", name):
            raise OlfError(f"select.{key} must look like {SELECT_PREFIX[key]}1, not {name!r}")
        if name is not None and f"{shot_id}/{name}" not in p.docs:
            raise OlfError(f"select.{key}: take {shot_id}/{name} is missing")
    merged = {**(doc.data.get("select") or {}), **choices}
    select = {k: merged[k] for k in SELECT_PREFIX if merged.get(k)}
    value = "{ " + ", ".join(f"{k}: {v}" for k, v in select.items()) + " }" if select else None
    lines = doc.path.read_text(encoding="utf-8").splitlines(keepends=True)
    first, end, indent = shot_block(lines, shot_id)
    _put(lines, first, end, indent, "select", value)

    def ok(data: Any) -> bool:
        shots = data.get("shots") or []
        node: dict[str, Any] = (
            data
            if data.get("id") == shot_id
            else next((s for s in shots if s.get("id") == shot_id), {})
        )
        return (node.get("select") or {}) == select

    _save(doc.path, lines, ok)
    log.info("shot %s: select=%s", shot_id, select)
    doc.data = (
        {**doc.data, "select": select}
        if select
        else {k: v for k, v in doc.data.items() if k != "select"}
    )
    return select


CUT_FIELDS = ("take", "in", "out", "transition", "audio", "grade")
CUT_DEFAULTS = {"transition": "cut", "audio": "own"}


def _time(key: str, value: Any) -> str:
    """A trim point as the YAML has it: ``0.2s``, or seconds+frames (``3+12``) as written."""
    if (number := seconds(value, -1)) < 0 or not math.isfinite(number):
        raise OlfError(f"{key} must be a time in seconds, 0 or more, not {value!r}")
    return str(value) if "+" in str(value) else f"{number:g}s"


def kept(p: Project, take_id: str) -> dict[str, Any]:
    """The ``duration`` and the ``dialogue`` that a take keeps from before a proposed take changed
    them (``extensions.x-vinci``, ``keep``). Without them, a take has those of its shot; one that
    an edit by hand broke is none."""
    take = p.docs.get(take_id)
    ours = own_fields(take.data) if take else {}
    return {k: ours[k] for k in KEPT if k in ours and _fits(k, ours[k])}


def _fits(key: str, value: Any) -> bool:
    """Whether a kept value is one that a shot can have. None: the shot had none."""
    if value is None:
        return True
    if key == "duration":
        return seconds(value, -1) >= 0
    return isinstance(value, list) and all(isinstance(line, dict) for line in value)


def _says(extensions: dict[str, Any], data: Any) -> bool:
    return bool(data.get("extensions") == extensions)


def keep(p: Project, shot_id: str, was: dict[str, Any], new: Collection[str]) -> None:
    """Write what a shot says now (``was``) on each of its takes but the ``new`` ones, before the
    shot says something else: so a clip in the film plays as long as before, with the same words.
    A take that has a value already keeps that one: it is older."""
    for take_id, doc in p.of_kind("take").items():
        if take_id.rsplit("/", 1)[0] != shot_id or take_id in new:
            continue
        older = kept(p, take_id)
        if was.keys() <= older.keys():
            continue
        old = doc.data.get("extensions")
        more = old if isinstance(old, dict) else {}
        more = more | {"x-vinci": own_fields(doc.data) | was | older}
        lines = doc.path.read_text(encoding="utf-8").splitlines(keepends=True)
        _put(lines, 0, len(lines), "", "extensions", json.dumps(more, ensure_ascii=False))
        _save(doc.path, lines, partial(_says, more))
        doc.data = read(doc.path)
        log.info("take %s: keeps %s of before", take_id, sorted(was))


def _length(p: Project, take_id: str) -> float:
    """How long a take's clip plays when its row says nothing: the length of its shot."""
    shot = p.docs.get(take_id.rsplit("/", 1)[0])
    return seconds(kept(p, take_id).get("duration", shot.data.get("duration") if shot else None))


def span(p: Project, row: dict[str, Any]) -> tuple[float, float, float]:
    """What a cut row plays of its take: ``(start, end, length of the take)`` in seconds.

    A clip plays for its shot's length unless the row sets ``out``: a model's shortest clip is
    often longer than the shot (a 3.5 s shot gets 5 s from a model with 5 s clips). The length of
    a take is 0 when it has none (a still) or does not say it.
    """
    take_id = str(row.get("take") or "")
    take, length = p.docs.get(take_id), _length(p, take_id)
    video = take is not None and take.data.get("kind") == "video"
    real = seconds(take.data.get("duration")) if take and video else 0.0
    start, full = seconds(row.get("in")), real or length
    return start, seconds(row.get("out")) or (min(full, start + length) if length else full), real


def trim_problem(p: Project, row: dict[str, Any]) -> str:
    """Why a cut row's trim does not fit its take, or ``""``: the clip would play nothing, or go
    past the end of the take. A take that does not say its length passes the second check."""
    start, end, real = span(p, row)
    if not ("in" in row or "out" in row) or (start < end and (not real or end <= real + 0.05)):
        return ""
    name = str(row["take"]).rsplit("/", 1)[-1]
    trim = f"{start:g} s to {f'{end:g} s' if row.get('out') else 'the end'}"
    return f"its trim ({trim}) does not fit {name}" + (f" ({real:g} s long)" if real else "")


def _flow(value: Any) -> str:
    """A map on one line, in the spec's style: ``{ take: e01/s01/sh010/v1, in: 1s }``."""
    if isinstance(value, bool):
        return str(value).lower()
    if not isinstance(value, dict):
        return str(value)
    return "{ " + ", ".join(f"{k}: {_flow(v)}" for k, v in value.items()) + " }"


def _block(lines: list[str], key: str) -> tuple[int, int] | None:
    """The lines of a list of an episode (``cut`` or ``audio``): its key, its items and the comments
    between them. The blank lines and the comments above the next key are not a part of it."""
    top = next((n for n, line in enumerate(lines) if re.match(rf"{key}:(\s|$)", line)), None)
    if top is None:
        return None
    end = next(
        (n for n in range(top + 1, len(lines)) if re.match(r"[^\s#-]", lines[n])), len(lines)
    )
    while end > top + 1 and re.match(r"#|\s*$", lines[end - 1]):
        end -= 1
    return top, end


def _pairs(old: list[Any], want: list[Any]) -> list[int | None]:
    """For each item of ``want``, the item of ``old`` that it was: the same one, else one with the
    same take, else one of the same shot. Each is used once, and the one at the same place wins."""

    def take(row: Any) -> str:
        return str(row.get("take") or "") if isinstance(row, dict) else ""

    same = (
        lambda a, b: a == b,
        lambda a, b: take(a) == take(b) != "",
        lambda a, b: take(a).rpartition("/")[0] == take(b).rpartition("/")[0] != "",
    )
    found: list[int | None] = [None] * len(want)
    for test in same:
        for n, row in enumerate(want):
            fits = [k for k, was in enumerate(old) if k not in found and test(was, row)]
            if found[n] is None and fits:
                found[n] = n if n in fits else fits[0]
    return found


def _list_lines(lines: list[str], key: str, old: list[Any], want: list[Any]) -> list[str] | None:
    """The episode's lines with only the changed items of a list written again: the comments and
    the style of a hand-written list stay, and a comment above or beside an item goes with it.
    None: the list is not one item after another, each on a line of its own."""
    block = _block(lines, key)
    if not block or not old or not want or not re.match(rf"{key}:\s*(#|$)", lines[block[0]]):
        return None
    top, end = block
    at = [n for n in range(top + 1, end) if re.match(r"\s*- ", lines[n])]
    if len(at) != len(old):
        return None
    dash = _indent(lines[at[0]])
    # Where the lines of each item start (the comments above it) and where they end.
    items, start = [], top + 1
    for n in at:
        stop = n + 1
        while stop < end and lines[stop].strip() and _indent(lines[stop]) > dash:
            if lines[stop].lstrip().startswith("#"):
                break
            stop += 1
        items.append((start, n, stop))
        start = stop
    out = lines[: top + 1]
    for k, row in zip(_pairs(old, want), want, strict=True):
        if k is None:
            out.append(f"{' ' * dash}- {_flow(row)}\n")
            continue
        start, n, stop = items[k]
        if row == old[k]:
            out += lines[start:stop]
            continue
        place = re.search(r"\{(?:[^{}]|\{[^{}]*\})*\}", lines[n]) if stop == n + 1 else None
        text = f"{' ' * dash}- {_flow(row)}\n"
        if place:
            text = lines[n][: place.start()] + _flow(row) + lines[n][place.end() :]
        out += [*lines[start:n], text]
    if not out[-1].endswith("\n"):
        out[-1] += "\n"
    out += lines[items[-1][2] :]
    try:
        data = YAML(typ="safe", pure=True).load("".join(out))
    except Exception:  # noqa: BLE001 - an item in another style
        return None
    return out if [dict(row) for row in data.get(key) or []] == want else None


def cut_rows(p: Project, episode_id: str, key: str = "cut") -> list[dict[str, Any]]:
    """The rows of an episode's ``cut`` list, or of its ``audio`` list (``key``), as copies.

    Raises:
        OlfError: The episode is missing, or the list has a row that is no clip or sound (words that
            a person wrote there). The row stays in the file: nobody but that person knows what it
            is for.
    """
    doc = p.docs.get(episode_id)
    if doc is None or p.kind(episode_id) != "episode":
        raise OlfError(f"{episode_id}: no such episode")
    rows, what = doc.data.get(key) or [], "clip" if key == "cut" else "sound"
    where = f"the {key} in {p.rel(doc.path)}"
    if not isinstance(rows, list):
        raise OlfError(f"{where} is no list of {what}s. Repair it first")
    for n, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise OlfError(f"row {n} of {where} is no {what}: {str(row)[:60]!r}. Repair it first")
    return [dict(row) for row in rows]


def clean_cut(p: Project, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The rows of a cut as the file has them: checked, and with no default values.

    Raises:
        OlfError: A take is missing, or a field or value is not allowed.
    """
    clean: list[dict[str, Any]] = []
    for row in rows:
        if unknown := sorted(set(row) - set(CUT_FIELDS)):
            raise OlfError(f"a cut clip has no field {unknown[0]!r}")
        take = str(row.get("take") or "")
        if p.kind(take) != "take" or take not in p.docs:
            raise OlfError(f"cut: take {take or '(none)'} is missing")
        if row.get("transition", "cut") not in ("cut", "fade"):
            raise OlfError(f"transition must be cut or fade, not {row['transition']!r}")
        if row.get("audio", "own") not in ("own", "separate"):
            raise OlfError(f"audio must be own or separate, not {row['audio']!r}")
        clip: dict[str, Any] = {}
        for key in CUT_FIELDS:
            value = row.get(key)
            if value in (None, "") or CUT_DEFAULTS.get(key) == value:
                continue
            if key == "grade":
                if grade := clean_grade(value):
                    clip[key] = grade
                continue
            clip[key] = _time(key, value) if key in ("in", "out") else str(value)
        clean.append(clip)
    return clean


def set_cut(p: Project, episode_id: str, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Write an episode's ``cut`` list, one clip per line in the spec's style.

    For example ``- { take: e02/s03/sh014/v2, in: 0.2s, out: 3.8s }``. Only the ``cut:`` block
    changes; the rest of ``episode.yaml`` stays byte for byte. Default values (``transition:
    cut``, ``audio: own``, a grade of 0) are left out. An empty list removes the block. Only the
    lines of the changed clips change, and a comment goes with its clip (``_list_lines``).

    Raises:
        OlfError: The episode or a take is missing, or a field or value is not allowed.
    """
    old = cut_rows(p, episode_id)
    doc = p.docs[episode_id]
    clean = clean_cut(p, rows)
    lines = doc.path.read_text(encoding="utf-8").splitlines(keepends=True)
    want = [
        old[n] if n < len(old) and old[n] == dict(rows[n]) else clip for n, clip in enumerate(clean)
    ]
    if kept := _list_lines(lines, "cut", old, want):
        lines = kept
    else:
        want = clean
        _put(lines, 0, len(lines), "", "cut", [f"  - {_flow(clip)}\n" for clip in clean] or None)
    _save(doc.path, lines, lambda data: [dict(r) for r in data.get("cut") or []] == want)
    log.info("episode %s: cut of %d clips", episode_id, len(clean))
    doc.data = read(doc.path)
    return clean


def set_lists(
    p: Project, episode_id: str, lists: dict[str, Any], ok: Callable[[Any], bool]
) -> None:
    """Write the ``cut`` and the ``audio`` list of an episode in one save (COREPRODUC-1023).

    Args:
        p: The show.
        episode_id: The episode.
        lists: The new rows of each list, as the file has them (``clean_cut``). Or a text: the lines
            that the list had in the file before (``list_text``), "" for no list.
        ok: Accepts the new content of the file.

    Raises:
        OlfError: The episode is missing, or the file cannot have these lists. Nothing is written.
    """
    doc = p.docs.get(episode_id)
    if doc is None or p.kind(episode_id) != "episode":
        raise OlfError(f"{episode_id}: no such episode")
    lines = doc.path.read_text(encoding="utf-8").splitlines(keepends=True)
    want = {key: value for key, value in read(doc.path).items() if key not in lists}
    for key, rows in lists.items():
        if isinstance(rows, str):
            text = rows.splitlines(keepends=True)
            want |= {key: YAML(typ="safe", pure=True).load(rows)[key]} if rows else {}
        else:
            old = [dict(row) for row in doc.data.get(key) or []]
            if old == rows:
                want |= {key: doc.data[key]} if key in doc.data else {}
                continue
            want[key] = rows
            if kept := _list_lines(lines, key, old, rows):
                lines = kept
                continue
            text = [f"{key}:\n", *(f"  - {_flow(row)}\n" for row in rows)]
            text = text if rows else [f"{key}: []\n"]
        if block := _block(lines, key):
            lines[block[0] : block[1]] = text
        else:
            _put(lines, 0, len(lines), "", key, "")
            at = _block(lines, key) or (len(lines), len(lines))
            lines[at[0] : at[1]] = text
    _save(doc.path, lines, lambda data: _plain(data) == want and ok(data))
    log.info("episode %s: wrote %s in one save", episode_id, sorted(lists))
    doc.data = read(doc.path)


def list_text(p: Project, episode_id: str, key: str) -> str:
    """The lines of a list of an episode in its file, or "": what ``set_lists`` puts back."""
    lines = p.docs[episode_id].path.read_text(encoding="utf-8").splitlines(keepends=True)
    block = _block(lines, key)
    return "".join(lines[block[0] : block[1]]) if block else ""


def _length_problem(p: Project, row: dict[str, Any], old: str) -> str:
    """Why a cut row plays for another time than it did with the take ``old``, or ``""``.

    It moves each clip after it, and can cut off separate dialogue. The check is the same in both
    directions, so a take that was accepted can always go back. A take that was made for another
    length (``kept``) plays that length: the director asked for it.
    """
    from vinci_olf.cut import dialogue_take

    (start, end, _), (first, last, _) = span(p, row), span(p, row | {"take": old})
    new, now = end - start, last - first
    if abs(new - now) <= 0.05 or _length(p, str(row["take"])) != _length(p, old):
        return ""
    take = str(row["take"])
    why = f"it plays {now:g} s, and {take.rsplit('/', 1)[-1]} would play {new:g} s"
    speech = dialogue_take(p, take.rsplit("/", 1)[0]) if row.get("audio") == "separate" else None
    if speech and new + 0.05 < speech["length"] <= now + 0.05:
        why += f", less than its dialogue ({speech['length']:g} s)"
    return why


def _swapped(text: str, rows: list[dict[str, Any]], index: int, new: str) -> str | None:
    """The episode's text with another take ID in the line of one clip of its cut ``rows``. The rest
    of a hand-written cut (comments, ``1.0s``) stays byte for byte. None: it needs ``set_cut``."""
    old = str(rows[index].get("take"))
    want = [*rows[:index], rows[index] | {"take": new}, *rows[index + 1 :]]
    before = sum(row.get("take") == old for row in rows[:index])  # plays of it above this clip
    ids = list(re.finditer(rf"(?<=take: ){re.escape(old)}(?![\w/-])", text))
    for at in ids[before:]:  # the first can be in a comment: then the parsed cut is not `want`
        found = text[: at.start()] + new + text[at.end() :]
        try:
            data = YAML(typ="safe", pure=True).load(found)
        except Exception:  # noqa: BLE001, S112 - this place is not the clip
            continue
        if [dict(row) for row in data.get("cut") or []] == want:
            return found
    return None


def take_problem(p: Project, row: dict[str, Any], new: str) -> str:
    """Why a cut row cannot play the take ``new`` in place of its own, or ``""``."""
    swapped = row | {"take": new}
    return trim_problem(p, swapped) or _length_problem(p, swapped, str(row.get("take")))


def set_takes(p: Project, episode_id: str, picks: dict[int, str]) -> None:
    """Give clips of an episode's cut (by place, from 0) other takes, in one write. All other
    fields stay, and only the take IDs change in the file. The caller checks ``take_problem``."""
    doc, rows = p.docs[episode_id], cut_rows(p, episode_id)
    text: str | None = doc.path.read_text(encoding="utf-8")
    for index, new in picks.items():
        text = _swapped(text, rows, index, new) if text is not None else None
        rows[index]["take"] = new
    if text is None:  # a cut in another style than one clip on each line
        set_cut(p, episode_id, rows)
    else:
        _save(doc.path, text.splitlines(keepends=True), lambda _: True)
        doc.data = read(doc.path)
    log.info("episode %s: other takes in one write: %s", episode_id, picks)


def set_clip(p: Project, episode_id: str, index: int, **fields: Any) -> list[dict[str, Any]]:
    """Change one clip of the cut: ``in``, ``out``, ``transition``, ``audio``, ``grade`` (the whole
    grade) or ``take`` (another take of the same shot; the clip keeps its other fields).

    ``None`` removes a field (so the default applies). A change of ``take`` alone changes only that
    ID in the file, so the change back gives the same file (COREPRODUC-910).

    Raises:
        OlfError: The episode, the clip or a field is missing, the take is of another shot or has
            no picture, the clip's trim does not fit the new take, or the clip would play for
            another time with it (send ``in`` or ``out`` too, to say what it must play).
    """
    rows = cut_rows(p, episode_id)
    if not 0 <= index < len(rows):
        raise OlfError(f"{episode_id}: the cut has no clip {index + 1}")
    for key, value in fields.items():
        if key not in CUT_FIELDS:
            raise OlfError(f"a cut clip has no field {key!r} to change")
        if value is None:
            rows[index].pop(key, None)
        else:
            rows[index][key] = value
    if "take" in fields:
        old, new = str(cut_rows(p, episode_id)[index].get("take")), str(fields["take"])
        shot = old.rsplit("/", 1)[0]
        if new.rsplit("/", 1)[0] != shot:
            raise OlfError(f"this clip plays {shot}: pick another take of that shot, not {new}")
        if new not in p.docs or p.docs[new].data.get("kind") not in ("video", "keyframe"):
            raise OlfError(f"{new}: no such video or keyframe take")
        if why := trim_problem(p, rows[index]):
            raise OlfError(f"clip {index + 1} keeps {old}: {why}. Change the trim (in, out) too")
        if not {"in", "out"} & set(fields) and (why := _length_problem(p, rows[index], old)):
            raise OlfError(f"clip {index + 1} keeps {old}: {why}. Change the trim (in, out) too")
        if set(fields) == {"take"}:
            set_takes(p, episode_id, {index: new})
            return rows
        log.info("episode %s: clip %d plays %s in place of %s", episode_id, index, new, old)
    return set_cut(p, episode_id, rows)

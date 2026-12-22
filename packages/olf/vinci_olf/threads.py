"""Review threads of a show: the director's notes and the agents' replies (COREPRODUC-888, 889).

A thread is one file, ``threads/<id>.yaml`` in the show folder, so it moves with the folder and goes
into a ``.volf``. ``load`` never reads the folder, so a thread never changes a hash, a stale flag, a
take, an approval or the cut. A message cites frames of takes: each citation has a number in its
thread (``[1]`` in the text) and at most one mark (a box, an arrow or a point) on its picture. A
citation keeps the take's asset ID, so it never moves to another picture.

The daemon routes and the MCP tools run in one process, so one lock covers every writer. A file that
is hand-edited into a wrong shape is skipped with a warning: it never stops the list.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import uuid
from collections.abc import Collection
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

from ruamel.yaml.error import YAMLError

from vinci_olf.marks import _mark, _seconds, _words
from vinci_olf.project import EXTS, OlfError, Project, read, seconds, write

log = logging.getLogger(__name__)
THREAD, MESSAGE = re.compile(r"th-[0-9a-f]{12}"), re.compile(r"m-[0-9a-f]{12}")
ROLES = ("director", "agent")
MAX_THREADS, MAX_MESSAGES, MAX_CITES, MAX_PARTS = 500, 200, 20, 100  # per show, thread, message
MAX_TEXT, MAX_TITLE, MAX_NAME, MAX_ID = 4000, 60, 40, 200  # characters
MAX_BYTES = 2_000_000  # a larger thread file is not written, and not read
_LOCK = threading.Lock()


def folder(root: Path | str) -> Path:
    """The ``threads`` folder of a show. It can be missing.

    Raises:
        OlfError: ``root`` is not a show folder, or ``threads`` is a link (it could lead out of it).
    """
    try:
        top = Path(root).expanduser().resolve()
    except (OSError, RuntimeError, ValueError) as exc:  # an unknown ~user, a NUL character
        raise OlfError("not a folder: check path") from exc
    if not any((top / f"project{ext}").is_file() for ext in EXTS):
        raise OlfError(f"{top} is not a show folder: it has no project.yaml")
    here = top / "threads"
    if here.is_symlink():
        raise OlfError("threads/ in this show is a link: make it a plain folder")
    return here


def threads(
    root: Path | str, *, open_only: bool = False, p: Project | None = None
) -> list[dict[str, Any]]:
    """The threads of a show, the last one with a new message first. Reads only ``threads/``.

    Args:
        root: The show folder.
        open_only: Leave out the settled threads.
        p: The loaded show: each citation then says ``gone`` (no such take now) or ``changed``
            (the take has another file than the one cited).

    Returns:
        Each thread with ``waiting`` (its last message is the director's), and each message with
        ``text`` (its parts, with ``[n]`` for a citation).
    """
    here = folder(root)
    files = sorted(here.glob("th-*.yaml")) if here.is_dir() else []
    if len(files) > MAX_THREADS:
        log.warning("%s: %d thread files, reading the newest %d", here, len(files), MAX_THREADS)
        files = sorted(files, key=lambda f: f.stat().st_mtime)[-MAX_THREADS:]
    rows = [row for row in map(_read, files) if row and not (open_only and row["settled_at"])]
    rows.sort(key=lambda row: row["messages"][-1]["created"], reverse=True)
    takes = p.of_kind("take") if p else None
    for row in rows:
        row["waiting"] = row["messages"][-1]["by"]["role"] == "director"
        for message in row["messages"]:
            message["text"] = _text(message["parts"])
            for cite in message["cites"] if takes is not None else ():
                doc = takes.get(cite["take"])  # type: ignore[union-attr]
                cite["gone"] = doc is None
                cite["changed"] = doc is not None and doc.data.get("output") != cite["output"]
    return rows


def post(
    p: Project,
    *,
    by: dict[str, str],
    thread: str = "",
    text: Any = "",
    parts: Any = None,
    cites: list[dict[str, Any]] | tuple[()] = (),
    episode: Any = "",
    replaces: Any = "",
    key: str = "",
) -> dict[str, Any]:
    """Add a message: to ``thread``, else in a new thread. A settled thread opens again.

    Args:
        p: The show.
        by: ``{"role": "director" | "agent", "name": ...}``.
        thread: A thread ID; empty starts a new thread.
        text: The words, when ``parts`` is not given.
        parts: Text and ``{"cite": k}`` (the k-th of ``cites``), in order.
        cites: Checked citations (``check_cite``, or an agent's frame); they get the thread's
            next numbers.
        episode: Where a new thread starts (for the Studio's lists; not a tie).
        replaces: An agent message of this thread that this one corrects: it stays in the file
            with ``replaced_by`` and its numbers (a number is never used again).
        key: The new message's ID, made by the sender. When the show already has it, nothing is
            written and the answer is that message: a send whose answer was lost can come again.

    Returns:
        ``{"thread": ..., "message": ...}``; the message has its numbered citations.

    Raises:
        OlfError: A wrong ID or field, a limit, or a thread file that does not open.
    """
    role, name = by.get("role"), _words(by.get("name"), MAX_NAME, "agent")
    if role not in ROLES:
        raise OlfError("by.role must be director or agent")
    if len(cites) > MAX_CITES:
        raise OlfError(f"{len(cites)} citations on one message: at most {MAX_CITES}")
    if role == "agent" and name.casefold() == "director":
        raise OlfError("agent is your own name, for example Claude: the director is the person")
    clean = _parts(parts if parts is not None else [text or ""], range(1, len(cites) + 1))
    if not _text(clean).strip():
        clean = []
        if not cites:
            raise OlfError("a message needs text or a citation")
    episode = _words(episode, MAX_ID, "episode")
    replaces = _words(replaces, MAX_ID, "replaces")
    if key and not MESSAGE.fullmatch(key):
        raise OlfError("id must be m- and 12 hex characters")
    with _LOCK:
        for row in threads(p.root) if key else ():
            if sent := _find(row, key):
                log.info("thread %s: message %s is here already", row["id"], key)
                return {"thread": row["id"], "message": sent}
        if replaces and not thread:
            thread = next((t["id"] for t in threads(p.root) if _find(t, replaces)), "")
            if not thread:
                raise OlfError(f"no message {replaces} in this show: leave out replaces")
        if thread:
            path = _path(p.root, thread)
            data = _read(path)
            if data is None:
                raise OlfError(
                    f"no thread {thread} in this show (or threads/{thread}.yaml is damaged)"
                )
        else:
            here = folder(p.root)
            if here.is_dir() and len(list(here.glob("th-*.yaml"))) >= MAX_THREADS:
                raise OlfError(f"this show has {MAX_THREADS} threads: answer in one of them")
            thread = _new("th-", lambda key: (here / f"{key}.yaml").exists())
            path, data = here / f"{thread}.yaml", {"id": thread, "title": "", "created": _now()}
            data |= {"settled_at": None, "episode": episode, "messages": []}
        old = _find(data, replaces) if replaces else None
        if replaces and (old is None or old["by"]["role"] != "agent" or old.get("replaced_by")):
            raise OlfError(
                f"no agent message {replaces} in {thread} to correct: leave out replaces"
            )
        if len(data["messages"]) >= MAX_MESSAGES:
            raise OlfError(f"{thread} has {MAX_MESSAGES} messages: start a new thread")
        first = max((c["n"] for m in data["messages"] for c in m["cites"]), default=0) + 1
        numbered = [{"n": n} | cite for n, cite in enumerate(cites, first)]
        key = key or _new("m-", lambda new: _find(data, new) is not None)
        message: dict[str, Any] = {"id": key}
        message |= {"by": {"role": role, "name": name}, "created": _now(), "hidden": False}
        message |= {"parts": [_renumber(part, first) for part in clean], "cites": numbered}
        if old is not None:
            old["replaced_by"] = message["id"]
        data["messages"].append(message)
        data["settled_at"] = None  # a new message opens a settled thread again
        data["title"] = data["title"] or _title(message)
        _save(path, data)
    log.info(
        "thread %s: message %s by %s %s, %d citations%s",
        thread,
        message["id"],
        role,
        name or "-",
        len(numbered),
        f", replaces {replaces}" if replaces else "",
    )
    return {"thread": thread, "message": message | {"text": _text(message["parts"])}}


def settle(root: Path | str, thread: str, settled: bool) -> dict[str, Any]:
    """Settle a thread (the director is done with it), or open it again. Changes no take.

    Raises:
        OlfError: No such thread.
    """
    return _change(root, thread, lambda data: data.update(settled_at=_now() if settled else None))


def hide(root: Path | str, thread: str, message: str, hidden: bool) -> dict[str, Any]:
    """Hide or show the marks of one message. The words stay.

    Raises:
        OlfError: No such thread or message.
    """

    def apply(data: dict[str, Any]) -> None:
        row = _find(data, message) if isinstance(message, str) else None
        if row is None:
            raise OlfError(f"no message {_words(message, MAX_ID, 'message')} in {thread}")
        row["hidden"] = bool(hidden)

    return _change(root, thread, apply)


def check_cite(p: Project, cite: Any, n: int) -> dict[str, Any]:
    """Check a citation that the Studio sends, without opening the media.

    A hosted show holds empty files in place of its media, so only the take file counts: the take
    has a picture, the cited file is still its file, and the time is inside its length.

    Args:
        p: The show.
        cite: ``take`` (an ID), ``time`` and ``until`` (seconds in the take's file: the frame on
            screen and the start of the next one), and optional ``output``, ``end``, ``size``
            (the picture's pixels), ``cut`` (``episode``, ``clip``, ``time``) and ``mark``.
        n: The citation's place in its message, for the error text.

    Returns:
        The citation as the thread file keeps it (without its number).

    Raises:
        OlfError: What is wrong, with what to change.
    """
    if not isinstance(cite, dict):
        raise OlfError(f"citation {n}: give take and time")
    take = _words(cite.get("take"), MAX_ID, "take")
    doc = p.of_kind("take").get(take)
    if doc is None:
        raise OlfError(f"citation {n}: no such take: {take or '(empty)'} (give e01/s01/sh010/v2)")
    kind, output = doc.data.get("kind"), str(doc.data.get("output") or "")
    if kind not in ("keyframe", "video") or not output:
        raise OlfError(f"citation {n}: {take} has no picture to cite")
    if cite.get("output") not in (None, "", output):
        raise OlfError(f"citation {n}: {take} has another file now: load the show again")
    out: dict[str, Any] = {"shot": take.rsplit("/", 1)[0], "take": take, "output": output}
    if kind == "keyframe":  # one picture for the whole clip
        out |= {"kind": kind, "time": 0.0, "end": None, "until": 0.001, "duration": None}
    else:
        length = seconds(doc.data.get("duration")) or None
        top = (length or float("inf")) + 0.05
        time = _seconds(cite.get("time", 0), "time")
        end = None if cite.get("end") is None else _seconds(cite["end"], "end")
        until = _seconds(cite.get("until", time + 1 / 24), "until")
        if time > top or (end is not None and not time < end <= top):
            raise OlfError(f"citation {n}: the time is not inside {take} ({length or 0:.2f} s)")
        if not time < until <= top + 1:
            raise OlfError(f"citation {n}: until must be after time (the start of the next frame)")
        out |= {"kind": kind, "time": time, "end": end, "until": until, "duration": length}
    size = cite.get("size")
    if size is not None:
        pixels = [round(_seconds(v, "size")) for v in size] if isinstance(size, list) else []
        if len(pixels) != 2 or min(pixels) < 1:
            raise OlfError(f"citation {n}: size is the picture's [width, height] in pixels")
        out["size"] = pixels
    if cite.get("cut") is not None:
        out["cut"] = _cut(cite["cut"], n)
    if cite.get("mark") is not None:
        out["mark"] = _mark(cite["mark"], n, label=False)
    return out


def _cut(value: Any, n: int) -> dict[str, Any]:
    """Where in a cut the director saw the frame: for display only, the anchor is the take."""
    clip = value.get("clip") if isinstance(value, dict) else None
    if not isinstance(clip, int) or isinstance(clip, bool) or clip < 0:
        raise OlfError(f"citation {n}: cut needs episode, clip (its index from 0) and time")
    episode = _words(value.get("episode"), MAX_ID, "cut.episode")
    return {"episode": episode, "clip": clip, "time": _seconds(value.get("time"), "cut.time")}


def _change(root: Path | str, thread: str, apply: Any) -> dict[str, Any]:
    """Read one thread, change it with ``apply`` and write it, under the lock."""
    with _LOCK:
        path = _path(root, thread)
        data = _read(path)
        if data is None:
            raise OlfError(f"no thread {thread} in this show (or threads/{thread}.yaml is damaged)")
        apply(data)
        _save(path, data)
    log.info("thread %s: settled_at=%s", thread, data["settled_at"])
    return data


def _path(root: Path | str, thread: Any) -> Path:
    """The file of a thread. The ID is checked before it is part of a path (no ``..``)."""
    if not isinstance(thread, str) or not THREAD.fullmatch(thread):
        raise OlfError(
            "not a thread ID: IDs look like th-3f9a1c2b7d10 (vinci.olf_threads lists them)"
        )
    return folder(root) / f"{thread}.yaml"


def _read(path: Path) -> dict[str, Any] | None:
    """One thread file, or None (with a warning) when it is missing, a link, too big or damaged."""
    try:
        if path.is_symlink():
            log.warning("skipped %s: a link (it could lead out of the show)", path)
            return None
        if not path.is_file():
            return None
        at = path.stat()
        if at.st_size > MAX_BYTES:
            log.warning("skipped %s: larger than %d bytes", path, MAX_BYTES)
            return None
        data = json.loads(_parsed(path, at.st_mtime_ns, at.st_size, at.st_ino))
    except Exception as exc:  # noqa: BLE001 - a hand-edited file must not stop the list
        log.warning("skipped %s: it does not read (%s)", path, type(exc).__name__)
        return None
    if not _whole(data, path.stem):
        log.warning("skipped %s: a field is missing or of the wrong type", path)
        return None
    return data  # type: ignore[no-any-return]


@lru_cache(maxsize=2 * MAX_THREADS)
def _parsed(path: Path, *_stamp: int) -> str:
    """A thread file as JSON, parsed again only when it changed.

    The Studio asks every 3 seconds, and 51 threads took 2 seconds to parse as YAML. A text, so
    each reader gets its own copy.
    """
    return json.dumps(read(path))


def _whole(data: Any, stem: str) -> bool:
    """True when a thread has every field that the tools and the Studio read, in its type."""
    try:
        json.dumps(data, ensure_ascii=False, allow_nan=False).encode()  # no NaN, no half an emoji
        messages = data["messages"]
        return bool(
            data["id"] == stem
            and THREAD.fullmatch(stem)
            and all(isinstance(data[key], str) for key in ("title", "created"))
            and isinstance(data["settled_at"], str | None)
            and isinstance(data.get("episode", ""), str)
            and isinstance(messages, list)
            and 0 < len(messages) <= MAX_MESSAGES
            and all(_whole_message(row) for row in messages)
        )
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError, OlfError):
        return False


def _whole_message(row: dict[str, Any]) -> bool:
    cites = row["cites"]
    return bool(
        MESSAGE.fullmatch(row["id"])
        and row["by"]["role"] in ROLES
        and isinstance(row["by"]["name"], str)
        and isinstance(row["created"], str)
        and isinstance(row["hidden"], bool)
        and isinstance(row.get("replaced_by", ""), str)
        and _parts(row["parts"], [cite["n"] for cite in cites]) == row["parts"]
        and isinstance(cites, list)
        and len(cites) <= MAX_CITES
        and all(_whole_cite(cite) for cite in cites)
    )


def _whole_cite(cite: dict[str, Any]) -> bool:
    n, size = cite["n"], cite.get("size", [1, 1])
    return bool(
        isinstance(n, int)
        and n > 0
        and all(isinstance(cite[key], str) for key in ("shot", "take", "output"))
        and cite["kind"] in ("keyframe", "video")
        and _seconds(cite["time"], "time") < _seconds(cite["until"], "until")
        and (cite["end"] is None or _seconds(cite["end"], "end") >= 0)
        and (cite["duration"] is None or _seconds(cite["duration"], "duration") > 0)
        and len(size) == 2
        and min(size) + 0.0 > 0
        and (cite.get("mark") is None or _mark(cite["mark"], n, label=False))
    )


def _parts(parts: Any, places: Collection[int]) -> list[Any]:
    """Check a message's parts: text, and ``{"cite": k}`` with k one of ``places``."""
    if not isinstance(parts, list) or len(parts) > MAX_PARTS:
        raise OlfError(f"parts must be a list of at most {MAX_PARTS} items")
    out: list[Any] = []
    for part in parts:
        if isinstance(part, str):
            # Line breaks stay; other control characters and half an emoji do not.
            words = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", part.replace("\r\n", "\n"))
            words = words.encode("utf-8", "replace").decode()
            if words:  # a space between two citations stays
                out.append(words)
        elif (
            isinstance(part, dict)
            and list(part) == ["cite"]
            and type(part["cite"]) is int  # not True, which Python counts as 1
            and part["cite"] in places
        ):
            out.append({"cite": part["cite"]})
        else:
            raise OlfError(
                "each part is text or {cite: k}, k the place of a citation of this message"
            )
    if len(_text(out)) > MAX_TEXT:
        raise OlfError(f"the message is {len(_text(out))} characters long: at most {MAX_TEXT}")
    return out


def _renumber(part: Any, first: int) -> Any:
    """A part with the thread's number in place of the citation's place in its message."""
    return part if isinstance(part, str) else {"cite": part["cite"] + first - 1}


def _text(parts: list[Any]) -> str:
    return "".join(part if isinstance(part, str) else f"[{part['cite']}]" for part in parts)


def _title(message: dict[str, Any]) -> str:
    """A thread's title: its first words, else the first mark's label, else its shot."""
    words = " ".join(_text(message["parts"]).split())
    label = next((c["mark"]["label"] for c in message["cites"] if c.get("mark")), "")
    shot = message["cites"][0]["shot"] if message["cites"] else ""
    title = words or label or (f"Note on {shot}" if shot else "Note")
    return title if len(title) <= MAX_TITLE else title[: MAX_TITLE - 1].rstrip() + "…"


def _find(data: dict[str, Any], message: str) -> dict[str, Any] | None:
    return next((row for row in data["messages"] if row["id"] == message), None)


def _new(prefix: str, used: Any) -> str:
    """A new ID that ``used`` does not know (12 hex characters)."""
    while used(key := prefix + uuid.uuid4().hex[:12]):
        pass
    return key


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _save(path: Path, data: dict[str, Any]) -> None:
    """Write a thread beside its file, read it back, and only then swap it in.

    A file that ``_read`` would skip takes the whole thread out of the list, so it never gets here.

    Raises:
        OlfError: The file is a link, too large, not writable, or does not read back the same.
    """
    if path.is_symlink():
        raise OlfError(f"threads/{path.name} is a link: make it a plain file")
    draft = path.with_name(f".{path.name}.draft")
    try:
        write(data, draft, compact=True)
        if draft.stat().st_size > MAX_BYTES:
            raise OlfError(f"{path.stem} is full ({MAX_BYTES // 1_000_000} MB): start a new thread")
        if not _whole(data, path.stem) or read(draft) != data:
            raise ValueError("it does not read back the same")
        draft.replace(path)
    except OlfError:
        raise
    except (OSError, ValueError, YAMLError) as exc:  # the log has no words of a message
        log.warning("cannot write %s: %s", path, type(exc).__name__)
        raise OlfError("cannot save the thread: check the show folder") from exc
    finally:
        draft.unlink(missing_ok=True)

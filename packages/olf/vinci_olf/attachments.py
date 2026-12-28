"""Files that the director attaches to a note in a review thread (COREPRODUC-865).

A message keeps an ID, a name, a type and a size for each file. The bytes are in
``threads/files/<sha256>.<ext>`` of the show, so they move with the show and go into a ``.volf``, as
its takes do. ``load`` and the lock file do not know them: a file never changes a take, a hash or a
price. The type comes from the first bytes, never from the name, so HTML and SVG cannot get in.

A text file (a script, COREPRODUC-1013) has no first bytes that tell it. It has one of the endings
in ``ENDINGS`` and holds plain text (``words``), and it is served as ``text/plain``. An app older
than it skips a whole thread for a type that it does not know, so the thread file has the text files
of a message in a field of their own (``threads._stored``).
"""

from __future__ import annotations

import logging
import re
import shutil
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any, BinaryIO

from vinci_olf.project import OlfError

log = logging.getLogger(__name__)
TYPES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "audio/mpeg": ".mp3",
    "audio/wav": ".wav",
    "audio/mp4": ".m4a",
    "text/plain": ".txt",
}
TEXT = "text/plain"
ENDINGS = (".txt", ".md", ".fountain")  # of a text file's name
MAX_WORDS = 200_000  # characters of a text file: as long as a script can be (``script.MAX_SCRIPT``)
TAKES = "use PNG, JPEG, WebP, GIF, MP4, MOV, WebM, MP3, WAV, M4A, TXT, MD or Fountain"
MAX_FILES, MAX_NAME = 6, 200  # per message, characters
HEAD = 4096  # bytes that tell the type
ID = re.compile(r"asset/[0-9a-f]{64}")
Find = Callable[[str], BinaryIO | None]  # a digest -> the uploaded bytes
Checked = tuple[dict[str, Any], Find | None]  # a message's row, and where its bytes come from


def sniff(head: bytes) -> str:
    """The type of a file from its first bytes, or "" for one that a note does not take."""
    for start, kind in (
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"ID3", "audio/mpeg"),
    ):
        if head.startswith(start):
            return kind
    if head.startswith(b"RIFF"):
        return {b"WEBP": "image/webp", b"WAVE": "audio/wav"}.get(head[8:12], "")
    if head.startswith(b"\x1a\x45\xdf\xa3"):  # Matroska; only WebM plays in a browser
        return "video/webm" if b"webm" in head[:64] else ""
    if len(head) > 1 and head[0] == 0xFF and head[1] & 0xE6 == 0xE2:  # a frame of MPEG layer 3
        return "audio/mpeg"
    if head[4:8] in (b"moov", b"mdat", b"wide"):  # an old QuickTime file with no ftyp
        return "video/quicktime"
    if head[4:8] != b"ftyp":
        return ""
    brand = head[8:12]
    if brand in (b"M4A ", b"M4B "):
        return "audio/mp4"
    if brand[:3] in (b"hei", b"hev", b"mif", b"msf", b"avi"):  # HEIC and AVIF pictures
        return ""
    return "video/quicktime" if brand == b"qt  " else "video/mp4"


def words(blob: bytes) -> str:
    """The text of a text file: UTF-8, with no control characters but tabs and line breaks.

    Raises:
        OlfError: It is no plain text, it is empty, or it is too long.
    """
    try:
        text = blob.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise OlfError("it is not plain text in UTF-8") from exc
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
        raise OlfError("it is not plain text")
    if not text.strip():
        raise OlfError("it is empty")
    if len(text) > MAX_WORDS:
        raise OlfError(f"it has {len(text):,} characters: at most {MAX_WORDS:,}")
    return text


def check(given: list[Any], kept: dict[str, dict[str, Any]], find: Find) -> list[Checked]:
    """Check the files that the Studio sends with a note. Writes nothing.

    Args:
        given: ``{"id", "name"}`` for each file: the ID of an uploaded asset.
        kept: The files of the message that this one corrects, by ID: they stay as they are.
        find: Opens the uploaded bytes of a digest, or None when they are not there.

    Raises:
        OlfError: Too many files, a wrong ID, no such upload, or a type that a note does not take.
    """
    if len(given) > MAX_FILES:
        raise OlfError(f"{len(given)} files on one note: at most {MAX_FILES}")
    done: dict[str, Checked] = {}
    for n, row in enumerate(given, 1):
        value = str(row.get("id") or "") if isinstance(row, dict) else ""
        key = f"asset/{value.removeprefix('asset/')}"
        if not ID.fullmatch(key):
            raise OlfError(f"file {n}: give the id of an uploaded asset")
        if key in done or key in kept:
            done.setdefault(key, (kept.get(key, {}), None))
            continue
        name = _name(row.get("name")) or "file"
        source = find(key.removeprefix("asset/"))
        if source is None:
            raise OlfError(f"{name} is not on this computer any more: remove it, then add it again")
        with source:
            kind, size = sniff(source.read(HEAD)), source.seek(0, 2)
            if not kind and name.lower().endswith(ENDINGS):
                source.seek(0)
                try:
                    words(source.read(4 * MAX_WORDS + 4))  # at most 4 bytes for a character
                except OlfError as exc:
                    raise OlfError(f"cannot read {name}: {exc}") from exc
                kind = TEXT
        if not kind and name.lower().endswith((*TYPES.values(), ".jpeg")):
            raise OlfError(f"cannot read {name}: what is in it does not fit its name")
        if not kind:
            raise OlfError(f"{name} is not a file that a note takes: {TAKES}")
        done[key] = ({"id": key, "name": name, "type": kind, "size": size}, find)
    return list(done.values())


def whole(row: dict[str, Any]) -> bool:
    """True when a file of a message has every field in its type (the ID becomes a path).

    Raises:
        KeyError, TypeError: It does not (``threads._whole`` catches them).
    """
    return bool(
        ID.fullmatch(row["id"])
        and row["name"]
        and _name(row["name"]) == row["name"]
        and row["type"] in TYPES
        and type(row["size"]) is int
        and row["size"] > 0
    )


def save(threads: Path, files: list[Checked]) -> None:
    """Copy new files into the show, each written beside its place and then swapped in.

    Raises:
        OlfError: The show folder does not take them.
    """
    for row, find in files:
        path = threads / "files" / _file(row)
        if find is None or path.is_file():
            continue
        draft = path.with_name(f".{path.name}.draft")
        try:
            if path.parent.is_symlink():  # it could lead out of the show
                raise OSError("threads/files is a link")
            path.parent.mkdir(parents=True, exist_ok=True)
            source = find(row["id"].removeprefix("asset/"))
            if source is None:
                raise OSError("the upload is gone")
            with source, draft.open("wb") as out:
                shutil.copyfileobj(source, out, 1 << 20)
            draft.replace(path)
        except OSError as exc:
            log.warning("cannot save a file of a note (%s): %s", path.name, exc)
            raise OlfError(
                "cannot save the file in the show: check the show folder and its disk"
            ) from exc
        finally:
            draft.unlink(missing_ok=True)
        log.info("file of a note: %s, %s, %d bytes", path.name, row["type"], row["size"])


def sweep(threads: Path, rows: Iterable[dict[str, Any]]) -> None:
    """Delete the files in ``rows`` that no thread file names any more (also not a damaged one)."""
    paths = [path for row in rows if (path := place(threads, row))]
    if not paths:
        return
    left = b"".join(file.read_bytes() for file in threads.glob("th-*.yaml") if file.is_file())
    for path in paths:
        if path.stem.encode() not in left:
            path.unlink(missing_ok=True)
            log.info("file of a note: %s deleted", path.name)


def place(threads: Path, row: dict[str, Any]) -> Path | None:
    """Where a message's file is, or None when the show does not have it (or has a link there)."""
    path = threads / "files" / _file(row)
    linked = path.is_symlink() or path.parent.is_symlink()
    return path if path.is_file() and not linked else None


def _file(row: dict[str, Any]) -> str:
    return f"{row['id'].removeprefix('asset/')}{TYPES[row['type']]}"


def _name(value: Any) -> str:
    """A file name for people: one line, no folders, at most ``MAX_NAME`` characters."""
    text = re.split(r"[/\\]", str(value or "").encode("utf-8", "replace").decode())[-1]
    text = re.sub(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]", " ", text)
    return " ".join(text.split())[:MAX_NAME].strip()

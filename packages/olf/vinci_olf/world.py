"""The world of a show: its characters, places, things and look, as the Studio's page **World** has
them (COREPRODUC-1024).

``api.summary`` gives each entry of the bible. This module adds what the page needs beside it: the
shots that name an entry, also when its picture is lost, and whether a picture shows four views.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any

from vinci_olf.names import id_words
from vinci_olf.project import OlfError, Project, find, pictures_of
from vinci_olf.proposal import FOLDERS, _file, entry_file
from vinci_olf.recast import _pictures
from vinci_olf.resolve import merge
from vinci_olf.validate import NO_PICTURE, Issue

log = logging.getLogger(__name__)
KINDS = ("character", "location", "prop")  # and the look, whose ID is ``style``


def uses(p: Project, shot_id: str) -> set[str]:
    """The characters, places and things that a shot names, as its files say it.

    ``resolve`` knows it too, but only when each file is there: a shot whose character lost its
    picture, or whose file does not read, must still say who is in it.
    """
    found: set[str] = set()
    for key in ("characters", "location", "props"):
        found |= {name for name in _stated(p, shot_id, key) if isinstance(name, str)}
    return {one for one in found if one.rpartition(":")[2].partition("/")[0] in FOLDERS}


def _stated(p: Project, shot_id: str, key: str) -> list[Any]:
    """A field of a shot as its files say it, on the shot or on its scene."""
    scene = p.docs.get(shot_id.rsplit("/", 1)[0])
    value: Any = None
    for level in (scene.data if scene else {}, p.docs[shot_id].data):
        if isinstance(level, dict) and key in level:
            value = merge(value, level[key])
    return value if isinstance(value, list) else [value]


def cast_of(p: Project, shot_id: str) -> list[str]:
    """Who is in the picture of a shot, in its order."""
    return [one for one in _stated(p, shot_id, "characters") if isinstance(one, str)]


def heard(p: Project, shot_id: str) -> set[str]:
    """Who speaks in a shot from outside its picture: a speaker who is not in its ``characters``
    (SPEC.md, Dialogue; COREPRODUC-1047)."""
    lines = [line for line in _stated(p, shot_id, "dialogue") if isinstance(line, dict)]
    return {str(line.get("speaker")) for line in lines}.difference(cast_of(p, shot_id))


def only_heard(p: Project) -> set[str]:
    """The characters that the show only hears: they speak, and no picture shows them. They need no
    picture of their own."""
    shots = list(p.of_kind("shot"))
    voices = {one for shot in shots for one in heard(p, shot)}
    return voices - {one for shot in shots for one in cast_of(p, shot)} if voices else voices


def four_views(p: Project, char_id: str) -> bool:
    """True when the sheet of a character is a drawn model sheet: the front, three quarters, the
    side and the back, side by side (``cast.sheet_prompt``). A person's own picture is not."""
    doc = p.docs[char_id]
    try:
        asset = p.asset_id(str(doc.data.get("sheet") or ""), doc.path.parent)
    except OlfError:
        return False
    entry = p.lock.get(str(asset).partition("#")[0])
    return isinstance(entry, dict) and entry.get("source") == "generated"


def face(root: Path, entry: str) -> dict[str, Any]:
    """The name and the picture of one entry, for a row of the Activity panel. It reads the file of
    the entry only, so a list of many shows stays quick.

    Returns:
        ``name``, ``picture`` (a path in the show, or "") and ``views`` (it shows four views);
        {} when the show does not have the entry.
    """
    home, data = entry_file(root, entry)
    if not data:
        return {}
    if entry == "style":
        look = data.get("look")
        medium = look.get("medium") if isinstance(look, dict) else None
        return {"name": str(medium or "The look"), "picture": "", "views": False}
    out = {"name": _name(data, entry), "picture": "", "views": False}
    if refs := pictures_of(data):
        ref, lock = refs[0].partition("#")[0], _file(root / "assets" / "lock")
        path = f"{home.relative_to(root).as_posix()}/{ref.removeprefix('./')}"
        rows = [row for row in lock.values() if isinstance(row, dict)]
        row = lock.get(ref) or next((row for row in rows if row.get("uri") == path), {})
        path = str(row.get("uri") or "") if ref.startswith("asset/") else path
        out["picture"] = "" if "://" in path or ".." in path.split("/") else path
        out["views"] = entry.startswith("char/") and row.get("source") == "generated"
    return out


def media_of(p: Project, entry: str) -> list[dict[str, Any]]:
    """The media files that an entry names, its first picture first: ``ref`` (as the file has it),
    ``file`` (its path in the show) and ``lost``: the show does not have that file."""
    doc = p.docs[entry]
    rows = []
    for path in _pictures(doc.data):
        ref: Any = doc.data
        for step in path.split("."):
            ref = ref[int(step)] if isinstance(ref, list) else ref[step]
        if ref.startswith("asset/"):
            lock = p.lock.get(ref)
            uri = str(lock.get("uri") or "") if isinstance(lock, dict) else ""
        else:
            try:
                uri = p.rel(p.inside(doc.path.parent / ref.partition("#")[0]))
            except OlfError:  # out of the show: ``validate`` says it, and the page still opens
                uri = ""
        known = uri in p.known  # a hosted show keeps its files in another place
        lost = bool(uri) and "://" not in uri and not known and not (p.root / uri).is_file()
        rows.append({"ref": ref, "file": uri, "lost": lost})
    return rows


def faults(p: Project, issues: list[Issue]) -> list[dict[str, Any]]:
    """What is wrong with an entry of the world, each with its place (COREPRODUC-1024).

    ``validate`` says a file and a technical sentence. The Studio shows a fault on the card and the
    page of the entry, so it needs the entry, the kind of fault and a name for people.

    Returns:
        For each: ``entry``, ``name``, ``kind`` (``picture``: a picture file is gone; ``file``:
        Vinci cannot read the entry), ``file`` and ``why``, the technical sentence for an agent.
    """
    out = []
    for key in p.docs:
        if p.kind(key) not in (*KINDS, "style"):
            continue
        for row in media_of(p, key):
            if row["lost"]:
                name = entry_name(p, key)
                gone = {"entry": key, "name": name, "kind": "picture", "file": row["file"]}
                out.append(gone | {"why": f"missing file {row['file']}"})
    return out + broken(p, issues)


def broken(p: Project, issues: list[Issue]) -> list[dict[str, Any]]:
    """The entries whose file Vinci cannot read or use, as in ``faults``. The file can be one that
    did not load at all: its name comes from the text of the file then."""
    homes = {f"bible/{folder}": prefix for prefix, folder in FOLDERS.items()}
    files = {}
    for home, prefix in homes.items():
        for one in sorted((p.root / home).glob("*")):
            if one.is_dir() and (path := find(one / one.name)):
                files[p.rel(path)] = f"{prefix}/{one.name}"
    if path := find(p.root / "bible" / "style"):
        files[p.rel(path)] = "style"
    at = {p.rel(doc.path): key for key, doc in p.docs.items() if p.rel(doc.path) in files}
    out: dict[str, dict[str, Any]] = {}
    for issue in issues:
        if issue.level != "error" or issue.message == NO_PICTURE:
            continue
        text = issue.message if issue.where == "project" else issue.where
        file = next((one for one in files if text.startswith((f"{one}:", f"{one} ("))), "")
        if not file or file in out or issue.message.startswith("missing file "):
            continue
        entry = at.get(file, files[file])
        if entry in p.docs:
            name = entry_name(p, entry)
        else:
            text = (p.root / file).read_text(encoding="utf-8", errors="replace")
            said = re.search(r"^name:[ \t]*(.+?)[ \t]*$", text, re.MULTILINE)
            name = said[1].strip("\"'") if said else _name({}, entry)
        row = {"entry": entry, "name": name, "kind": "file", "file": file}
        out[file] = row | {"why": issue.message}
    return list(out.values())


def entry_name(p: Project, entry: str) -> str:
    """The name of an entry of a loaded show, for people."""
    return "The look" if entry == "style" else _name(p.docs[entry].data, entry)


def _name(data: dict[str, Any], entry: str) -> str:
    """The name of an entry; without one, its ID in words, as the Studio writes it."""
    words = id_words(entry)
    return str(data.get("name") or words[:1].upper() + words[1:])

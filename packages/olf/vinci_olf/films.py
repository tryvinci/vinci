"""A film in more than one format or version (COREPRODUC-1060): tall for phones, square for a feed,
another end.

Each one is an episode of its own, with its shots, takes and cut, so every part of Vinci works with
it as with any other one. An episode can say its own ``defaults`` (SPEC.md, Episode overrides): that
is its format. ``bible/show.yaml`` says which ones belong to the same film::

    extensions:
      vinci:
        films: { e04: e01, e05: e01 }

No hash of a take reads that file. An older version of Vinci shows each one as a film.
"""

from __future__ import annotations

import filecmp
import json
import logging
import shutil
from collections.abc import Callable
from typing import Any

from ruamel.yaml.scalarstring import DoubleQuotedScalarString as Quoted

from vinci_olf.api import file_of
from vinci_olf.author import ASPECTS
from vinci_olf.cut import takes
from vinci_olf.explain import inputs_path, save_inputs
from vinci_olf.project import Project, own_fields, read, write
from vinci_olf.resolve import (
    cue_hash,
    cue_view,
    hash_view,
    inputs_hash,
    resolve,
    stale,
    take_frames,
)

log = logging.getLogger(__name__)
NAMES = {"16:9": "Wide", "9:16": "Tall", "1:1": "Square"}  # as people call a format
DRAWN = ("select", "layout")  # what a shot says about the pictures of its own format


def table(p: Project) -> dict[str, str]:
    """The first film of each other format or version: ``{"e04": "e01"}``. A row that names no film
    of the show, or one that is not a first one, is left out."""
    rows, films = _map(_extensions(p).get("vinci")).get("films"), p.of_kind("episode")
    found = {str(k): str(v) for k, v in _map(rows).items() if k in films and str(v) in films}
    return {one: first for one, first in found.items() if first not in found}


def _extensions(p: Project) -> dict[str, Any]:
    """``extensions`` of ``bible/show.yaml``."""
    return _map(p.docs["show"].data.get("extensions")) if "show" in p.docs else {}


def _map(value: Any) -> dict[str, Any]:
    """The value, or {} when an edit by hand left something else there."""
    return value if isinstance(value, dict) else {}


def aspect_of(p: Project, episode: str) -> str:
    """The format of a film: ``9:16``."""
    return str(p.defaults(episode).get("aspect") or "16:9")


def variant(p: Project, episode: str) -> str:
    """What a film is beside the first one of its kind: ``Tall``, ``B``, ``Tall B``, as the Studio
    says it (``formatOf`` in ``lib/shows-films.ts``). "" for the first one."""
    rows = table(p)
    if not (first := rows.get(episode)):
        return ""
    every = [first, *sorted(one for one, root in rows.items() if root == first)]
    aspect = aspect_of(p, episode)
    alike = [one for one in every if aspect_of(p, one) == aspect]
    kind = NAMES.get(aspect, aspect) if len(alike) < len(every) else ""
    return " ".join(filter(None, (kind, _letter(alike.index(episode)) if len(alike) > 1 else "")))


def called(p: Project, episode: str) -> str:
    """The name of a film, with its format or version when it is not the first one: ``First
    light``, ``First light · Tall``."""
    title = str(p.docs[episode].data.get("title") or episode)
    return " · ".join(filter(None, (title, variant(p, episode))))


def _letter(n: int) -> str:
    return chr(ord("A") + n)


def link(p: Project, rows: dict[str, str]) -> None:
    """Write which films are another format or version, and of which one, in ``bible/show.yaml``."""
    from vinci_olf.plan import SHOW, _set  # it imports this module

    doc, kept = p.docs.get("show"), _extensions(p)
    ours = {key: one for key, one in _map(kept.get("vinci")).items() if key != "films"}
    new = {**kept, "vinci": ours | ({"films": rows} if rows else {})}
    if doc is None:
        write({"title": p.manifest.get("title"), "extensions": new}, p.root / SHOW)
    else:
        _set(doc.path, {"extensions": new})
        doc.data = read(doc.path)


def without(p: Project, film: str) -> dict[str, str]:
    """``table`` when a film goes: the next one of its family takes the place of a first one."""
    rows = table(p)
    others = sorted(one for one, first in rows.items() if first == film)
    if others:
        rows = {one: others[0] if first == film else first for one, first in rows.items()}
    return {one: first for one, first in rows.items() if one not in (film, *others[:1])}


def made(p: Project, film: str) -> bool:
    """True when something was made for this film: a take, a sketch or a 3D layout. What another
    format or version has from its first film (``again``) does not count."""
    places = [p.root / top / film for top in ("takes", "scenes", "storyboards")]
    takes_of = [p.docs[key].data for key in p.of_kind("take") if key.startswith(f"{film}/")]
    if not (first := table(p).get(film)):
        return bool(takes_of) or any(place.exists() for place in places)
    files = (file_of(p, str(take.get("output") or "")) or "" for take in takes_of)
    if places[2].exists() or any(file.startswith(f"takes/{film}/") for file in files):
        return True
    twin = p.root / "scenes" / first
    return any(
        not (old := twin / one.relative_to(places[1])).is_file()
        or not filecmp.cmp(one, old, shallow=False)
        for one in places[1].rglob("*.json")
    )


def again(p: Project, source: str, new: str, *, aspect: str, title: str = "") -> dict[str, int]:
    """Write a film once more: as another version of it, or in another format.

    A version has the same shots with their takes, for nothing: only what changes then is made
    again. In another format no picture and no video fits. Each first picture starts from the
    approved one of the same shot (``control.storyboard``, ``render._reference_roles``), and the
    voices and the sounds come along.

    Args:
        p: The show, or the copy of it that a plan writes in. No media file is written: a take names
            its file by the content, so two takes can use one file.
        source: The film to write again.
        new: The ID of the new one.
        aspect: Its format, one of ``ASPECTS``.
        title: Its own title. Default: the one of ``source``.

    Returns:
        ``shots``, ``takes`` (how many it has at once) and ``starts`` (the shots whose picture
        starts from an approved one).
    """
    alike = aspect == aspect_of(p, source)
    old = {key: doc for key, doc in p.docs.items() if key == source or key.startswith(f"{source}/")}
    shots = [key for key in old if p.kind(key) == "shot"]
    starts = {} if alike else {shot: pic for shot in shots if (pic := _approved(p, shot))}

    def named(value: Any) -> Any:
        """The value with the IDs of the new film."""
        if isinstance(value, str):
            ours = value == source or value.startswith(f"{source}/")
            return new + value[len(source) :] if ours else value
        if isinstance(value, dict):
            return {named(key): named(one) for key, one in value.items()}
        return [named(one) for one in value] if isinstance(value, list) else value

    def shot(data: dict[str, Any]) -> dict[str, Any]:
        """One shot of the new film, from the one of ``source``."""
        out: dict[str, Any] = named(data)
        if alike:
            return out
        given, start = out.get("control"), starts.get(data["id"])
        control = {k: v for k, v in (given or {}).items() if v == "keyframe"}
        control |= {"storyboard": start} if start else {}
        voice = {k: v for k, v in (out.get("select") or {}).items() if k == "audio"}
        out = {key: one for key, one in out.items() if key not in ("control", *DRAWN)}
        if isinstance(out.get("camera"), dict):
            out["camera"] = {k: v for k, v in out["camera"].items() if k != "canvas"}
        rows = {"control": control, "select": voice}
        return out | {key: one for key, one in rows.items() if one}

    folder = p.docs[source].path.parent
    for path in sorted({doc.path for key, doc in old.items() if p.kind(key) != "take"}):
        data = read(path)
        if data.get("id") == source:
            data = named(data) | {"title": title or data.get("title")}
            if not alike:
                own = {"aspect": Quoted(aspect), "resolution": ASPECTS[aspect]}  # 969 in YAML 1.1
                data = {k: v for k, v in data.items() if k != "cut"}
                data["defaults"] = (data.get("defaults") or {}) | own
        elif isinstance(rows := data.get("shots"), list):
            data = named(data) | {"shots": [shot(row) for row in rows]}
        else:
            data = shot(data) if data.get("id") in shots else named(data)
        write(data, folder.parent / new / path.relative_to(folder), compact=True)
    if alike and (plans := p.root / "scenes" / source).is_dir():  # the words of a 3D layout
        shutil.copytree(plans, p.root / "scenes" / new)
    kept = [key for key in old if p.kind(key) == "take"]
    kept = [key for key in kept if alike or p.docs[key].data.get("kind") == "audio"]
    for key in kept:
        _take(p, key, named)
    log.info("%s in %s: %s is %s, %d takes", source, p.root.name, new, aspect, len(kept))
    return {"shots": len(shots), "takes": len(kept), "starts": len(starts)}


def _take(p: Project, key: str, named: Callable[[Any], Any]) -> None:
    """Write a take for the new film. One that fits its shot fits the new one too: its hash has the
    ID of the shot, so it gets the hash of the new shot."""
    doc, shot = p.docs[key], key.rsplit("/", 1)[0]
    data, words = named(doc.data), inputs_path(p, key)
    if ours := own_fields(data):  # the message that proposed it is about the first film
        ours = {k: v for k, v in ours.items() if k != "proposal"}
        data["extensions"] = data["extensions"] | {"x-vinci": ours}
    then = json.loads(words.read_text(encoding="utf-8")) if words.is_file() else None
    if stale(p, key) is False:
        if "/cue/" in shot:
            data["inputs_hash"] = cue_hash(named(cue_view(p, shot)))
        else:
            view, kind = named(resolve(p, shot)), str(data.get("kind"))
            frames = take_frames(p, doc.data)
            data["inputs_hash"] = inputs_hash(view, kind, frames)
            then = then and hash_view(view, kind, frames)
    write(data, p.root / "takes" / f"{named(key)}.yaml")
    if then:
        save_inputs(p, named(key), named(then))


def _approved(p: Project, shot: str) -> str:
    """The asset of the picture of a shot that the director approved: the chosen one, else the
    newest. "" for none."""
    chosen = str((p.docs[shot].data.get("select") or {}).get("keyframe") or "")
    rows = [p.docs[one] for one in takes(p, shot, "keyframe")]
    rows = [one for one in rows if one.data.get("status") == "approved"]
    rows.sort(key=lambda one: one.data["id"] == f"{shot}/{chosen}")
    return str(rows[-1].data.get("output") or "") if rows else ""

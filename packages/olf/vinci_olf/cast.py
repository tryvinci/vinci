"""The pictures of the characters: which one a character has, and the drawing of the missing ones
(COREPRODUC-1013). Also the first picture of a place or a thing (COREPRODUC-1024).

A character needs a picture before a shot with it can render. ``draw`` makes one model sheet for
each character without a picture, and one picture for each thing that a shot shows (``next_ones``):
a dry run says the price, then ``yes`` with ``max_total`` draws. With ``entries`` it draws the
picture of exactly those entries, places too.
Only the director comes here (``POST /olf/cast``); no agent tool calls it.

The lock entry of a drawn sheet keeps a hash of the words that it was drawn from
(``extensions.x-vinci.words``). When the words or the look of the show change later, ``wants``
offers the drawing again. A picture that a person gave has no such hash, so it is never replaced.
"""

from __future__ import annotations

import hashlib
import json
import logging
from contextlib import suppress
from pathlib import Path
from typing import Any

from vinci_olf.edit import _put, _save
from vinci_olf.project import OlfError, Project, first_picture, load, pictures_of, sheets_of
from vinci_olf.recast import _output_of, nearest_shape
from vinci_olf.render import (
    _RECORDING,
    EXT,
    _lock_entry,
    _sentence,
    _stage,
    _style_words,
    named_model,
    run_one,
    take_license,
)
from vinci_olf.resolve import stale
from vinci_olf.validate import has_picture
from vinci_olf.world import KINDS, only_heard, uses

log = logging.getLogger(__name__)
SHAPE = (16, 9)  # of a sheet: four whole bodies side by side
_DRAWING: dict[str, list[str]] = {}  # by show, the entries that are drawn now: one press at a time


def words_hash(p: Project, char_id: str) -> str:
    """The words that a drawn sheet shows, as a short hash: the character's own and the look."""
    style = p.docs.get("style")
    words = [p.docs[char_id].data.get("description"), (style.data if style else {}).get("look")]
    text = json.dumps(words, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def main_picture(p: Project, entry: str) -> str:
    """The first picture of an entry as its file names it, or "" (``first_picture``)."""
    return first_picture(entry, p.docs[entry].data)


def _drawn(p: Project, char_id: str) -> str:
    """The words hash of the entry's picture when ``draw`` made it, else ""."""
    doc = p.docs[char_id]
    try:
        asset = p.asset_id(main_picture(p, char_id), doc.path.parent)
    except OlfError:
        return ""
    entry = p.lock.get(str(asset)) or {}
    ours = (entry.get("extensions") or {}).get("x-vinci") if isinstance(entry, dict) else None
    return str(ours.get("words") or "") if isinstance(ours, dict) else ""


def wants(p: Project, char_id: str) -> str:
    """``new``: the entry has no picture. ``again``: its drawn picture has old words. Else ""."""
    data = p.docs[char_id].data
    if not (has_picture(data) if p.kind(char_id) == "character" else pictures_of(data)):
        return "new"
    drawn = _drawn(p, char_id)
    return "again" if drawn and drawn != words_hash(p, char_id) else ""


def has_given(p: Project, entry: str) -> bool:
    """True for an entry whose picture no other words change: a person gave it, or it was drawn from
    one that a person gave."""
    return bool(main_picture(p, entry)) and not _drawn(p, entry)


def things_in(p: Project) -> dict[str, list[str]]:
    """The things that shots show, each with its shots."""
    out: dict[str, list[str]] = {}
    for shot in sorted(p.of_kind("shot")):
        for one in uses(p, shot):
            if one in p.docs and p.kind(one) == "prop":
                out.setdefault(one, []).append(shot)
    return out


def _in_takes(p: Project, char_id: str) -> bool:
    """True when a picture or a video shows a character as the words are now (no rejected one)."""
    cache: dict[str, dict[str, Any]] = {}
    for take, doc in p.of_kind("take").items():
        shot = take.rsplit("/", 1)[0]
        seen = doc.data.get("kind") != "audio" and doc.data.get("status") != "rejected"
        if seen and p.kind(shot) == "shot" and char_id in uses(p, shot):
            with suppress(OlfError):  # a shot that does not read: nobody knows what its takes show
                if not stale(p, take, cache):
                    return True
    return False


def next_ones(p: Project) -> dict[str, str]:
    """What the next step of a plan draws, each with why (``wants``): each character that is not
    only heard, and each thing that a shot shows and that has no picture.

    Another picture of a character makes each take with them out of date. So ``again`` is a step
    only while no take has the words of now (``entriesToDraw`` in lib/shows.ts): after a new look of
    the whole show the finished shots come first, else they are paid twice.
    """
    rows = {key: wants(p, key) for key in sorted(set(p.of_kind("character")) - only_heard(p))}
    rows |= {key: "new" for key in sorted(things_in(p)) if wants(p, key) == "new"}
    return {k: want for k, want in rows.items() if want == "new" or want and not _in_takes(p, k)}


def keep_sheet(p: Project, char_id: str) -> None:
    """Say that a drawn sheet fits the words of now, so it is not offered again."""
    doc = p.docs[char_id]
    if not _drawn(p, char_id):
        raise OlfError(f"{char_id} has no drawn picture to keep")
    asset = str(p.asset_id(str(doc.data["sheet"]), doc.path.parent))
    entry = p.lock[asset] | {"extensions": {"x-vinci": {"words": words_hash(p, char_id)}}}
    p.drop_from_lock(str(entry["uri"]))
    p.add_to_lock({asset: entry})


def set_sheet(p: Project, char_id: str, blob: bytes, source: str, words: str = "") -> str:
    """Make a picture the sheet of a character, or the first reference of a place or a thing. An
    older picture stays in the show beside it.

    Args:
        p: The show.
        char_id: The entry.
        blob: The bytes of a PNG, JPEG or WebP picture.
        source: ``generated`` or ``uploaded``, for the lock file.
        words: The words hash of a drawn sheet.

    Returns:
        The path of the picture in the show.
    """
    from vinci_provider_sdk.local_image import sniff_media_mime

    doc = p.docs[char_id]
    mime = sniff_media_mime(blob) or "image/png"
    ext = EXT.get(mime, "png")
    person = p.kind(char_id) == "character"
    stem = "sheet" if person else "main"
    names = (f"{stem}{f'-{n}' if n > 1 else ''}" for n in range(1, 10_000))
    folder = p.inside(doc.path.parent)
    taken = {path.stem for path in folder.glob(f"{stem}*")} | {
        Path(name).stem for name in [*sheets_of(doc.data), *pictures_of(doc.data)]
    }
    target = folder / f"{next(name for name in names if name not in taken)}.{ext}"
    target.write_bytes(blob)
    rel, digest = p.rel(target), hashlib.sha256(blob).hexdigest()
    entry = _lock_entry(rel, digest, mime, source, take_license(p))
    entry |= {"extensions": {"x-vinci": {"words": words}}} if words else {}
    # The same bytes can be there already, with older words (a provider that repeats a picture).
    if words and (old := p.lock.get(f"asset/{digest}")):
        p.drop_from_lock(str(old.get("uri")))
    p.add_to_lock({f"asset/{digest}": entry})
    point_at(p, char_id, target.name)
    log.info("%s: its picture is %s (%s)", char_id, rel, source)
    return rel


def point_at(p: Project, entry: str, name: str) -> None:
    """Write which file is the first picture of an entry (``main_picture``). The other references
    of a place or a thing stay as they are."""
    from vinci_olf.author import _references, _write_references

    doc = p.docs[entry]
    if p.kind(entry) == "character":
        lines = doc.path.read_text(encoding="utf-8").splitlines(keepends=True)
        _put(lines, 0, len(lines), "", "sheet", name or None)
        _save(doc.path, lines, lambda data: str(data.get("sheet") or "") == name)
        doc.data["sheet"] = name or None
        return
    refs, old = _references(doc), main_picture(p, entry)
    if isinstance(refs, dict):
        key = next((key for key, value in refs.items() if value == old), "main")
        new: Any = {k: v for k, v in (refs | {key: name}).items() if v}
    else:
        new = [one for one in (name if one == old else one for one in refs) if one]
    _write_references(doc, new)
    doc.data["references"] = new


def sheet_prompt(p: Project, char_id: str, again: bool = False) -> str:
    """The words for a character's model sheet, or for the picture of a place or a thing.
    ``again``: the model also gets the old picture."""
    data = p.docs[char_id].data
    style = p.docs.get("style")
    name = str(data.get("name") or char_id.split("/", 1)[1].replace("-", " "))
    look = {"style": style.data} if style else {}
    if (kind := p.kind(char_id)) != "character":
        parts = [
            f"A reference picture of {name}",
            f"{name}: {_sentence(str(data.get('description') or name))}",
            "The whole place in one wide view, with no person in it"
            if kind == "location"
            else "Only this one thing, whole, in the middle, on a plain light background",
            _style_words(look),
            # A product has a label: the words of the thing say what is on it.
            "No text and no labels" if kind == "location" else "No caption and no text around it",
        ]
        if again:
            parts.insert(
                1,
                "The attached picture shows it now. Keep its layout and the way it is drawn, and "
                "change only what these words say differently",
            )
        return " ".join(_sentence(part) for part in parts if part)
    parts = [
        f"A character model sheet of {name}",
        "One person, shown four times side by side from left to right: the front view, the "
        "three-quarter view, the side view and the back view",
        "Each view shows the whole body from head to feet, at the same size, in the same neutral "
        "standing pose and in the same clothes",
        f"{name}: {_sentence(str(data.get('description') or name))}",
        _style_words(look),
        "A plain light background. No text, no labels, no frames and no other person or thing",
    ]
    if again:
        parts.insert(
            1,
            "The attached picture is the sheet of this person now. Keep its layout, the face, the "
            "proportions and the way it is drawn, and change only what these words say differently",
        )
    return " ".join(_sentence(part) for part in parts if part)


def draw(
    p: Project,
    *,
    engine: Any,
    entries: list[str] | None = None,
    yes: bool = False,
    max_total: float | None = None,
    dry_run: bool = False,
    model: str = "",
) -> dict[str, Any]:
    """Draw the pictures that the next step of a plan needs (``next_ones``), or say what they cost.

    Each picture is a run of its own with its own receipt. One that fails says why, and the others
    stay. The runtime has the result of a request that was made before, so a second try pays nothing
    for it. No picture file is deleted.

    Args:
        p: The show.
        engine: The runtime that draws.
        entries: Only these characters, places and things. None: ``next_ones``. One that has its
            picture already is left out.
        yes: Draw. Without it, a price above 0 stops.
        max_total: The total that the person confirmed; a higher one draws nothing.
        dry_run: Only the price.
        model: The name of the model that draws them (``named_model``); empty: the routing picks.

    Returns:
        ``characters`` (``character``, ``name``, ``again``, ``model`` and its name ``label``,
        ``amount``, ``made``: the runtime has it already, ``error``, ``file``), ``total``,
        ``unpriced``, ``running`` and ``drawing`` (the entries that another press draws now).

    Raises:
        OlfError: No such entry, the price, or pictures are drawn already now (409). Nothing ran
            then.
    """
    root = str(p.root)
    if wrong := [one for one in entries or () if one not in p.docs or p.kind(one) not in KINDS]:
        raise OlfError(f"no entry {wrong[0][:60]} in this show: load the show again")
    rows: list[dict[str, Any]] = []
    jobs: dict[str, dict[str, Any]] = {}
    asked = (
        next_ones(p) if entries is None else {one: wants(p, one) for one in sorted(set(entries))}
    )
    for char_id, want in asked.items():
        if not want:
            continue
        name = str(p.docs[char_id].data.get("name") or char_id)
        row = {"character": char_id, "name": name, "again": want == "again", "model": ""}
        row |= {"label": "", "amount": 0.0, "made": False, "unpriced": False}
        row |= {"error": "", "file": None}
        rows.append(row)
        try:
            job = jobs[char_id] = _job(p, char_id, want == "again", engine, model)
        except OlfError as exc:
            row["error"] = str(exc)
            continue
        row |= {key: job[key] for key in ("model", "label", "amount", "made", "unpriced")}
    ready = [row for row in rows if not row["error"]]
    out: dict[str, Any] = {"characters": rows, "total": sum(row["amount"] for row in ready)}
    out["unpriced"] = sorted({row["model"] for row in ready if row["unpriced"]})
    out |= {"running": root in _DRAWING, "drawing": _DRAWING.get(root, [])}
    log.info(
        "cast of %s: %d to draw, $%.2f, %d cannot%s",
        p.root.name,
        len(ready),
        out["total"],
        len(rows) - len(ready),
        " (dry run)" if dry_run else "",
    )
    if dry_run or not ready:
        return out
    if max_total is not None and out["total"] > max_total + 1e-9:
        raise OlfError(
            f"the price changed: these pictures cost ${out['total']:.2f}, more than the "
            f"${max_total:.2f} you confirmed. Check the price again"
        )
    if (out["total"] > 0 or out["unpriced"]) and not yes:
        extra = f", plus {', '.join(out['unpriced'])} with no flat price" * bool(out["unpriced"])
        raise OlfError(f"these pictures cost ${out['total']:.2f}{extra}. Confirm the price first")
    with _RECORDING:
        if root in _DRAWING:
            error = OlfError("the pictures are drawn now: wait until they are ready")
            error.status = 409
            raise error
        _DRAWING[root] = [str(row["character"]) for row in ready]
    try:
        for row in ready:
            try:
                row["file"] = _draw(p, row, jobs[str(row["character"])], engine)
            except Exception as exc:  # noqa: BLE001 - the next character can still be drawn
                row["error"] = str(exc)
                log.warning("cast of %s: %s failed: %s", p.root.name, row["character"], exc)
    finally:
        with _RECORDING:
            _DRAWING.pop(root, None)
    return out


def _job(p: Project, char_id: str, again: bool, engine: Any, name: str = "") -> dict[str, Any]:
    """How to draw one sheet: the request, its price, and whether the runtime has its result.
    ``name``: the model that the director wants, or ""."""
    params: dict[str, Any] = {"prompt": sheet_prompt(p, char_id, again)}
    old = ""
    if again:
        old = str(p.asset_id(main_picture(p, char_id), p.docs[char_id].path.parent))
        digest = old.removeprefix("asset/")
        params |= {"image": digest, "image_urls": [digest]}
    params["olf_take"] = f"{p.root.name}/{char_id}"
    capability = "i2i" if again else "t2i"
    pick = named_model(engine, name, capability) if name else None
    plan = run_one(capability, params, model=pick, dry_run=True, engine=engine)
    model, label = (str(plan["plan"][0][key]) for key in ("model", "label"))
    if shape := nearest_shape(SHAPE, engine, model):
        params["aspect_ratio"] = shape
    made = _output_of(engine, model, params) is not None
    job = {"capability": capability, "params": params, "model": model, "old": old, "made": made}
    job["label"] = label
    job |= {"amount": 0.0 if made else plan["total"], "unpriced": bool(plan["unpriced"])}
    return job | {"total": plan["total"], "words": words_hash(p, char_id)}


def _draw(p: Project, row: dict[str, Any], job: dict[str, Any], engine: Any) -> str | None:
    """Draw one sheet and put it in the show as it is now.

    Returns:
        The path of the picture, or None when the character went, or got another picture meanwhile.
    """
    char_id = row["character"]
    if job["old"]:
        _stage(engine, p, job["old"])
    opts = {"model": job["model"], "yes": True, "max_total": job["total"], "engine": engine}
    blob = run_one(job["capability"], job["params"], **opts)["output"]
    with _RECORDING:  # the plan of an agent writes the same files (``plan.change``)
        now = load(p.root, hashes=p.known)
        doc = now.docs.get(char_id)
        if doc is None:
            log.warning("cast of %s: %s is gone, so its picture is not used", p.root.name, char_id)
            return None
        sheet = main_picture(now, char_id)
        have = str(now.asset_id(sheet, doc.path.parent) or "") if sheet else ""
        if have != job["old"]:  # a person gave another picture meanwhile: that one stays
            log.warning("cast of %s: %s has another picture now", p.root.name, char_id)
            return None
        return set_sheet(now, char_id, blob, "generated", job["words"])

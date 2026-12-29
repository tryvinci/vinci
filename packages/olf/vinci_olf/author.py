"""Author an OLF show from the Studio: a new show and its first character, shot fields and
direction (cast, props, dialogue), new shots, scenes and episodes and their deletion, sheets,
forms, new locations and props, and for every bible entry its name, description, references
and variants.

Each edit changes only its own lines (``vinci_olf.edit._put``), so a hand-written file keeps its
comments and style, and each edit is parsed again before it is saved. New files are written in
the spec's style. Uploaded images are checked with Pillow and stay inside the show folder.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import logging
import math
import mimetypes
import re
import shutil
import tempfile
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from vinci_olf.edit import _put, _save, set_cut, shot_block
from vinci_olf.explain import upgrade_video_hashes
from vinci_olf.names import first_name, free_id, id_part, id_words, same, slug
from vinci_olf.project import (
    EXTS,
    FRAMES,
    LIBRARY,
    OlfError,
    Project,
    frames,
    load,
    read,
    seconds,
    sheets_of,
    swapped,
    write,
)
from vinci_olf.resolve import MOTION, resolve
from vinci_olf.templates import extensions
from vinci_olf.threads import named_episodes
from vinci_olf.validate import SCHEMA, _strings, schema_errors, validate

log = logging.getLogger(__name__)
CAMERA = SCHEMA["$defs"]["camera"]["properties"]
CAMERA_KEYS = tuple(CAMERA)  # every camera field of the schema, in its order
SLUG = re.compile(r"^[a-z0-9-]+$")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_UPLOAD = 20 * 1024 * 1024  # bytes of one uploaded image
MAX_CLIP = 50 * 1024 * 1024  # bytes of one reference video (Seedance 2.0 takes 50 MB in all)
PLAIN = re.compile(r"[A-Za-z0-9][\w.\-+/]*( [\w.\-]+)*")
NOT_TEXT = re.compile(r"[\d.]+|true|false|null|yes|no|on|off|~", re.IGNORECASE)
ASPECTS = {"16:9": "1920x1080", "9:16": "1080x1920", "1:1": "1080x1080"}  # aspect -> resolution


def new_show(
    root: Path,
    title: str,
    *,
    medium: str = "2D anime",
    aspect: str = "16:9",
    template: str = "",
) -> Project:
    """Create a show folder (design: New show, step 1): ``project.yaml`` with the license the
    engine copies to every asset, ``bible/show.yaml``, ``bible/style.yaml`` and ``episodes/``.
    ``template``: its structure and its words (``vinci_olf.templates``), "" for the usual ones.

    Raises:
        OlfError: The folder is not empty, or the title, aspect or template is not allowed.
    """
    from ruamel.yaml.scalarstring import DoubleQuotedScalarString as Quoted

    title = " ".join(str(title or "").split())
    if not title:
        raise OlfError("a show needs a title")
    if aspect not in ASPECTS:
        raise OlfError(f"aspect must be one of {', '.join(ASPECTS)}, not {aspect!r}")
    if root.exists() and any(root.iterdir()):
        raise OlfError(f"{root} is not empty")
    ratio = Quoted(aspect)  # 16:9 unquoted is the number 969 to a YAML 1.1 reader
    files = {
        "project": (
            "project.yaml",
            {
                "spec": "olf/0.1",
                "show": slug(title) or "show",
                "title": title,
                "defaults": {"aspect": ratio, "fps": 24, "resolution": ASPECTS[aspect]},
                "exports": [ratio],
                "license": {"owner": "@me", "terms": "all-rights-reserved"},
            },
        ),
        "show": (
            "bible/show.yaml",
            {"title": title} | ({"extensions": extensions(template)} if template else {}),
        ),
        "style": (
            "bible/style.yaml",
            {
                "id": "style/main",
                "look": {"medium": " ".join(str(medium or "").split()) or "2D anime"},
                "lenses": ["24mm", "35mm", "50mm", "85mm"],
            },
        ),
    }
    for kind, (_, data) in files.items():
        if problems := schema_errors(kind, data):
            raise OlfError(f"{kind}: {problems[0]}")
    for rel, data in files.values():
        write(data, root / rel, compact=True)
    (root / "episodes").mkdir(exist_ok=True)
    log.info("new show %r (%s, %s) in %s", title, medium, aspect, root)
    return load(root)


def _free(folder: Path) -> bool:
    """True when a new entry can have this folder of the bible: nothing is there, or only the
    pictures of an entry that went. Words that did not load are never written over."""
    return not any(file.suffix in EXTS for file in folder.rglob("*"))


def add_character(
    p: Project,
    name: str,
    description: str,
    *,
    sheet: str | None = None,
    voice_id: str | None = None,
    voice_name: str = "",
) -> str:
    """Add a character (design: New show, step 2): a name, a description and, when given, the
    whole sheet as ``sheet.png`` and an ElevenLabs voice (``set_voice``). The sheet's lock entry
    gets the license from ``project.yaml``.

    Returns:
        The new character ID, from the first name (``Mira Sol`` -> ``char/mira``, ``names.py``).

    Raises:
        OlfError: The name is empty or taken, or the sheet is not an image.
    """
    name = " ".join(str(name or "").split())
    if not (whole := id_part(name)):
        raise OlfError("a character needs a name with a letter or a digit")
    part = next(
        s
        for s in (id_part(first_name(name)), whole, *(f"{whole}-{n}" for n in range(2, 99)))
        if f"char/{s}" not in p.docs and _free(p.root / "bible" / "characters" / s)
    )
    folder = p.inside(p.root / "bible" / "characters" / part)
    data: dict[str, Any] = {"id": f"char/{part}", "name": name}
    data["description"] = " ".join(str(description or "").split()) or f"{name}."
    image = decode_image(sheet) if sheet else None
    names = ("sheet.png", *(f"sheet-{n}.png" for n in range(2, 99)))
    target = next(folder / one for one in names if not (folder / one).exists())
    data |= {"sheet": target.name} if image is not None else {}
    if problems := schema_errors("character", data):
        raise OlfError(f"char/{part}: {problems[0]}")
    if image is not None:
        _save_image(image, target)
    write(data, folder / f"{part}.yaml", compact=True)
    license_ = p.manifest.get("license")
    if image is not None and isinstance(license_, dict):
        from vinci_olf.render import _lock_entry

        digest = p.sha256(target)
        rel = p.rel(target)
        p.add_to_lock(
            {f"asset/{digest}": _lock_entry(rel, digest, "image/png", "uploaded", license_)}
        )
    log.info("added character char/%s (%s), sheet: %s", part, name, image is not None)
    if voice_id:
        set_voice(load(p.root, hashes=p.known), f"char/{part}", voice_id, voice_name)
    return f"char/{part}"


def _voice_entry(p: Project, char_id: str) -> tuple[str, Path]:
    """The character's voice entry ID and file: its own, else ``bible/voices/<slug>/<slug>.yaml``.

    Raises:
        OlfError: The character is missing.
    """
    doc = p.docs.get(char_id)
    if p.kind(char_id) != "character" or doc is None:
        raise OlfError(f"{char_id}: no such character")
    current = doc.data.get("voice")
    if isinstance(current, str) and current in p.docs:
        return current, p.docs[current].path
    slug = char_id.split("/", 1)[1]
    return f"voice/{slug}", p.inside(p.root / "bible" / "voices" / slug / f"{slug}.yaml")


def set_voice(
    p: Project, char_id: str, voice_id: str, name: str = "", *, sample: str | None = None
) -> str:
    """Give a character an ElevenLabs voice (design: the character's Voice field).

    The character's own voice entry keeps its description and other providers; only
    ``extensions.elevenlabs.voice_id`` (and ``sample``, when given) changes. Without one,
    ``bible/voices/<slug>/<slug>.yaml`` is written and the character points at it (``voice:
    voice/<slug>``). Its dialogue takes go stale: the voice is part of their hash.

    Returns:
        The voice entry ID, for example ``voice/mira``.

    Raises:
        OlfError: The character is missing, or the ID is not one from a voice list.
    """
    from ruamel.yaml import YAML

    entry, path = _voice_entry(p, char_id)
    doc = p.docs[char_id]
    voice_id = str(voice_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", voice_id):
        raise OlfError(f"{voice_id!r} is not a voice ID: pick a voice from the list")
    if entry in p.docs:  # round trip: the file keeps its comments and other fields
        data: Any = YAML().load(path.read_text(encoding="utf-8"))
        data.setdefault("extensions", {}).setdefault("elevenlabs", {})["voice_id"] = voice_id
    else:
        who = doc.data.get("name") or char_id.split("/", 1)[1]
        data = {"id": entry, "description": " ".join(name.split()) or f"The voice of {who}."}
        data["extensions"] = {"elevenlabs": {"voice_id": voice_id}}
    if sample:
        data["sample"] = sample
    current = doc.data.get("voice")
    if problems := schema_errors("voice", json.loads(json.dumps(data))):
        raise OlfError(f"{entry}: {problems[0]}")
    upgrade_video_hashes(p)  # old clips hashed the voice: keep them fresh (COREPRODUC-796)
    path.parent.mkdir(parents=True, exist_ok=True)
    write(data, path, compact=entry not in p.docs)
    if current != entry:
        lines = _lines(doc.path)
        _put(lines, 0, len(lines), "", "voice", entry)
        _save(doc.path, lines, lambda d: d.get("voice") == entry)
    log.info("%s speaks in ElevenLabs voice %s (%s)", char_id, voice_id, entry)
    return entry


# A recording's first bytes and its file type (an MP3 without a tag starts with a frame sync).
AUDIO = (
    (b"ID3", ".mp3"),
    (b"\xff\xfb", ".mp3"),
    (b"\xff\xf3", ".mp3"),
    (b"RIFF", ".wav"),
    (b"OggS", ".ogg"),
    (b"fLaC", ".flac"),
)
# The sample files clone_voice writes (``sample-<content hash>.<ext>``, earlier ``sample.mp3``).
# Only these are removed when a new clone replaces them: project files can be untrusted.
SAMPLE_FILE = re.compile(r"sample(-[0-9a-f]{12})?\.(mp3|wav|ogg|flac)")


def clone_voice(
    p: Project, char_id: str, name: str, sample: str, clone: Callable[[str, bytes, str], str]
) -> str:
    """Design: Clone from sample. Clone a voice from a recording and give it to the character.

    ``clone(name, data, file)`` makes the clone (ElevenLabs Instant Voice Cloning) and returns
    its voice ID. The person has confirmed the right to the voice and the speaker's consent
    first (the route checks). The clone comes first, so a refused clone writes nothing; then
    the recording is the voice entry's ``sample``, with a lock entry, as a sheet has. Each
    recording gets its own file, and the entry switches to it only once it is saved: a failed
    save leaves the old sample, lock entry and voice entry together. Then the old sample goes.

    Returns:
        The voice entry ID, for example ``voice/mira``.

    Raises:
        OlfError: The character is missing, or the recording is not MP3, WAV, OGG or FLAC
            audio of at most 20 MB (``MAX_UPLOAD``).
    """
    entry, path = _voice_entry(p, char_id)
    raw = str(sample or "").split(",", 1)[-1] if str(sample).startswith("data:") else str(sample)
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise OlfError("the recording is not base64 data") from exc
    ext = next((kind for head, kind in AUDIO if data.startswith(head)), None)
    if ext is None or len(data) > MAX_UPLOAD:
        raise OlfError(
            f"a voice sample is MP3, WAV, OGG or FLAC audio of at most {MAX_UPLOAD >> 20} MB"
        )
    who = p.docs[char_id].data.get("name") or char_id.split("/", 1)[1]
    name = " ".join(str(name or "").split()) or f"{who}'s voice"
    voice_id = clone(name, data, f"sample{ext}")
    # A new path per recording: never the old sample's bytes, and never a stale cached hash.
    target = path.parent / f"sample-{hashlib.sha256(data).hexdigest()[:12]}{ext}"
    old = p.docs[entry].data.get("sample") if entry in p.docs else None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        license_ = p.manifest.get("license")
        if isinstance(license_, dict):
            from vinci_olf.render import _lock_entry

            digest, rel = p.sha256(target), p.rel(target)
            mime = mimetypes.guess_type(target.name)[0] or "audio/mpeg"
            row = _lock_entry(rel, digest, mime, "uploaded", license_)
            p.add_to_lock({f"asset/{digest}": row})
        log.info("%s: cloned %s from %s (%d bytes)", char_id, voice_id, p.rel(target), len(data))
        voice = set_voice(load(p.root, hashes=p.known), char_id, voice_id, name, sample=target.name)
    except Exception as exc:
        # The clone exists and holds a voice slot: name it, so it is picked, not made again.
        # It is not deleted: the voice entry may already point to it.
        log.error("%s: clone %s was made but not saved: %r", char_id, voice_id, exc)
        raise OlfError(
            f'ElevenLabs made the voice "{name}" ({voice_id}), but the show could not save it: '
            f"{exc}. Reload and pick it in the Voice menu, or delete it in ElevenLabs."
        ) from exc
    if isinstance(old, str) and old != target.name and SAMPLE_FILE.fullmatch(old):
        try:  # the replaced recording goes with its lock entry: the entry points to the new one
            p.drop_from_lock(p.rel(path.parent / old))
            (path.parent / old).unlink(missing_ok=True)
        except OSError as exc:  # the voice is saved: an old file left behind does no harm
            log.warning("%s: could not remove the old sample %s: %s", char_id, old, exc)
    return voice


def _lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines(keepends=True)


def _scalar(value: str) -> str:
    """A value for a flow map: plain when YAML reads it back as the same text, else quoted."""
    return value if PLAIN.fullmatch(value) and not NOT_TEXT.fullmatch(value) else json.dumps(value)


def _flow(value: Any) -> str:
    """A camera value in a flow map: numbers and lists of numbers plain, text as ``_scalar``."""
    if isinstance(value, list):
        return "[" + ", ".join(_flow(x) for x in value) + "]"
    return f"{value:g}" if isinstance(value, int | float) else _scalar(str(value))


def _length(value: Any) -> str:
    """Check a shot length and return it as it is written: seconds+frames stays as typed
    (``3+12``), each other form becomes seconds (``4s``)."""
    typed = str(value).strip()
    if not 0 < seconds(typed) <= 600:
        raise OlfError(f"duration must be seconds such as 4s or 3+12, not {value!r}")
    return typed if "+" in typed else f"{seconds(typed):g}s"


def _block(lines: list[str], key: str) -> tuple[int, int] | None:
    """Return ``(line of key:, end)`` for a top-level key, or None when the file has none."""
    head = re.compile(rf"^{re.escape(key)}:(\s|$)")
    for i, line in enumerate(lines):
        if head.match(line):
            end = next(
                (
                    j
                    for j in range(i + 1, len(lines))
                    if lines[j].strip() and not lines[j].startswith((" ", "- ", "#"))
                ),
                len(lines),
            )
            while end > i + 1 and not lines[end - 1].strip():  # trailing blank lines stay outside
                end -= 1
            return i, end
    return None


def _node(data: dict[str, Any], shot_id: str) -> dict[str, Any]:
    """The shot in a parsed file: the file itself, or an inline shot of a scene."""
    if data.get("id") == shot_id:
        return data
    return next((s for s in data.get("shots") or [] if s.get("id") == shot_id), {})


def set_shot(p: Project, shot_id: str, **fields: Any) -> dict[str, Any]:
    """Change a shot's ``title``, ``description``, ``duration`` or camera (each camera field).

    Each field is one line in the spec's style, for example ``camera: { framing: close_up,
    lens: 50mm }``; ``None`` or ``""`` removes the title or a camera field except framing
    (required). Camera fields that the edit does not name stay as they are. The title is a name
    for people: no take hashes it, so a new title never makes a take stale (SPEC.md, Hash input).

    Returns:
        The fields as written.

    Raises:
        OlfError: The shot is missing, or a value is not allowed (SPEC.md, Shots).
    """
    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    if unknown := sorted(set(fields) - {"title", "description", "duration", *CAMERA_KEYS}):
        raise OlfError(f"a shot has no field {unknown[0]!r} to change here")
    lines, want = _lines(doc.path), dict[str, Any]()
    if "description" in fields:
        text = str(fields["description"] or "").strip()
        if not text:
            raise OlfError("a shot needs a description (SPEC.md: required)")
        want["description"] = text
    if "title" in fields:
        # One line; "" removes it.
        want["title"] = " ".join(str(fields["title"] or "").split()) or None
    if "duration" in fields:
        want["duration"] = _length(fields["duration"])
    if any(k in fields for k in CAMERA_KEYS):
        merged = {**(_node(read(doc.path), shot_id).get("camera") or {}), **fields}
        camera = {k: merged[k] for k in CAMERA_KEYS if merged.get(k) not in (None, "")}
        for key, value in camera.items():
            if "enum" in CAMERA[key] and value not in CAMERA[key]["enum"]:
                allowed = ", ".join(CAMERA[key]["enum"])
                raise OlfError(f"camera.{key} must be one of {allowed}, not {value!r}")
            if CAMERA[key].get("type") == "number":  # the Studio sends the text a person typed
                try:
                    camera[key] = float(value)
                except (TypeError, ValueError):
                    raise OlfError(f"camera.{key} must be a number, not {value!r}") from None
            elif not isinstance(value, int | float | list):
                camera[key] = str(value)
        if "framing" not in camera:
            raise OlfError("camera.framing is required (SPEC.md)")
        if errors := schema_errors("camera", camera):
            raise OlfError(f"camera.{errors[0]}")
        want["camera"] = camera
    for key, value in want.items():
        first, end, indent = shot_block(lines, shot_id)  # find it again: lines move
        text = (
            json.dumps(value, ensure_ascii=False)
            if key in ("title", "description") and value is not None
            else "{ " + ", ".join(f"{k}: {_flow(v)}" for k, v in value.items()) + " }"
            if key == "camera"
            else value
        )
        _put(lines, first, end, indent, key, text)
    _save(
        doc.path, lines, lambda data: all(_node(data, shot_id).get(k) == v for k, v in want.items())
    )
    doc.data = _node(read(doc.path), shot_id)
    log.info("shot %s: %s (%s)", shot_id, want, p.rel(doc.path))
    return want


def add_template(p: Project, library_id: str) -> str:
    """Copy a template of the camerawork library into the show's bible.

    The copy is ``bible/camerawork/<slug>/<slug>.yaml`` with the ID ``cam/<slug>``. It records
    where it came from (``source: anime/tu-slow@1``), and the show owns it from then on: a
    newer library version changes nothing until a person takes it. A template the show
    already has from the same library entry stays as it is.

    Returns:
        The template's ID in the show.

    Raises:
        OlfError: The library has no such template, or the show has its own ``cam/<slug>``.
    """
    namespace, _, slug = str(library_id).partition("/")
    path = LIBRARY / namespace / f"{slug}.yaml"
    if not (SLUG.fullmatch(namespace) and SLUG.fullmatch(slug) and path.is_file()):
        raise OlfError(f"the camerawork library has no template {library_id!r}")
    cam_id, version = f"cam/{slug}", read(path).get("version")
    if (have := p.docs.get(cam_id)) is not None:
        if str(have.data.get("source") or "").partition("@")[0] == library_id:
            return cam_id
        raise OlfError(f"the show has its own {cam_id}: it is not a copy of {library_id}")
    text = re.sub(  # the library ID and version become the show ID and the source
        r"(?m)^id: .*\nversion: .*$",
        f"id: {cam_id}\nsource: {library_id}@{version}",
        path.read_text(encoding="utf-8"),
        count=1,
    )
    target = p.inside(p.root / "bible" / "camerawork" / slug / f"{slug}.yaml")
    if target.exists():  # a file that did not load (see the issues): do not write over it
        raise OlfError(f"{p.rel(target)} is in the way: fix or remove it first")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    if errors := schema_errors("camerawork", read(target)):  # a broken library file: our bug
        target.unlink()
        raise OlfError(f"{library_id}: {errors[0]}")
    p.add(None, target)
    log.info("show %s: added %s from %s@%s", p.root.name, cam_id, library_id, version)
    return cam_id


def apply_template(p: Project, shot_id: str, template: str | None) -> dict[str, Any]:
    """Put a camerawork template on a shot, or take it off (``None``).

    A library ID (``anime/tu-slow``) is copied into the show first (``add_template``). The
    shot's own move fields go, so the template's values show; framing, angle and lens stay.
    The shot gets the template's default length (``dialogue``: the length of the chosen
    dialogue take, when there is one). A BG-only template (``slots: []``) sets
    ``characters: []`` on a shot that takes its cast from the scene, and a template with slots
    takes that line off again. A cast that the shot states stays (validate warns).

    Returns:
        ``{"template": the ID in the show, ...the fields as written}``.

    Raises:
        OlfError: The shot or the template is missing.
    """
    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    if not template:
        return {"template": None} | set_shot(p, shot_id, template=None)
    cam_id = template if template.startswith("cam/") else add_template(p, template)
    if p.kind(cam_id) != "camerawork" or cam_id not in p.docs:
        raise OlfError(f"the show has no camerawork template {cam_id}")
    entry = p.docs[cam_id].data
    fields: dict[str, Any] = dict.fromkeys(MOTION) | {"template": cam_id}
    length = (entry.get("timing") or {}).get("default")
    if length == "dialogue":  # as long as the line the shot speaks, up to the next whole frame
        name = (doc.data.get("select") or {}).get("audio")
        take = p.docs.get(f"{shot_id}/{name}")
        spoken = seconds(take.data.get("duration")) if take else 0.0
        length = frames(math.ceil(spoken * FRAMES - 1e-6) / FRAMES) if spoken else None
    if length:
        fields["duration"] = length
    written = set_shot(p, shot_id, **fields)
    node = _node(read(doc.path), shot_id)
    # BG only: clear a cast that the shot takes from its scene, never one that it states, so a
    # template with slots later gives back what the shot had (PR-Agent review of #529).
    empty = entry.get("slots") == [] and "characters" not in node
    if empty or (entry.get("slots") and node.get("characters") == []):
        lines = _lines(doc.path)
        first, end, indent = shot_block(lines, shot_id)
        _put(lines, first, end, indent, "characters", "[]" if empty else None)
        _save(doc.path, lines, lambda data: ("characters" in _node(data, shot_id)) == empty)
        doc.data = _node(read(doc.path), shot_id)
    log.info("shot %s: camerawork %s", shot_id, cam_id)
    return {"template": cam_id} | written


def add_shot(
    p: Project, scene_id: str, description: str, *, duration: str = "3s", framing: str = "medium"
) -> str:
    """Add a shot at the end of a scene, numbered in steps of 10 (``sh020`` after ``sh016``).

    Its video starts from its chosen keyframe (see ``add_scene``), unless the scene says how the
    videos of its shots start.

    Returns:
        The new shot ID.

    Raises:
        OlfError: The scene is missing, or a value is not allowed.
    """
    scene = p.docs.get(scene_id)
    if scene is None or p.kind(scene_id) != "scene":
        raise OlfError(f"{scene_id}: no such scene")
    numbers = [int(s.rsplit("sh", 1)[1]) for s in p.of_kind("shot") if s.startswith(f"{scene_id}/")]
    shot_id = f"{scene_id}/sh{(max(numbers, default=0) // 10 + 1) * 10:03d}"
    text = str(description or "").strip()
    if not text:
        raise OlfError("a shot needs a description (SPEC.md: required)")
    if framing not in CAMERA["framing"]["enum"]:
        raise OlfError(f"camera.framing must be one of {', '.join(CAMERA['framing']['enum'])}")
    length = _length(duration)
    lines = _lines(scene.path)
    block = _block(lines, "shots")
    items = (
        [line for line in lines[block[0] : block[1]] if line.lstrip().startswith("- ")]
        if block
        else []
    )
    dash = " " * (len(items[0]) - len(items[0].lstrip())) if items else "  "
    entry = [
        f"{dash}- id: {shot_id}\n",
        f"{dash}  duration: {length}\n",
        f"{dash}  description: {json.dumps(text, ensure_ascii=False)}\n",
        f"{dash}  camera: {{ framing: {framing} }}\n",
    ]
    control = scene.data.get("control")
    if not isinstance(control, dict) or "first_frame" not in control:
        entry.append(f"{dash}  control: {{ first_frame: keyframe }}\n")
    # No shots yet: no key, `shots: []`, or a key with no items. Else add after the last item.
    if block is None or not items or lines[block[0]].split(":", 1)[1].strip() == "[]":
        start, end = block or (len(lines), len(lines))
        if lines and not lines[-1].endswith("\n"):
            lines[-1] += "\n"
        lines[start:end] = ["shots:\n", *entry, *(lines[start + 1 : end] if block else [])]
    else:
        lines[block[1] : block[1]] = entry
    _save(
        scene.path, lines, lambda data: any(s.get("id") == shot_id for s in data.get("shots") or [])
    )
    log.info("scene %s: added %s", scene_id, shot_id)
    return shot_id


def _list_value(lines: list[str], key: str, items: list[str]) -> None:
    """Set a top-level list key as one flow line: ``scenes: [e02/s03, e02/s04]``."""
    _put(lines, 0, len(lines), "", key, "[" + ", ".join(items) + "]")


def add_scene(p: Project, episode_id: str, heading: str, *, location: str | None = None) -> str:
    """Add a scene file to an episode (``scenes/sNN.yaml``) and list it in ``episode.yaml``.

    Its shots animate their chosen keyframe (``control``), as the scenes of a script do. Bug fixed
    (second occurrence: 2026-11-09 for a script, 2026-12-25 for a scene or a shot added by hand,
    0 reports, COREPRODUC-971): the video ignored the approved keyframe, and Animate approved left
    the shot out.

    Raises:
        OlfError: The episode or the location is missing, or the heading is empty.
    """
    episode = p.docs.get(episode_id)
    if episode is None or p.kind(episode_id) != "episode":
        raise OlfError(f"{episode_id}: no such episode")
    text = str(heading or "").strip()
    if not text:
        raise OlfError("a scene needs a heading, for example INT. LAMP ROOM - NIGHT")
    if location and (p.kind(location) != "location" or location not in p.docs):
        raise OlfError(f"{location}: no such location in the bible")
    numbers = [
        int(s.rsplit("/s", 1)[1]) for s in p.of_kind("scene") if s.startswith(f"{episode_id}/")
    ]
    scene_id = f"{episode_id}/s{max(numbers, default=0) + 1:02d}"
    path = p.inside(episode.path.parent / "scenes" / f"{scene_id.rsplit('/', 1)[1]}.yaml")
    path.parent.mkdir(parents=True, exist_ok=True)
    body = f"id: {scene_id}\nheading: {json.dumps(text, ensure_ascii=False)}\n"
    path.write_text(
        body
        + (f"location: {location}\n" if location else "")
        + "control: { first_frame: keyframe }\nshots: []\n",
        encoding="utf-8",
    )
    listed = [s for s in episode.data.get("scenes") or [] if isinstance(s, str)]
    lines = _lines(episode.path)
    _list_value(lines, "scenes", [*listed, scene_id])
    _save(episode.path, lines, lambda data: scene_id in (data.get("scenes") or []))
    log.info("episode %s: added scene %s (%s)", episode_id, scene_id, path)
    return scene_id


def _outside_cast(p: Project, shot_id: str, *, lines: bool = True) -> list[str]:
    """Who has blocking in a shot but is not in its cast (an error for ``validate``). ``lines``:
    also who speaks there from outside the picture."""
    try:
        view = resolve(p, shot_id)
        cast = {c["id"] for c in view.get("characters") or []}
        named = set(view.get("blocking") or {})
        named |= {str(r.get("speaker")) for r in view.get("dialogue") or []} if lines else set()
    except (OlfError, AttributeError, KeyError, TypeError):
        return []  # a broken file, for example a line that is no object: the issues page names it
    return sorted(named - cast)


def set_scene_cast(p: Project, scene_id: str, characters: list[str]) -> list[str]:
    """Set who is in a scene (its ``characters`` line). Its shots take this cast unless a
    shot states its own, so the pills and the scene lab pins come from it.

    Bugs fixed: (first report 2026-11-24, one user, COREPRODUC-770) a scene made with Add scene
    had no cast and the Studio could not set one, so the scene lab said "Cast · no one" even
    with a character sheet in the bible. (First found 2026-12-25, 0 reports, COREPRODUC-971) a
    person with words in a shot that takes this cast could be removed: the show had an error then.

    Args:
        p: The show.
        scene_id: The scene, for example ``e01/s02``.
        characters: Bible character IDs in slot order (``a`` first); empty clears the cast.

    Returns:
        The cast as written.

    Raises:
        OlfError: The scene is missing, an ID is not a character of the bible, or a shot that
            takes this cast needs a person it leaves out; then nothing is saved.
    """
    scene = p.docs.get(scene_id)
    if scene is None or p.kind(scene_id) != "scene":
        raise OlfError(f"{scene_id}: no such scene")
    cast = list(dict.fromkeys(str(c) for c in characters))  # one slot per person
    if unknown := [c for c in cast if p.kind(c) != "character" or c not in p.docs]:
        raise OlfError(f"{unknown[0]}: no such character in the bible")
    shots = [i for i in p.of_kind("shot") if i.startswith(f"{scene_id}/")]
    before, had = scene.data, {i: _outside_cast(p, i) for i in shots}
    scene.data = {**before, "characters": cast}
    for shot_id in shots:  # an error the files had already does not stop the edit
        if new := [c for c in _outside_cast(p, shot_id) if c not in had[shot_id]]:
            scene.data = before
            raise OlfError(
                f"{new[0]} speaks or has blocking in {shot_id}, which takes the scene's cast: "
                "give that shot its own cast with them in it, or take their lines and blocking "
                f"out of {p.rel(p.docs[shot_id].path)}; nothing was saved"
            )
    lines = _lines(scene.path)
    _list_value(lines, "characters", cast)
    _save(scene.path, lines, lambda data: (data.get("characters") or []) == cast)
    log.info("scene %s: cast %s (%s)", scene_id, cast or "none", scene.path)
    return cast


def next_episode(p: Project, notes: Path | None = None) -> str:
    """The ID of the next new episode: the number after the last one. The number of a removed one
    stays free while a note names it.

    Bug fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1042): the
    next film got it, and with it the notes of the film that was gone. So an agent answered about a
    shot that the note did not mean.

    Args:
        p: The show.
        notes: The show whose notes count, when ``p`` is a copy without them.
    """
    every = {*p.of_kind("episode"), *named_episodes(notes or p.root)}
    return f"e{max((int(e[1:]) for e in every), default=0) + 1:02d}"


def add_episode(
    p: Project, title: str, *, season: str | None = None, notes: Path | None = None
) -> str:
    """Add an episode folder with ``episode.yaml``, listed in ``season`` when one is given.
    ``notes``: see ``next_episode``.

    Raises:
        OlfError: The title is empty or the season is missing.
    """
    text = str(title or "").strip()
    if not text:
        raise OlfError("an episode needs a title")
    doc = p.docs.get(season) if season else None
    if season and (doc is None or p.kind(season) != "season"):
        raise OlfError(f"{season}: no such season")
    episode_id = next_episode(p, notes)
    path = p.inside(p.root / "episodes" / episode_id / "episode.yaml")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"id: {episode_id}\ntitle: {json.dumps(text, ensure_ascii=False)}\nscenes: []\n",
        encoding="utf-8",
    )
    if doc is not None:
        listed = [e for e in doc.data.get("episodes") or [] if isinstance(e, str)]
        lines = _lines(doc.path)
        _list_value(lines, "episodes", [*listed, episode_id])
        _save(doc.path, lines, lambda data: episode_id in (data.get("episodes") or []))
    log.info("added episode %s (%s) to %s", episode_id, path, season or "no season")
    return episode_id


# Delete an episode, scene or shot (COREPRODUC-831). Before, a show could only grow: neither a
# person nor an agent on the MCP could take out a wrong scene or shot (gap found 2026-12-08).
DELETE_KINDS = ("episode", "scene", "shot")


def _owned(p: Project, item_id: str) -> list[Path]:
    """The files and folders that go with an episode, scene or shot: its YAML (an inline shot
    has no file of its own), its takes, scene lab plans and storyboards, and for an episode its
    exports and previs. Some of them may not exist."""
    doc, root, kind = p.docs[item_id], p.root, p.kind(item_id)
    paths = [root / top / item_id for top in ("takes", "scenes", "storyboards")]
    paths += [root / "storyboards" / f"{item_id}{ext}" for ext in (".png", ".mp4")]
    paths += [
        d.path for k, d in p.docs.items() if k.startswith(f"{item_id}/") and p.kind(k) == "take"
    ]
    if kind == "episode":
        paths += [doc.path.parent, root / "exports" / item_id, root / "previs" / item_id]
    elif kind == "scene":
        paths += [doc.path, doc.path.with_suffix("")]  # its file, and its folder of one-file shots
    elif (scene := p.docs.get(item_id.rsplit("/", 1)[0])) is None or scene.path != doc.path:
        paths.append(doc.path)  # a shot in its own file
    return paths


def _drop_shot(path: Path, shot_id: str) -> None:
    """Take an inline shot out of its scene file; the last one leaves ``shots: []``."""
    lines = _lines(path)
    first, end, _ = shot_block(lines, shot_id)
    if not first:
        raise OlfError(f"{path.name}: could not find {shot_id} in it; nothing was deleted")
    del lines[first - 1 : end]  # from its "- id:" line to the next shot
    block = _block(lines, "shots")
    if block and not any(line.lstrip().startswith("- ") for line in lines[block[0] + 1 : block[1]]):
        _put(lines, 0, len(lines), "", "shots", "[]")
    _save(
        path,
        lines,
        lambda d: (
            isinstance(d.get("shots"), list) and all(s.get("id") != shot_id for s in d["shots"])
        ),
    )


def delete_item(p: Project, item_id: str) -> dict[str, Any]:
    """Delete an episode, scene or shot with everything it owns, so the show stays valid.

    An episode takes its scenes, shots, takes, cues, scene lab plans, storyboards, exports and
    previs; a scene its shots and theirs; a shot its takes, plans and storyboards. Their lock
    entries go, clips of their takes leave every cut, and the parent's ``scenes`` (or each
    season's ``episodes``) list drops the ID. Any other use (another shot's ``control`` naming
    one of its files, a cue of the episode, a take of another version of the film that has the same
    file) stops the delete before anything changes.

    Args:
        p: The loaded project.
        item_id: The episode (``e01``), scene (``e01/s02``) or shot (``e01/s02/sh030``).

    Returns:
        ``{"deleted": [object IDs], "files": [project-relative paths], "cut": clips removed}``.

    Raises:
        OlfError: The ID is not an episode, scene or shot of the show, or something else uses it.
    """
    from vinci_olf import films  # it imports this module

    kind = p.kind(item_id)
    if kind not in DELETE_KINDS or item_id not in p.docs:
        raise OlfError(f"{item_id}: no such episode, scene or shot")
    gone = {k for k in p.docs if k == item_id or k.startswith(f"{item_id}/")}
    paths = sorted({p.inside(x) for x in _owned(p, item_id) if x.exists()})
    rels = [p.rel(x) for x in paths]
    uris = {
        uri
        for v in p.lock.values()
        if isinstance(v, dict)
        and any((uri := str(v.get("uri") or "")) == r or uri.startswith(f"{r}/") for r in rels)
    }
    assets = {k for k, v in p.lock.items() if isinstance(v, dict) and v.get("uri") in uris}
    fixed = (
        "shots",
        "scenes",
        "episodes",
        "cut",
    )  # lists this delete fixes (inline shots: own docs)
    same = films.table(p)  # and this one, in bible/show.yaml
    versions = {*same, *same.values()}
    for key, doc in p.docs.items():
        if key in gone:
            continue
        if p.kind(key) == "take":  # its inputs are its history
            if doc.data.get("output") in assets:  # another version of this film (vinci_olf.films)
                raise OlfError(
                    f"{key} has the same file as a take of {item_id}: delete "
                    f"{key.split('/')[0]} first; nothing was deleted"
                )
            continue
        for text in _strings({k: v for k, v in doc.data.items() if k not in fixed}):
            if key == "show" and text in versions:
                continue
            if text == item_id or text.startswith(f"{item_id}/") or text in assets:
                raise OlfError(
                    f"{key} uses {text}, which goes with {item_id}: change {key} first; "
                    "nothing was deleted"
                )
    if item_id in versions:
        films.link(p, films.without(p, item_id))
    cut = 0
    for eid, episode in p.of_kind("episode").items():
        rows = episode.data.get("cut")
        if eid in gone or not isinstance(rows, list):
            continue
        kept = [r for r in rows if not (isinstance(r, dict) and r.get("take") in gone)]
        if len(kept) < len(rows):
            set_cut(p, eid, kept)
            cut += len(rows) - len(kept)
    parent = p.docs.get(item_id.rsplit("/", 1)[0]) if kind != "episode" else None
    if kind == "shot" and parent is not None and parent.path == p.docs[item_id].path:
        _drop_shot(parent.path, item_id)
    holders = (
        list(p.of_kind("season").values()) if kind == "episode" else [parent] * (kind == "scene")
    )
    key = "episodes" if kind == "episode" else "scenes"
    for holder in (h for h in holders if h is not None):
        listed = holder.data.get(key)
        if isinstance(listed, list) and item_id in listed:
            items = [str(x) for x in listed if x != item_id]
            lines = _lines(holder.path)
            _list_value(lines, key, items)
            _save(holder.path, lines, lambda d: d.get(key) == items)  # noqa: B023 - runs at once
            holder.data = read(holder.path)
    for path in paths:
        if path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink(missing_ok=True)
    for uri in sorted(uris):
        p.drop_from_lock(uri)
    for k in gone:
        p.docs.pop(k, None)
    log.info(
        "deleted %s %s: %d objects, files %s, %d cut clips, %d lock entries",
        kind,
        item_id,
        len(gone),
        rels,
        cut,
        len(assets),
    )
    return {"deleted": sorted(gone), "files": rels, "cut": cut}


SHOT_LISTS = {"characters": "character", "props": "prop"}  # a shot's lists of bible IDs


def set_shot_direction(p: Project, shot_id: str, **fields: Any) -> dict[str, Any]:
    """Set a shot's own cast (``characters``), ``props`` and ``dialogue`` (COREPRODUC-831).

    Each field goes on the shot in the spec's style: ``characters: [char/mira]`` and dialogue
    lines as ``- { speaker: char/mira, line: "..." }``. ``None`` removes the field, so the shot
    takes the scene's again; ``[]`` states none (a BG-only shot: ``characters: []``). Fields
    the edit does not name stay as they are, but "Mira speaks." gets the words of its new picture
    when ``characters`` changes (``script.follow_cast``). The takes that used them go stale.

    Args:
        p: The loaded project.
        shot_id: The shot.
        **fields: ``characters`` and ``props`` (bible IDs), ``dialogue`` (``{speaker, line,
            delivery}`` rows, each speaker a character of the bible).

    Returns:
        The fields as written (``None`` for a removed one), with ``description`` when it changed.

    Raises:
        OlfError: The shot is missing, a field is unknown or not a list, an ID is not in the
            bible, a dialogue line is off the schema, or a person in ``blocking`` is not in the
            shot's resolved cast; then nothing is saved. A speaker who is not in it is a voice from
            outside the picture (COREPRODUC-1047).
    """
    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    if unknown := sorted(set(fields) - {*SHOT_LISTS, "dialogue"}):
        raise OlfError(f"a shot has no field {unknown[0]!r} to set here")
    want: dict[str, Any] = {}
    for key, value in fields.items():
        if value is not None and not isinstance(value, list):
            raise OlfError(f"{key} must be a list, or null to take the scene's")
        if value is None:
            want[key] = None
            continue
        if key == "dialogue":
            rows = [
                {
                    k: " ".join(str(row[k]).split())
                    for k in ("speaker", "line", "delivery")
                    if row.get(k)
                }
                | {k: v for k, v in row.items() if k not in ("speaker", "line", "delivery")}
                if isinstance(row, dict)
                else row
                for row in value
            ]
            if errors := schema_errors("direction", {"dialogue": rows}):
                raise OlfError(errors[0])
            ids, kind = [r["speaker"] for r in rows], "character"
        else:
            rows = list(dict.fromkeys(str(x) for x in value))  # each ID once
            ids, kind = rows, SHOT_LISTS[key]
        if bad := [x for x in ids if p.kind(x) != kind or x not in p.docs]:
            raise OlfError(f"{bad[0]}: no such {kind} in the bible")
        want[key] = rows
    from vinci_olf.script import follow_cast, usual_words  # it imports this module

    was = usual_words(p, shot_id) if "characters" in want else []
    lines = _lines(doc.path)
    for key, value in want.items():
        first, end, indent = shot_block(lines, shot_id)  # find it again: lines move
        text: str | list[str] | None = None
        if key != "dialogue" or value == []:  # a flow list: [char/mira, char/tomas], or []
            text = None if value is None else "[" + ", ".join(value) + "]"
        elif value:  # one dialogue line per row
            text = [
                f"{indent}  - {{ "
                + ", ".join(
                    f"{k}: {v if k == 'speaker' else json.dumps(v, ensure_ascii=False)}"
                    for k, v in row.items()
                )
                + " }\n"
                for row in value
            ]
        _put(lines, first, end, indent, key, text)
    old, before = doc.path.read_text(encoding="utf-8"), doc.data
    _save(doc.path, lines, lambda d: all(_node(d, shot_id).get(k) == v for k, v in want.items()))
    doc.data = _node(read(doc.path), shot_id)
    if outside := _outside_cast(p, shot_id, lines=False):
        doc.path.write_text(old, encoding="utf-8")
        doc.data = before
        raise OlfError(
            f"{outside[0]} has blocking in {shot_id} but is not in its cast: "
            "add them to characters; nothing was saved"
        )
    if words := follow_cast(p, shot_id, was):
        want["description"] = words
        set_shot(p, shot_id, description=words)
    log.info("shot %s: direction %s (%s)", shot_id, want, p.rel(doc.path))
    return want


def set_shot_lists(p: Project, rows: Mapping[str, Mapping[str, list[str] | None]]) -> None:
    """Write ``characters`` and ``props`` of many shots (or of whole scenes), as
    ``set_shot_direction`` does for one. Each file is written once: a scene can have hundreds.

    Args:
        p: The loaded project. Load it again after this.
        rows: The fields by shot. The caller checked the IDs.
    """
    homes: dict[Path, list[str]] = {}
    for key in rows:
        homes.setdefault(p.docs[key].path, []).append(key)
    for path, keys in homes.items():
        lines = _lines(path)
        for key in keys:
            for field, ids in rows[key].items():
                first, end, indent = shot_block(lines, key)  # find it again: lines move
                text = None if ids is None else f"[{', '.join(ids)}]"
                _put(lines, first, end, indent, field, text)

        def says(data: Any, keys: list[str] = keys) -> bool:
            return all(_node(data, k).get(f) == v for k in keys for f, v in rows[k].items())

        _save(path, lines, says)


def decode_image(data: str) -> Any:
    """Return a Pillow image from base64 (a ``data:`` URL is fine), checked to be a real image.

    Raises:
        OlfError: The data is not base64, too large, or not a PNG, JPEG or WebP image.
    """
    from PIL import Image, UnidentifiedImageError

    raw = str(data or "").split(",", 1)[-1] if str(data).startswith("data:") else str(data or "")
    try:
        blob = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise OlfError("the image is not base64 data") from exc
    if not blob or len(blob) > MAX_UPLOAD:
        raise OlfError(f"an image must be 1 byte to {MAX_UPLOAD // (1024 * 1024)} MB")
    try:
        image = Image.open(io.BytesIO(blob))
        image.verify()  # checks the whole file; the image must be opened again after this
        image = Image.open(io.BytesIO(blob))
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise OlfError("the file is not a PNG, JPEG or WebP image") from exc
    if image.format not in ("PNG", "JPEG", "WEBP"):
        raise OlfError(f"the image must be PNG, JPEG or WebP, not {image.format}")
    return image


def set_layout(p: Project, shot_id: str, layout: dict[str, Any]) -> dict[str, Any]:
    """Write a shot's pills (``layout``: ``start``, and ``end`` when people move) as one line.

    The scene lab writes them from the places of a try (COREPRODUC-720), so the keyframe
    prompt, the sheet, the animatic and the 180° line check follow the 3D staging. Pills are a
    plan: no take becomes stale.

    Raises:
        OlfError: The shot is missing, or the layout is off the schema.
    """
    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    if errors := schema_errors("layout", layout):
        raise OlfError(f"{shot_id} layout: " + "; ".join(errors))

    def pill(row: dict[str, Any]) -> str:
        return "{ " + ", ".join(f"{k}: {_flow(v)}" for k, v in row.items()) + " }"

    flow = ", ".join(
        f"{key}: [" + ", ".join(pill(r) for r in rows) + "]" for key, rows in layout.items()
    )
    lines = _lines(doc.path)
    first, end, indent = shot_block(lines, shot_id)
    _put(lines, first, end, indent, "layout", "{ " + flow + " }")
    _save(doc.path, lines, lambda d: _node(d, shot_id).get("layout") == layout)
    log.info("author: %s layout from the scene lab (%d pills)", shot_id, len(layout["start"]))
    return layout


def _save_image(image: Any, target: Path, **opts: Any) -> None:
    """Write an image in the format its file name asks for (``.png``, ``.jpg``, ``.webp``)."""
    fmt = {".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}.get(target.suffix.lower(), "PNG")
    with swapped(target) as draft:
        (image.convert("RGB") if fmt == "JPEG" else image).save(draft, fmt, **opts)


def replace_sheet(p: Project, char_id: str, data: str, *, sheet: str | None = None) -> str:
    """Replace one of a character's sheet images in place (the primary when ``sheet`` is None).

    The new image keeps the sheet's file name and format, so the character file does not change.
    Takes that used the old sheet become stale (its asset hash changes).

    Returns:
        The project-relative path of the sheet file.
    """
    doc = p.docs.get(char_id)
    if doc is None or p.kind(char_id) != "character":
        raise OlfError(f"{char_id}: no such character")
    image = decode_image(data)
    if sheet and sheet not in sheets_of(doc.data):
        raise OlfError(f"{char_id} has no sheet {sheet!r}")
    name = sheet or str(doc.data.get("sheet") or "")
    if not name or name.startswith("asset/") or "#" in name:
        name = "sheet.png"  # no file to keep: write one and point the entry at it
        lines = _lines(doc.path)
        _put(lines, 0, len(lines), "", "sheet", name)
        _save(doc.path, lines, lambda d: d.get("sheet") == name)
    target = p.inside(doc.path.parent / name)
    _save_image(image, target)
    p.drop_from_lock(p.rel(target))  # the old image is gone: its lock entry would be an error
    log.info("character %s: new sheet %s (%dx%d)", char_id, target, *image.size)
    return p.rel(target)


def add_sheet(p: Project, char_id: str, data: str) -> str:
    """Add a character sheet: ``sheet-2.png`` (then ``-3``, ...) next to the character file,
    listed in ``sheets``. A character with no sheet gets it as its ``sheet``.

    Returns:
        The new sheet's image name, as written in the character file.
    """
    doc = p.docs.get(char_id)
    if doc is None or p.kind(char_id) != "character":
        raise OlfError(f"{char_id}: no such character")
    image = decode_image(data)
    taken = set(sheets_of(doc.data))
    if not doc.data.get("sheet"):
        name = "sheet.png" if "sheet.png" not in taken else "sheet-1.png"
        _save_image(image, p.inside(doc.path.parent / name))
        lines = _lines(doc.path)
        _put(lines, 0, len(lines), "", "sheet", name)
        _save(doc.path, lines, lambda d: d.get("sheet") == name)
        return name
    name = next(
        f"sheet-{n}.png"
        for n in range(2, 1000)
        if f"sheet-{n}.png" not in taken and not (doc.path.parent / f"sheet-{n}.png").exists()
    )
    extra = doc.data.get("sheets") or []
    if not (isinstance(extra, list) and all(isinstance(x, str) for x in extra)):
        raise OlfError(f"{char_id}: sheets must list image files; fix the file first")
    _save_image(image, p.inside(doc.path.parent / name))
    lines = _lines(doc.path)
    _list_value(lines, "sheets", [*extra, name])  # one flow line: sheets: [sheet-2.png, ...]
    _save(doc.path, lines, lambda d: d.get("sheets") == [*extra, name])
    log.info("character %s: added sheet %s", char_id, name)
    return name


def add_form(
    p: Project,
    char_id: str,
    name: str,
    description: str,
    *,
    palette: list[str] | None = None,
    front: str | None = None,
) -> str:
    """Add a form to a character: description, palette, and a front view image.

    Raises:
        OlfError: The character is missing, the name is taken or not a slug, or a value is bad.
    """
    doc = p.docs.get(char_id)
    if doc is None or p.kind(char_id) != "character":
        raise OlfError(f"{char_id}: no such character")
    if not SLUG.fullmatch(str(name or "")):
        raise OlfError(f"a form name is lowercase letters, digits and dashes, not {name!r}")
    if name in (doc.data.get("forms") or {}):
        raise OlfError(f"{char_id} already has a form named {name!r}")
    text = str(description or "").strip()
    if not text:
        raise OlfError("a form needs a description")
    colors = [c for c in palette or [] if c]
    if bad := [c for c in colors if not HEX.fullmatch(c)]:
        raise OlfError(f"palette colors look like #ff7a1a, not {bad[0]!r}")
    view = None
    if front:
        view = f"forms/{name}/front.png"
        _save_image(decode_image(front), p.inside(doc.path.parent / view))
    lines = _lines(doc.path)
    block = _block(lines, "forms")
    entries = [line for line in lines[block[0] + 1 : block[1]] if line.strip()] if block else []
    indent = " " * (len(entries[0]) - len(entries[0].lstrip())) if entries else "  "
    body = [f"{indent}  description: {json.dumps(text, ensure_ascii=False)}\n"]
    body += [f"{indent}  palette: {json.dumps(colors)}\n"] if colors else []
    body += [f"{indent}  views: {{ front: {view} }}\n"] if view else []
    if block is None:
        if lines and not lines[-1].endswith("\n"):
            lines[-1] += "\n"
        lines += ["forms:\n", f"{indent}{name}:\n", *body]
    else:
        _put(lines, block[0] + 1, block[1], indent, name, body)
    _save(
        doc.path, lines, lambda d: (d.get("forms") or {}).get(name, {}).get("description") == text
    )
    log.info("character %s: added form %s (view %s)", char_id, name, view)
    return name


# Bible edits for every entry kind (COREPRODUC-682). Before, only a character's sheets and forms
# had controls: a location or prop page was read-only, and a hosted show (no folder) could not
# change it at all (first report 2026-11-18, prod).
TEXT_KINDS = ("character", "location", "prop", "voice")  # entries with a name and a description
REFERENCE_KINDS = ("character", "location", "prop", "style")  # entries with top-level references


def _entry(p: Project, entry_id: str, kinds: tuple[str, ...]) -> Any:
    doc = p.docs.get(entry_id)
    if doc is None or p.kind(entry_id) not in kinds:
        raise OlfError(f"{entry_id}: no such {' or '.join(kinds)} entry")
    return doc


def set_entry(
    p: Project, entry_id: str, *, name: str | None = None, description: str | None = None
) -> str:
    """Change a bible entry's ``name`` and/or ``description`` (only those lines change).

    Raises:
        OlfError: The entry is missing, nothing changes, or a value is empty.
    """
    doc = _entry(p, entry_id, TEXT_KINDS)
    fields = {
        k: str(v).strip()
        for k, v in (("name", name), ("description", description))
        if v is not None
    }
    if not fields or not all(fields.values()):
        raise OlfError("send a name or a description, and do not leave it empty")
    if p.kind(entry_id) == "voice":  # old clips hashed the voice (COREPRODUC-796)
        upgrade_video_hashes(p)
    lines = _lines(doc.path)
    for key, text in fields.items():
        _put(lines, 0, len(lines), "", key, json.dumps(text, ensure_ascii=False))
    _save(doc.path, lines, lambda d: all(d.get(k) == v for k, v in fields.items()))
    doc.data = read(doc.path)
    log.info("%s: set %s", entry_id, ", ".join(fields))
    return entry_id


ENTRY_HOMES = {"location": ("loc", "locations"), "prop": ("prop", "props")}  # ID prefix, folder


def add_entry(
    p: Project,
    kind: str,
    name: str,
    description: str,
    *,
    image: str | None = None,
    label: str | None = None,
) -> str:
    """Add a location or a prop to the bible on its own (COREPRODUC-831).

    Before, a location came only from a scene heading of an imported script, and a prop only
    from a hand-written file. The entry is ``bible/<locations|props>/<part>/<part>.yaml`` with
    an ID from its name (``Lamp Room`` -> ``loc/lamp-room``, ``names.py``); ``image`` adds its
    first reference picture (``add_reference``, named by ``label``).

    Returns:
        The new entry ID.

    Raises:
        OlfError: The kind is not location or prop, the name or description is empty, the
            bible has an entry with that name, or the image is not a picture.
    """
    if kind not in ENTRY_HOMES:
        raise OlfError(f"add a location or a prop here, not {kind!r}")
    prefix, folder = ENTRY_HOMES[kind]
    name, text = (" ".join(str(x or "").split()) for x in (name, description))
    if not id_part(name):
        raise OlfError(f"a {kind} needs a name with a letter or a digit")
    if not text:
        raise OlfError(f"a {kind} needs a description")
    for key, doc in p.of_kind(kind).items():
        if same(name, str(doc.data.get("name") or id_words(key))):
            raise OlfError(
                f"the bible has {key} for {name!r} already: edit it, or pick another name"
            )
    entry_id = free_id(prefix, name, p.docs)
    part = entry_id.partition("/")[2]
    path = p.inside(p.root / "bible" / folder / part / f"{part}.yaml")
    if not _free(path.parent):  # a file that did not load (see the issues): do not write over it
        raise OlfError(f"{p.rel(path.parent)} is in the way: fix or remove it first")
    if image:
        decode_image(image)  # a bad picture stops here, before any file is written
    data = {"id": entry_id, "name": name, "description": text}
    if problems := schema_errors(kind, data):
        raise OlfError(f"{entry_id}: {problems[0]}")
    write(data, path, compact=True)
    p.add(None, path)
    log.info("added %s %s (%s)", kind, entry_id, p.rel(path))
    if image:
        add_reference(p, entry_id, image, label=label)
    return entry_id


def _references(doc: Any) -> dict[str, str] | list[str]:
    """The entry's top-level references: a map (label -> file), else a list of files."""
    refs = doc.data.get("references")
    refs = {} if refs is None else [refs] if isinstance(refs, str) else refs  # none: a map
    values = refs.values() if isinstance(refs, dict) else refs
    if not all(isinstance(v, str) for v in values):
        raise OlfError(f"{doc.data.get('id')}: references has nested groups; edit the YAML")
    return refs


def _write_references(doc: Any, refs: dict[str, str] | list[str]) -> None:
    """Write ``references`` as a block map or one flow list; an empty one removes the key."""
    lines = _lines(doc.path)
    value: str | list[str] | None = None
    if isinstance(refs, dict) and refs:
        value = [f"  {_scalar(k)}: {_scalar(v)}\n" for k, v in refs.items()]
    elif refs:
        value = "[" + ", ".join(_scalar(v) for v in refs) + "]"
    _put(lines, 0, len(lines), "", "references", value)
    _save(doc.path, lines, lambda d: (d.get("references") or []) == (refs or []))
    doc.data = read(doc.path)


def add_reference(p: Project, entry_id: str, data: str, *, label: str | None = None) -> str:
    """Add a reference image next to the entry file: ``<label>.png`` (``-2``, ... when taken).

    A map gets the label as its key; a list gets the file at its end.

    Returns:
        The new file name, as written in the entry file.
    """
    doc = _entry(p, entry_id, REFERENCE_KINDS)
    refs = _references(doc)
    image = decode_image(data)
    base, folder = slug(label or "") or "ref", doc.path.parent
    names = set(refs) | set(refs.values()) if isinstance(refs, dict) else set(refs)
    stem = next(
        s
        for s in (base if n == 1 else f"{base}-{n}" for n in range(1, 1000))
        if s not in names and f"{s}.png" not in names and not (folder / f"{s}.png").exists()
    )
    name = f"{stem}.png"
    _save_image(image, p.inside(folder / name))
    _write_references(doc, {**refs, stem: name} if isinstance(refs, dict) else [*refs, name])
    log.info("%s: added reference %s (%dx%d)", entry_id, name, *image.size)
    return name


def _reference_file(p: Project, doc: Any, entry_id: str, ref: str) -> Path:
    refs = _references(doc)
    if ref not in (refs.values() if isinstance(refs, dict) else refs):
        raise OlfError(f"{entry_id} has no reference {ref!r}")
    if ref.startswith("asset/"):
        raise OlfError(f"{ref} is a locked asset, not a file of this entry")
    return p.inside(doc.path.parent / ref)


def replace_reference(p: Project, entry_id: str, ref: str, data: str) -> str:
    """Replace a reference image in place: the file name stays, so the entry file does not change.

    Returns:
        The project-relative path of the file.
    """
    doc = _entry(p, entry_id, REFERENCE_KINDS)
    target = _reference_file(p, doc, entry_id, ref)
    _save_image(decode_image(data), target)
    p.forget(target)  # the cached (or host) digest is the old image's
    p.drop_from_lock(p.rel(target))  # the old image is gone: its lock entry would be an error
    log.info("%s: replaced reference %s", entry_id, ref)
    return p.rel(target)


def remove_reference(p: Project, entry_id: str, ref: str) -> str:
    """Take a reference out of the entry and delete its file (with its lock entry).

    Returns:
        The project-relative path of the removed file.
    """
    doc = _entry(p, entry_id, REFERENCE_KINDS)
    target = _reference_file(p, doc, entry_id, ref)
    refs = _references(doc)
    _write_references(
        doc,
        {k: v for k, v in refs.items() if v != ref}
        if isinstance(refs, dict)
        else [v for v in refs if v != ref],
    )
    target.unlink(missing_ok=True)
    p.forget(target)
    p.drop_from_lock(p.rel(target))
    log.info("%s: removed reference %s", entry_id, ref)
    return p.rel(target)


def set_reference(
    p: Project,
    entry_id: str,
    *,
    data: str | None = None,
    ref: str | None = None,
    label: str | None = None,
    remove: bool = False,
) -> str:
    """One reference edit, as ``POST /olf/reference`` sends it (the daemon and hosts share it).

    ``data`` adds an image (named by ``label``), ``data`` and ``ref`` replace that file, and
    ``ref`` with ``remove`` takes it out.

    Returns:
        The new file name (add), or the project-relative path of the file (replace, remove).
    """
    if remove and ref:
        return remove_reference(p, entry_id, ref)
    if not data:
        raise OlfError("send an image (data), or a reference to remove (ref and remove)")
    if ref:
        return replace_reference(p, entry_id, ref, data)
    return add_reference(p, entry_id, data, label=label)


def set_variant(p: Project, loc_id: str, name: str, *, remove: bool = False) -> list[str]:
    """Add a variant to a location, or remove one that no scene picks.

    Returns:
        The location's variants after the edit.

    Raises:
        OlfError: The name is not a new slug, or (remove) it is missing or a scene uses it.
    """
    doc = _entry(p, loc_id, ("location",))
    variants = [str(v) for v in doc.data.get("variants") or []]
    if remove:
        if name not in variants:
            raise OlfError(f"{loc_id} has no variant {name!r}")
        if used := [
            k
            for k, d in p.of_kind("scene").items()
            if d.data.get("location") == loc_id and d.data.get("variant") == name
        ]:
            raise OlfError(f"scene {used[0]} uses the variant {name!r}; change the scene first")
        variants.remove(name)
    elif not SLUG.fullmatch(str(name or "")) or name in variants:
        raise OlfError(
            f"a variant is a new name of lowercase letters, digits and dashes, not {name!r}"
        )
    else:
        variants.append(name)
    lines = _lines(doc.path)
    _put(
        lines, 0, len(lines), "", "variants", "[" + ", ".join(variants) + "]" if variants else None
    )
    _save(doc.path, lines, lambda d: [str(v) for v in d.get("variants") or []] == variants)
    doc.data = read(doc.path)
    log.info("%s: %s variant %s", loc_id, "removed" if remove else "added", name)
    return variants


# Edit YAML (COREPRODUC-683): any field of a bible entry, for a hosted show too (it has no folder).
SOURCE_KINDS = ("style", *TEXT_KINDS, "camerawork")


def read_source(p: Project, entry_id: str) -> dict[str, str]:
    """Return a bible entry's YAML file as written: ``{file, text}`` (comments included)."""
    path = p.inside(_entry(p, entry_id, SOURCE_KINDS).path)  # a link out of the show is refused
    return {"file": p.rel(path), "text": path.read_text(encoding="utf-8")}


def write_source(p: Project, entry_id: str, text: str) -> str:
    """Save a bible entry's YAML file as a person wrote it, if the show stays as valid as before.

    The file must parse, keep its ``id`` (rename with ``set_entry``), and add no validation error
    to the show; else the old text stays and nothing is saved. Limit: ``validate`` resolves shots
    only in a show with no errors, so in a show that already has one, an edit that breaks a shot
    is not caught (COREPRODUC-686).

    Returns:
        The project-relative path of the file.

    Raises:
        OlfError: The YAML does not parse, the id changed, or the edit adds errors (the first 3).
    """
    from ruamel.yaml import YAML

    doc = _entry(p, entry_id, SOURCE_KINDS)
    p.inside(doc.path)  # a link out of the show is refused
    old, rel = doc.path.read_text(encoding="utf-8"), p.rel(doc.path)
    try:
        data = YAML(typ="safe", pure=True).load(text)
    except Exception as exc:  # noqa: BLE001 - any parse error is the person's to fix
        raise OlfError(f"{rel}: the YAML does not parse ({exc}); nothing was saved") from exc
    if not isinstance(data, dict) or str(data.get("id") or "") != str(doc.data.get("id") or ""):
        raise OlfError(
            f"{rel}: keep `id: {doc.data.get('id')}` (rename with Edit); nothing was saved"
        )

    def errors(q: Project) -> set[str]:
        return {f"{i.where}: {i.message}" for i in validate(q) if i.level == "error"}

    before = errors(p)
    if p.kind(entry_id) in ("voice", "character"):  # old clips hashed voices (COREPRODUC-796)
        upgrade_video_hashes(p)
    doc.path.write_text(text, encoding="utf-8")
    try:
        new = sorted(errors(load(p.root, hashes=p.known)) - before)
    except Exception:
        doc.path.write_text(old, encoding="utf-8")
        raise
    if new:
        doc.path.write_text(old, encoding="utf-8")
        raise OlfError(
            f"{rel}: the edit adds {len(new)} error(s); nothing was saved: " + "; ".join(new[:3])
        )
    doc.data = read(doc.path)
    log.info("%s: saved its YAML by hand (%d bytes)", entry_id, len(text.encode()))
    return rel


def add_storyboard(p: Project, shot_id: str, data: str, notes: dict[str, str] | None = None) -> str:
    """Save a shot's 3D pill frame and name it in ``control.storyboard``.

    The Studio renders the frame with three.js (``apps/studio/lib/pillframe.ts``): a clay set and
    the shot's camera, a human figure where each pill stands, then a striped pin in place of each
    figure, the previs method of github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5
    (MIT). A keyframe render sends the frame as its last reference, and ``render.prompt`` says
    how to read it. Before, no pill frame reached a model, and over-the-shoulder keyframes drew
    a second copy of the near character (COREPRODUC-671 and 673; the gap was COREPRODUC-569).

    Args:
        p: The loaded project.
        shot_id: The shot.
        data: The frame as base64 PNG (a ``data:`` URL is fine).
        notes: Text chunks kept in the PNG, such as the scene lab try it came from.

    Returns:
        The frame's asset ID. The file is ``storyboards/<shot>.png``, locked with the show's
        license; a new frame replaces it, so the shot's keyframes become stale.

    Raises:
        OlfError: The shot is missing, or ``data`` is not an image.
    """
    from PIL.PngImagePlugin import PngInfo

    from vinci_olf.render import take_license

    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    license_ = take_license(p)  # no license: stop here, or `asset/<digest>` has no lock row
    image = decode_image(data)
    target = p.inside(p.root / "storyboards" / f"{shot_id}.png")
    if target.is_file():  # the old frame goes with its lock entry
        p.drop_from_lock(p.rel(target))
    named = PngInfo()  # two shots with the same frame get two assets: a redraw of one never
    named.add_text("olf-shot", shot_id)  # drops the lock row of the other
    for key, value in (notes or {}).items():  # where the frame came from (COREPRODUC-720)
        named.add_text(key, value)
    _save_image(image, target, pnginfo=named)
    asset = _set_control(p, doc, shot_id, "storyboard", target, "image/png", license_)
    log.info("shot %s: storyboard %s (%dx%d)", shot_id, p.rel(target), *image.size)
    return asset


def add_reference_video(p: Project, shot_id: str, data: str, *, raw: bool = False) -> str:
    """Save a shot's reference video and name it in ``control.reference_video``.

    The Studio records the scene lab's pin video of the try a shot uses (COREPRODUC-732): the
    grey set and the striped pins playing the shot's move. A ``render: reference`` video sends
    it, so the model follows its camera path and timing (the pin video of
    github.com/cbunseng/seedance-blockout-editor-private, Apache-2.0).

    Args:
        p: The loaded project.
        shot_id: The shot.
        data: The clip as base64 (a ``data:`` URL is fine): MP4 or WebM, or with ``raw`` a raw
            H.264 stream (WebCodecs frames, played at 24 fps).
        raw: ``data`` is a raw H.264 stream.

    Returns:
        The clip's asset ID. The file is ``storyboards/<shot>.mp4`` (H.264, 24 fps, no sound),
        locked with the show's license; a new clip replaces it, so the shot's videos go stale.

    Raises:
        OlfError: The shot is missing, or ``data`` is not a video of 2 to 30 s.
    """
    from vinci_media.camera import reference_clip
    from vinci_media.ops import MediaError

    from vinci_olf.render import take_license

    doc = p.docs.get(shot_id)
    if doc is None or p.kind(shot_id) != "shot":
        raise OlfError(f"{shot_id}: no such shot")
    license_ = take_license(p)
    raw_data = str(data or "").split(",", 1)[-1] if str(data).startswith("data:") else str(data)
    try:
        blob = base64.b64decode(raw_data, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise OlfError("the reference video is not base64 data") from exc
    if not blob or len(blob) > MAX_CLIP:
        raise OlfError(f"a reference video must be 1 byte to {MAX_CLIP // (1024 * 1024)} MB")
    target = p.inside(p.root / "storyboards" / f"{shot_id}.mp4")
    with tempfile.TemporaryDirectory() as tmp:
        src, out = Path(tmp) / "clip.in", Path(tmp) / "clip.mp4"
        src.write_bytes(blob)
        try:
            seconds = reference_clip(src, out, raw=raw)
        except MediaError as exc:
            raise OlfError(f"the reference video does not play: {str(exc)[-200:]}") from exc
        if not 2 <= seconds <= 30:  # Seedance takes 2 to 30 s of reference video
            raise OlfError(f"a reference video must be 2 to 30 s long, not {seconds:.1f} s")
        if target.is_file():  # the old clip goes with its lock entry
            p.drop_from_lock(p.rel(target))
        with swapped(target) as draft:
            shutil.copyfile(out, draft)
    asset = _set_control(p, doc, shot_id, "reference_video", target, "video/mp4", license_)
    log.info("shot %s: reference video %s (%.2f s)", shot_id, p.rel(target), seconds)
    return asset


def _set_control(
    p: Project, doc: Any, shot_id: str, key: str, target: Path, mime: str, license_: Any
) -> str:
    """Lock a shot's new control file and name it in ``control.<key>`` (one line of the file)."""
    from vinci_olf.render import _lock_entry

    p.forget(target)  # a redraw: the cached (or host) digest is the old file's
    digest, rel = p.sha256(target), p.rel(target)
    p.add_to_lock({f"asset/{digest}": _lock_entry(rel, digest, mime, "generated", license_)})
    lines = _lines(doc.path)
    first, end, indent = shot_block(lines, shot_id)
    control = dict(_node(read(doc.path), shot_id).get("control") or {}) | {key: f"asset/{digest}"}
    flow = "{ " + ", ".join(f"{k}: {_flow(v)}" for k, v in control.items()) + " }"
    _put(lines, first, end, indent, "control", flow)
    _save(doc.path, lines, lambda d: _node(d, shot_id).get("control") == control)
    doc.data = _node(read(doc.path), shot_id)  # a resolve on this project sees the new file
    return f"asset/{digest}"

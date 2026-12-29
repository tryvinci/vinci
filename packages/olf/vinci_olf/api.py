"""JSON views of an OLF project for a UI (the Vinci Studio Shows page reads these).

Every file path in a view is relative to the project folder, so a server can serve it
with a check that it stays inside the project.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from pathlib import Path
from typing import Any

from vinci_olf import templates
from vinci_olf.layout import shot_plan, staging
from vinci_olf.project import ASSET_REF, LIBRARY, OlfError, Project, read
from vinci_olf.render import _staging, prompt, references
from vinci_olf.resolve import (
    awaits_keyframe,
    inputs_hash,
    origins,
    people,
    resolve,
    stale,
    take_frames,
)
from vinci_olf.validate import validate

log = logging.getLogger(__name__)

BIBLE = ("character", "location", "prop", "voice", "camerawork")
# Take kinds whose hash includes an entry of this kind (SPEC.md, Hash input, step 3).
IMPACT_KINDS = {
    "voice": ("audio",),  # a video never sends a voice (COREPRODUC-796)
    "style": ("keyframe", "video"),
    "camerawork": ("video",),
}


def library() -> list[dict[str, Any]]:
    """The camerawork library: each template as written, with its library ID
    (``anime/tu-to-eyes``) and ``version``. ``vinci_olf.author.add_template`` copies one into
    a show."""
    return [read(path) for path in sorted(LIBRARY.glob("*/*.yaml"))]


def sample_path() -> Path | None:
    """Return the tidewatch sample: in a source checkout, or in the wheel (``setup.py``)."""
    here = Path(__file__).resolve().parent
    places = (here.parent / "conformance" / "tidewatch", here / "tidewatch")
    return next((path for path in places if (path / "project.yaml").is_file()), None)


def lamp_oil_path() -> Path | None:
    """Return the Lamp Oil sample's text files: Scene 3 of episode 1, rendered (COREPRODUC-671).

    Its media are not in the repository. ``media.json`` lists each file (SHA-256, size, MIME
    type) with its public URL in Vinci's bucket; the hosted Studio links them
    (``studio_shows.open_sample``).
    """
    path = Path(__file__).resolve().parents[1] / "samples" / "lamp-oil"
    return path if (path / "media.json").is_file() else None


def file_of(p: Project, asset: str) -> str | None:
    """Return the project-relative file of an asset ID, or None."""
    digest = asset.removeprefix("asset/")
    if digest in p.files:
        return p.rel(p.files[digest])
    uri = str((p.lock.get(f"asset/{digest}") or {}).get("uri") or "")
    return uri if uri and "://" not in uri else None


def _files(
    p: Project, data: Any, base: Path, hashes: dict[str, str] | None = None
) -> dict[str, str]:
    """Map each asset reference in ``data`` (as written) to its project-relative file.

    ``hashes`` collects a short content hash per file, so a UI can tell when an image that
    keeps its name (a replaced sheet) changed.
    """
    out: dict[str, str] = {}

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)
        elif isinstance(value, str) and ASSET_REF.match(value):
            try:
                asset = str(p.asset_id(value, base))
                rel = file_of(p, asset)
            except OlfError:
                rel = None
            if rel:
                out[value] = rel
                if hashes is not None:
                    hashes[rel] = asset.removeprefix("asset/")[:12]

    walk(data)
    return out


def _uses(view: dict[str, Any]) -> set[str]:
    """Bible entries a resolved shot uses, also the ones of a voice from outside its picture."""
    used = {c["id"] for c in people(view)}
    used |= {c["voice"]["id"] for c in people(view) if isinstance(c.get("voice"), dict)}
    used |= {prop["id"] for prop in view.get("props") or []}
    if isinstance(view.get("location"), dict):
        used.add(view["location"]["id"])
    if isinstance(template := (view.get("camera") or {}).get("template"), dict):
        used.add(template["id"])
    return used


def _license(p: Project, ref: Any, base: Path) -> Any:
    """The lock-file license of an asset reference, or None before the engine locks it."""
    try:
        asset = p.asset_id(str(ref), base) if ref else None
    except OlfError:
        return None
    return (p.lock.get(str(asset).partition("#")[0]) or {}).get("license") if asset else None


def _map(value: Any) -> dict[str, Any]:
    """``value`` if it is a map, else empty: the schema reports the wrong shape."""
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> list[Any]:
    """``value`` if it is a list, else empty: the schema reports the wrong shape."""
    return value if isinstance(value, list) else []


def _scene_looks(p: Project, scene: dict[str, Any], episode_id: str) -> dict[str, Any]:
    """Each cast member's form and outfit for a whole scene (season, episode, scene levels)."""
    season, episode = p.season_of(episode_id), p.docs[episode_id]
    looks: dict[str, Any] = {}
    for cid in (c for c in _list(scene.get("characters")) if isinstance(c, str)):
        options = (p.docs[cid].data if cid in p.docs else {}) or {}
        row: dict[str, Any] = {}
        for field, key in (("forms", "form"), ("outfits", "outfit")):
            chosen = {
                **_map(season.data.get(field) if season else None),
                **_map(episode.data.get(field)),
                **_map(scene.get(field)),
            }
            row[key] = chosen.get(cid) or (
                "default" if "default" in _map(options.get(field)) else None
            )
        looks[cid] = row
    return looks


def summary(p: Project) -> dict[str, Any]:
    """Return the whole project as one JSON document: issues, bible, episodes, shots and takes."""
    from vinci_olf import films  # their own imports come back here
    from vinci_olf.cast import wants
    from vinci_olf.world import KINDS, faults, four_views, heard, uses

    found = validate(p)
    issues = [{"level": i.level, "where": i.where, "message": i.message} for i in found]
    # Wrong shapes in an invalid project can break a view in many ways; the issues list names
    # them. In a valid project, the same failure is an engine bug, so it raises.
    invalid = any(i["level"] == "error" for i in issues)
    cache: dict[str, dict[str, Any]] = {}
    usage: dict[str, list[str]] = defaultdict(list)  # a character: the shots that show them
    voices: dict[str, list[str]] = defaultdict(list)  # and the shots that only have their voice
    shots: dict[str, Any] = {}
    take_ids = sorted(p.of_kind("take"))
    for shot_id in sorted(p.of_kind("shot")):
        outside = heard(p, shot_id)
        for entry in sorted(outside):
            voices[entry].append(shot_id)
        try:
            view, error = resolve(p, shot_id), None
            cache[shot_id] = view
            for entry in sorted(_uses(view) - outside):
                usage[entry].append(shot_id)
        except Exception as exc:
            if not (invalid or isinstance(exc, OlfError)):
                raise
            view = p.docs[shot_id].data
            for entry in sorted(uses(p, shot_id)):  # who is in it does not need the picture
                usage[entry].append(shot_id)
            error = str(exc) if isinstance(exc, OlfError) else "fix the errors on the issues page"
        shots[shot_id] = {
            "id": shot_id,
            "scene": shot_id.rsplit("/", 1)[0],
            "error": error,
            "takes": [t for t in take_ids if t.rsplit("/", 1)[0] == shot_id],
            **{
                k: view.get(k)
                for k in ("title", "duration", "description", "camera", "select", "control")
            },
            "dialogue": view.get("dialogue"),
        }
        board = _map(_map(view).get("control")).get("storyboard")  # `control: x` is a schema error
        shots[shot_id]["storyboard"] = file_of(p, board) if isinstance(board, str) else None
        clip = _map(_map(view).get("control")).get("reference_video")  # the pin video (#732)
        shots[shot_id]["reference_video"] = file_of(p, clip) if isinstance(clip, str) else None
    try:  # pills for a shot with no picture yet
        plans = staging(p, cache)
    except Exception as exc:  # a layout off the schema (`slot: 7`) broke GET /olf/project (#530)
        if not invalid:
            raise
        log.warning("summary: no pills, a layout is off the schema: %r", exc)
        plans = {}
    for shot_id, plan in plans.items():
        shots[shot_id]["pills"] = plan
    takes: dict[str, Any] = {}
    for take_id in take_ids:
        data = p.docs[take_id].data
        try:
            is_stale = stale(p, take_id, cache)
        except Exception as exc:
            if not (invalid or isinstance(exc, OlfError)):
                raise
            is_stale = None
        takes[take_id] = data | {
            "stale": is_stale,
            "file": file_of(p, str(data.get("output") or "")),
        }
    forms_usage: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for view in cache.values():
        for char in view.get("characters") or []:
            if isinstance(char.get("form"), dict):
                forms_usage[char["id"]][char["form"]["name"]] += 1

    def impact(kind: str, shot_ids: list[str], data: dict[str, Any]) -> int:
        """Takes that go stale when this entry's render fields change."""
        kinds = IMPACT_KINDS.get(kind, ("keyframe", "video"))
        # A camerawork template changes keyframes too when it has keyframe words, or fills a
        # camera field that a keyframe keeps in its hash.
        still = data.get("keyframe") or {"framing", "angle", "lens"} & set(data.get("camera") or {})
        if kind == "camerawork" and still:
            kinds = ("keyframe", "video")
        return sum(takes[t]["kind"] in kinds for s in shot_ids for t in shots[s]["takes"])

    hashes: dict[str, str] = {}  # bible file -> short content hash (images that keep a name)

    def entry_row(key: str, kind: str, doc: Any, used: list[str]) -> dict[str, Any]:
        """One bible entry as the Studio reads it: its file, data, files and license, the shots
        that use it, and the number of takes that an edit makes stale."""
        data, base = doc.data, doc.path.parent
        main = data.get("sheet") or next(iter(_files(p, data.get("references"), base)), None)
        return {
            "id": key,
            "file": p.rel(doc.path),
            "data": data,
            "files": _files(p, data, base, hashes),
            "used_in": used,
            "impact": impact(kind, used, data),
            "license": _license(p, main, base),
        }

    bible: dict[str, list[dict[str, Any]]] = {kind: [] for kind in BIBLE}
    for key, doc in p.docs.items():
        if p.kind(key) in BIBLE:
            row = entry_row(key, p.kind(key), doc, usage.get(key, []))
            if p.kind(key) == "character":
                row["heard_in"] = voices.get(key, [])
                row["forms_usage"] = dict(forms_usage.get(key, {}))
                row["views"] = four_views(p, key)
            if p.kind(key) in KINDS:
                row["draw"] = wants(p, key)  # "new" or "again": the next step draws it
            bible[p.kind(key)].append(row)
    style = p.docs.get("style")
    seasons = [
        {
            "id": key,
            "title": doc.data.get("title"),
            "synopsis": doc.data.get("synopsis"),
            "episodes": [e for e in _list(doc.data.get("episodes")) if e in p.docs],
        }
        for key, doc in sorted(p.of_kind("season").items())
    ]
    episodes, same = [], films.table(p)
    for episode_id, doc in sorted(p.of_kind("episode").items()):
        listed = [s for s in _list(doc.data.get("scenes")) if isinstance(s, str) and s in p.docs]
        others = sorted(
            s for s in p.of_kind("scene") if s.startswith(episode_id + "/") and s not in listed
        )
        scenes = []
        for scene_id in listed + others:
            scene = p.docs[scene_id].data
            fields = {
                k: scene.get(k)
                for k in ("heading", "location", "variant", "mood", "characters", "script")
            }
            ids = sorted(s for s in shots if s.rsplit("/", 1)[0] == scene_id)
            looks = _scene_looks(p, scene, episode_id)
            scenes.append({"id": scene_id, **fields, "looks": looks, "shots": ids})
        meta = {k: doc.data.get(k) for k in ("title", "synopsis", "forms", "outfits")}
        meta["file"] = p.rel(doc.path)
        season = p.season_of(episode_id)
        meta["season"] = season.data.get("id") if season else None
        meta |= {"frame": films.aspect_of(p, episode_id), "of": same.get(episode_id)}
        episodes.append({"id": episode_id, **meta, "scenes": scenes})
    return {
        "path": str(p.root),
        "spec": p.manifest.get("spec"),
        "show": p.manifest.get("show"),
        "title": p.manifest.get("title") or p.manifest.get("show"),
        **templates.words(p),  # ``template`` and ``levels``, when the show has its own words
        "frame": (p.manifest.get("defaults") or {}).get("aspect"),
        "license": p.manifest.get("license"),
        "issues": issues,
        # the ones that have a place in the show's world
        "faults": [row | {"used_in": usage.get(row["entry"], [])} for row in faults(p, found)],
        "style": None if style is None else entry_row("style", "style", style, sorted(cache)),
        "bible": bible,
        "seasons": seasons,
        "episodes": episodes,
        "shots": shots,
        "takes": takes,
        "hashes": hashes,
    }


def _number(take_id: str) -> int:
    """``e01/s01/sh010/kf12`` -> 12: the newest take of a kind has the largest number."""
    tail = take_id.rsplit("/", 1)[-1]
    return int("".join(ch for ch in tail if ch.isdigit()) or 0)


def show_card(p: Project) -> dict[str, Any]:
    """The facts of a show's card on the Studio's open screen (one card at every level).

    It reads the loaded files only: no resolve, no hash. An episode counts as ``approved`` when
    the newest picture take (a video, else a keyframe; not rejected) of each of its shots is
    approved, ``unapproved`` when one waits for approval, and ``empty`` with no takes at all.

    A film with other formats and versions (``films``) counts one time, with the state of all.

    Returns:
        ``seasons``, ``episodes`` and ``shots`` counts; ``still``: the file of the first approved
        keyframe of the first episode, in story order, else its first picture that is not rejected
        (``None``: the card shows a placeholder);
        ``steps``: the state of each episode in story order; ``numbers``: the number of each shot
        in its episode, as the Studio counts them (**Shot 03**). With words of its own
        (``templates``) also ``template`` and ``levels``, and ``homes``: the name of each episode
        that has no code (``First rain``, ``First rain · Tall``, ``E01 · Tall``), and in a movie of
        each scene (``Scene 4``). A movie has a step for each scene, and their number in ``scenes``.
    """
    from vinci_olf import films  # its own imports come back here

    listed = [e for s in sorted(p.of_kind("season")) for e in _list(p.docs[s].data.get("episodes"))]
    order = [e for e in dict.fromkeys(listed) if p.kind(e) == "episode" and e in p.docs]
    episodes = order + sorted(e for e in p.of_kind("episode") if e not in order)
    given, homes, same = templates.words(p), {}, films.table(p)
    first_ones = [e for e in episodes if e not in same]
    movie = given.get("template") == "movie" and len(first_ones) == 1  # one film: its scenes
    takes: dict[str, list[tuple[str, dict[str, Any]]]] = {}  # shot -> its takes, newest first
    for take_id in sorted(p.of_kind("take"), key=_number, reverse=True):
        takes.setdefault(take_id.rsplit("/", 1)[0], []).append((take_id, p.docs[take_id].data))
    shots: dict[str, list[str]] = {}  # scene -> its shots
    for shot_id in sorted(p.of_kind("shot")):
        shots.setdefault(shot_id.rsplit("/", 1)[0], []).append(shot_id)
    still, spare, steps = None, None, []
    parts: dict[str, list[str]] = {e: [] for e in first_ones}  # film -> the states of its shots

    def card(take: dict[str, Any]) -> str | None:
        rel = file_of(p, str(take.get("output") or ""))
        return rel if rel and (p.root / rel).is_file() else None  # never a 404 card

    numbers: dict[str, int] = {}
    for episode in episodes:
        scenes = [s for s in _list(p.docs[episode].data.get("scenes")) if isinstance(s, str)]
        loose = (s for s in p.of_kind("scene") if s.startswith(f"{episode}/") and s not in scenes)
        scenes += sorted(loose)
        film, kind = same.get(episode, episode), films.variant(p, episode)
        if given and not templates.coded(given):
            title = str(p.docs[episode].data.get("title") or "")
            name = "" if movie else title or templates.usual_title(given, episode)
            homes[episode] = " · ".join(filter(None, (name, kind)))
        elif kind:
            homes[episode] = f"{film.upper()} · {kind}"
        if movie and len(scenes) > 1:
            rows = enumerate(scenes, 1)
            homes |= {one: " · ".join(filter(None, (kind, f"Scene {n}"))) for n, one in rows}
        states = []
        for shot in (s for scene in scenes for s in shots.get(scene, ())):
            own = [(t, d) for t, d in takes.get(shot, ()) if d.get("status") != "rejected"]
            kinds = [[d for _, d in own if d.get("kind") == kind] for kind in ("video", "keyframe")]
            picture = kinds[0] or kinds[1]  # the newest video, else the newest keyframe
            if not picture:
                states.append("empty")
            else:
                ok = picture[0].get("status") == "approved"
                states.append("approved" if ok else "unapproved")
            if still is None and episode == episodes[0]:
                picked = _map(p.docs[shot].data.get("select")).get("keyframe")
                approved = [
                    t
                    for t, d in own
                    if d.get("kind") == "keyframe" and d.get("status") == "approved"
                ]
                first = approved[0] if approved else None
                take = next((t for t in approved if t.endswith(f"/{picked}")), first)
                if take:
                    still = card(p.docs[take].data)
                elif spare is None and kinds[1]:
                    spare = card(kinds[1][0])
            numbers[shot] = len(states)
        parts[film] += states
        if movie and film == episode:
            at = 0
            for size in (len(shots.get(scene, ())) for scene in scenes):
                steps.append(_step(states[at : at + size]))
                at += size
            given |= {"scenes": len(scenes)}
    return {
        "seasons": len(p.of_kind("season")),
        "episodes": len(first_ones),
        "shots": sum(shot.split("/")[0] not in same for shot in numbers),
        "still": still or spare,
        "steps": steps if movie else [_step(rows) for rows in parts.values()],
        "numbers": numbers,
        **given,
        **({"homes": homes} if homes else {}),
    }


def _step(states: list[str]) -> str:
    """The state of an episode or a scene from the ones of its shots."""
    done = bool(states) and "empty" not in states
    return "unapproved" if "unapproved" in states else "approved" if done else "empty"


def shot_detail(p: Project, shot_id: str) -> dict[str, Any]:
    """Return what the engine will send for a shot: resolved view, hashes, prompts, references."""
    view = resolve(p, shot_id)
    picked = (view.get("select") or {}).get("keyframe")
    frames = take_frames(p, {"inputs": {"first_frame": f"{shot_id}/{picked}"}}) if picked else {}
    waits = awaits_keyframe(view, frames)
    refs = [{"asset": ref, "file": file_of(p, ref)} for ref in references(view)]
    return {
        "resolved": view,
        "origins": origins(p, shot_id),
        "hashes": {
            "keyframe": inputs_hash(view, "keyframe"),
            "video": None if waits else inputs_hash(view, "video", frames),
            "audio": inputs_hash(view, "audio"),
        },
        "prompts": {
            "keyframe": prompt(
                view, "keyframe", shot_plan(p, shot_id), staging=_staging(p, shot_id)
            ),
            "video": prompt(
                view,
                "video",
                shot_plan(p, shot_id),
                from_frame=bool((view.get("control") or {}).get("first_frame")),
                staging=_staging(p, shot_id),  # a reference render names the pins and shapes
            ),
        },
        "references": refs,
    }

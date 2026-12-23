"""What an agent proposes: for one clip of the cut a color grade (COREPRODUC-906) or a new take of
its shot with changed directions (``kind: take``, COREPRODUC-910, ``vinci_olf.retake``), or a
changed bible entry with new takes of each shot that uses it (``kind: entry``, COREPRODUC-912,
``vinci_olf.recast``).

A proposal is a field of a message in a review thread (``vinci_olf.threads``). It changes no cut:
the director accepts it with ``PATCH /olf/cut``. Its state is never stored: the cut, the take files,
the shot or the entry, and the runs of the renders say it.
"""

from __future__ import annotations

import re
from itertools import count
from pathlib import Path
from typing import Any

from vinci_olf.cut import revision_of
from vinci_olf.grade import clean_grade, read_grade
from vinci_olf.project import KINDS, find, parsed, seconds

# The directions that a proposed take can change. Not here: `duration` and `dialogue`, which the cut
# reads (a clip's length, the subtitles), so the film would change before the director takes the new
# take; and `template`, `canvas` and `render`, which choose how a shot is made.
MOVE = ("move", "direction", "amount", "ease", "hold_start", "hold_end", "center")
CAMERA = ("framing", "angle", "lens", *MOVE)
FIELDS = ("description", *CAMERA, "characters", "props")
CONFIRMING: set[tuple[str, str]] = set()  # (show, message) of each confirm that runs now
FOLDERS = {"char": "characters", "loc": "locations", "prop": "props"}  # bible/, by the ID's start
# The fields of a bible entry that can change: words that a render uses. A field inside has a dot.
ENTRY_FIELDS = re.compile(
    r"description|(forms|outfits)\.[a-z0-9-]+\.description|look\.[a-z0-9_-]+|negative"
)


def make(
    episode: str, rows: list[dict[str, Any]], index: int, output: str, offer: dict[str, Any]
) -> dict[str, Any]:
    """A proposal for clip ``index`` of an episode's cut ``rows``, as the thread file keeps it.

    ``offer`` is what it proposes: ``grade`` and ``before``, or the fields of ``kind: take``.

    A cut row has no ID. So the clip is named by its take, the take's file (``output``), and which
    play of that take it is (``nth`` ``of``), with its trim to tell two plays apart.
    """
    row = rows[index]
    plays = _plays(rows, row["take"])
    clip = {"index": index, "take": row["take"], "output": output}
    clip |= {"nth": plays.index(index) + 1, "of": len(plays)}
    clip |= dict(zip(("in", "out"), _trim(row), strict=True))
    seen = {"episode": episode, "clip": clip, "revision": revision_of(rows)}
    return seen | offer


def whole(row: dict[str, Any]) -> bool:
    """True when a proposal has every field in its type. The IDs become paths, so they must be IDs.

    Raises:
        KeyError, TypeError, OlfError: It does not (``threads._whole`` catches them).
    """
    if row.get("kind") == "entry":
        return _whole_entry(row)
    clip = row["clip"]
    return bool(
        re.fullmatch(KINDS["episode"], row["episode"])
        and re.fullmatch(KINDS["take"], clip["take"])
        and isinstance(clip["output"], str)
        and isinstance(row["revision"], str)
        and all(type(clip[key]) is int for key in ("index", "nth", "of"))
        and clip["index"] >= 0
        and 1 <= clip["nth"] <= clip["of"]
        and all(type(clip[key]) in (int, float) and clip[key] >= 0 for key in ("in", "out"))
        and (_whole_take(row) if "kind" in row else _whole_grade(row))
    )


def _whole_grade(row: dict[str, Any]) -> bool:
    same = all(clean_grade(row[key]) == row[key] for key in ("grade", "before"))
    return same and row["grade"] != row["before"]


def _whole_take(row: dict[str, Any]) -> bool:
    new, old = row["changes"], row["before"]
    return bool(
        row["kind"] == "take"
        and new
        and set(new) == set(old) <= set(FIELDS)
        and all(new[key] != old[key] for key in new)
        and row.get("new_keyframe", True) is True
    )


def _whole_entry(row: dict[str, Any]) -> bool:
    new, old = row["changes"], row["before"]
    kinds = (KINDS["character"], KINDS["location"], KINDS["prop"], "style")
    return bool(
        any(re.fullmatch(kind, row["entry"]) for kind in kinds)
        and new
        and set(new) == set(old)
        and all(ENTRY_FIELDS.fullmatch(key) and new[key] != old[key] for key in new)
        and all(isinstance(path, str) for path in row.get("pictures", []))
        and row["shots"]
        and all(re.fullmatch(KINDS["shot"], shot) for shot in row["shots"])
    )


def add_state(root: Path, messages: list[dict[str, Any]], engine: Any = None) -> None:
    """Put ``state``, ``at`` and ``current`` on each proposal of a thread's messages.

    ``state`` of a grade: ``open`` (the clip has the grade from before the proposal), ``in_film``
    (it has the proposed one) or ``stale`` (the clip or its take is gone or changed, or it has a
    third grade). A take has more of them, and ``new_take`` and ``why`` (``_take_state``).
    ``at``: the clip's place and the cut's revision now, for ``PATCH /olf/cut``; None when stale.
    ``current``: no newer proposal in this thread is for the same clip (a take: the same shot; an
    entry: the same entry). An entry has other fields in place of ``at`` (``_entry_state``).

    Reads the episode file, the take files and the shot's file only, each parsed again only when it
    changed. ``engine`` has the runs of the renders; without one, a render shows only when it ended.
    """
    newer = set()
    for message in reversed(messages):
        if not (row := message.get("proposal")):
            continue
        entry = row.get("kind") == "entry"
        clip = {} if entry else row["clip"]
        if "kind" in row:
            key = (row["kind"], row["entry"] if entry else clip["take"].rsplit("/", 1)[0], 0)
        else:
            key = (row["episode"], clip["take"], clip["nth"])
        row["current"] = key not in newer and not message.get("replaced_by")
        if row["current"]:
            newer.add(key)
        if entry:
            _entry_state(root, message["id"], row, engine)
            continue
        rows = _file(root / "episodes" / row["episode"] / "episode").get("cut")
        rows = rows if isinstance(rows, list) else []
        if "kind" in row:
            index = _take_state(root, message["id"], row, rows, engine)
        else:
            index = _find(root, rows, clip)
            grade = read_grade(rows[index]) if index is not None else None
            same = {"in_film": row["grade"], "open": row["before"]}
            states = [name for name, value in same.items() if index is not None and value == grade]
            row["state"] = states[0] if states else "stale"
        fits = index is not None and row["state"] != "stale"
        row["at"] = {"clip": index, "revision": revision_of(rows)} if fits else None


def _take_state(
    root: Path, message: str, row: dict[str, Any], rows: list[Any], engine: Any
) -> int | None:
    """Put ``state``, ``new_take`` and ``why`` on a proposed take. Returns its clip's place now.

    - ``open``: the shot still has the directions that the proposal saw.
    - ``rendering``: the director confirmed the price. ``why`` when the render waits for something,
      and ``run`` (its ID) when that is an approval on the Cost page.
    - ``ready``: ``new_take`` is there, and the clip plays the old take.
    - ``in_film``: the clip plays ``new_take``.
    - ``failed``: no take was made (``why``). The director can confirm again.
    - ``stale``: the clip or its take is gone, or the shot has other directions now.

    The new take is the one whose file names the message (``extensions.x-vinci.proposal``): only
    the render of this proposal writes that.
    """
    clip = row["clip"]
    shot, _, name = clip["take"].rpartition("/")
    kind = re.sub(r"\d+$", "", name)
    row["new_take"] = new = _made(root, shot, kind, message)
    index, why = _find(root, rows, clip, new), ""
    if new:
        plays = rows[index]["take"] if index is not None else ""
        state = "stale" if index is None else "in_film" if plays == new else "ready"
    elif (str(root), message) in CONFIRMING:
        state = "rendering"
    else:
        run = attempts(root, message, engine)[1]
        state, why = _run_state(run, engine)
        if run and run["state"] == "awaiting_approval":
            row["run"] = run["id"]
        if state != "rendering":
            now = stated(_shot(root, shot), row["changes"])
            state = "stale" if index is None or now != row["before"] else state
    row["state"], row["why"] = state, why if state in ("rendering", "failed") else ""
    return index


def _entry_state(root: Path, message: str, row: dict[str, Any], engine: Any) -> None:
    """Put ``state``, ``why``, ``renders``, ``clips`` and ``revisions`` on a proposed bible entry.

    ``renders`` has a row for each shot that the director confirmed, in the order of the renders:
    ``shot``, ``state``, ``new_take``, ``clips`` (how many clips of the cut show the shot),
    ``clip`` (the place of the first one), ``old`` (the take that it plays, or played before **Use
    in film**), ``why``, and ``run`` when it waits on the Cost page. A shot is ``waiting`` (its
    render comes later), ``rendering``, ``ready`` (its clips play another take), ``in_film`` (they
    all play the new one, or no clip shows the shot) or ``failed``. ``clips``: for each shot of the
    proposal, how many clips show it. ``revisions``: the cut of each episode now.

    ``state`` of the whole, the first that fits:

    - ``rendering``: at least one render is not at its end.
    - ``stale``: the entry has a third text now: not the one from before, nor the proposed one.
      Not when each new take is in the film: then there is nothing left to decide.
    - ``ready``: a new take can go in the film. ``failed``: a shot has no new take.
    - ``in_film``: nothing is left to do. ``open``: the director did not confirm yet.
    """
    _, runs, held = tried(root, message, engine)
    busy = (str(root), message) in CONFIRMING
    renders: list[dict[str, Any]] = []
    cuts: dict[str, list[Any]] = {}
    row["clips"] = {}
    # Without the runs (another process), a take that names the message says what was made.
    for shot in dict.fromkeys([*(step for step in runs if "/" in step), *row["shots"]]):
        new = _made(root, shot, "v", message) or _made(root, shot, "kf", message)
        episode = shot.split("/", 1)[0]
        if episode not in cuts:
            rows = _file(root / "episodes" / episode / "episode").get("cut")
            cuts[episode] = rows if isinstance(rows, list) else []
        places = shot_plays(cuts[episode], new or shot)
        plays = [str(cuts[episode][n]["take"]) for n in places]
        row["clips"][shot] = len(plays)
        if not new and shot not in runs:
            continue
        was = ((runs.get(shot) or {}).get("olf") or {}).get("was") or []
        one = {"shot": shot, "new_take": new, "why": "", "clips": len(plays)}
        one["clip"] = places[0] if places else None
        one["old"] = next((take for take in [*plays, *was] if take != new), None)
        if new:
            one["state"] = "in_film" if all(take == new for take in plays) else "ready"
        elif (run := runs[shot]) is None:
            one["state"] = "waiting" if busy else "failed"
            one["why"] = "" if busy else held.get(shot) or "Vinci stopped before this shot."
        else:
            one["state"], one["why"] = _run_state(run, engine)
            if one["state"] == "open":  # its take was deleted
                continue
            if run["state"] == "awaiting_approval":
                one["run"] = run["id"]
        renders.append(one)
    waits = [run for step, run in runs.items() if run and run["state"] == "awaiting_approval"]
    states = {one["state"] for one in renders}
    now = entry_says(_entry(root, row["entry"]), row["changes"])
    if busy or waits or "rendering" in states:
        state = "rendering"
    elif now not in (row["before"], row["changes"]) and states != {"in_film"}:
        state = "stale"
    else:
        order = ("ready", "failed", "in_film")
        state = next((name for name in order if name in states), "open")
    row["state"], row["renders"], row["why"] = state, renders, ""
    if waits:  # a reference picture or a shot
        row["why"], row["run"] = _run_state(waits[0], engine)[1], waits[0]["id"]
    row["revisions"] = {episode: revision_of(rows) for episode, rows in cuts.items()}


def shot_plays(rows: list[Any], take: str) -> list[int]:
    """The places in a cut whose clip shows the shot of ``take`` with a take of the same kind, or
    with any picture when ``take`` is a shot's ID."""
    parts = take.split("/")
    shot = "/".join(parts[:3])
    kind = re.sub(r"\d+$", "", parts[3]) if len(parts) > 3 else "(kf|v)"
    same = re.compile(rf"{re.escape(shot)}/{kind}\d+")
    ours = (n for n, row in enumerate(rows) if isinstance(row, dict))
    return [n for n in ours if same.fullmatch(str(rows[n].get("take") or ""))]


def tried(
    root: Path, message: str, engine: Any
) -> tuple[int, dict[str, dict[str, Any] | None], dict[str, str]]:
    """What the confirms of a proposed entry started.

    A confirm is a list of steps, in order: the entry's pictures, then the shots. Its first run
    holds that list (``steps``), so it is also there after a restart.

    Returns:
        The number of the next confirm; the last run of each step (None: it has none); and why a
        step has none, when Vinci knows it.
    """
    runs: dict[str, dict[str, Any] | None] = {}
    held: dict[str, str] = {}

    def run_of(n: int, place: int) -> dict[str, Any] | None:
        run_id = engine._stable_run_id(entry_operation(root, message, n, place))
        found: dict[str, Any] | None = engine.store.get_run(run_id)
        return found

    for n in count(1):
        first = run_of(n, 0) if engine else None
        if first is None:
            return n, runs, held
        ours = entry_job(first)
        for place, step in enumerate(ours["steps"]):
            runs[step] = run_of(n, place) if place else first
            held[step] = (ours.get("held") or {}).get(step, "")
    raise AssertionError("unreachable")


def entry_operation(root: Path, message: str, n: int, place: int) -> str:
    """The operation ID of one step of a confirm, as in ``attempts``."""
    return f"olf-recast:{root}:{message}:{n}:{place}"


def entry_job(run: dict[str, Any]) -> dict[str, Any]:
    """What a run of a proposed entry holds about its confirm (``vinci_olf.recast.confirm``)."""
    found: dict[str, Any] = (run["olf"].get("job") or run["olf"])["retake"]
    return found


def attempts(root: Path, message: str, engine: Any) -> tuple[str, dict[str, Any] | None]:
    """The operation ID of the next render of a proposal, and the run of its last one.

    The ID names the show, the message and the attempt, and the runtime makes the run's ID from it.
    So one attempt is one run, also after a restart, and nothing about it is in the thread.
    """
    last = None
    for n in count(1):
        operation = f"olf-retake:{root}:{message}:{n}"
        run = engine.store.get_run(engine._stable_run_id(operation)) if engine else None
        if run is None:
            return operation, last
        last = run
    raise AssertionError("unreachable")


def _run_state(run: dict[str, Any] | None, engine: Any) -> tuple[str, str]:
    """How the last render of a proposal stands while its take is not there: ``(state, why)``."""
    state = (run or {}).get("state")
    if run is None or (state == "completed" and run["olf"].get("recorded")):  # its take was deleted
        return "open", ""
    if state == "awaiting_approval":
        return "rendering", "It is over a spend limit: approve or cancel it on the Cost page."
    if state == "completed":
        return "rendering", "The render is done. Its take comes in when the show loads again."
    if run["id"] in engine.executing:
        return "rendering", ""
    if state == "cancelled":
        return "failed", "You cancelled the render."
    if state != "failed":  # queued or running, and no thread of this daemon has it
        return "failed", "Vinci stopped during the render. The provider can still charge for it."
    error = run.get("error")
    text = error.get("message") if isinstance(error, dict) else error
    return "failed", str(text or "The render failed.")[:300]


def stated(shot: dict[str, Any], keys: Any) -> dict[str, Any]:
    """What a shot's file itself says for these ``FIELDS``; None: it says nothing."""
    camera = shot.get("camera")
    camera = camera if isinstance(camera, dict) else {}
    return {key: (camera if key in CAMERA else shot).get(key) for key in keys}


def entry_says(data: Any, keys: Any) -> dict[str, Any]:
    """What a bible entry's file says for these fields (``ENTRY_FIELDS``, or the place of a
    reference picture as ``references.0``); None: it says nothing."""
    found = {}
    for key in keys:
        value = data
        for step in key.split("."):
            if isinstance(value, list) and step.isdigit() and int(step) < len(value):
                value = value[int(step)]
            else:
                value = value.get(step) if isinstance(value, dict) else None
        found[key] = value
    return found


def _entry(root: Path, entry: str) -> dict[str, Any]:
    """A bible entry as its file has it (``project.load`` finds it in the same places)."""
    if entry == "style":
        return _file(root / "bible" / "style")
    kind, _, slug = entry.rpartition(":")[2].partition("/")
    home = root / "bible" / FOLDERS[kind]
    first = _file(home / slug / slug)
    if first.get("id") == entry:
        return first
    others = (_file(folder / folder.name) for folder in home.glob("*") if folder.is_dir())
    return next((data for data in others if data.get("id") == entry), {})


def _shot(root: Path, shot: str) -> dict[str, Any]:
    """A shot as its file has it: in its scene's file, or in a file of its own."""
    episode, scene, name = shot.split("/")
    folder = root / "episodes" / episode / "scenes"
    inline = _file(folder / scene).get("shots")
    rows = [row for row in (inline if isinstance(inline, list) else []) if isinstance(row, dict)]
    return next((row for row in rows if row.get("id") == shot), _file(folder / scene / name))


def _made(root: Path, shot: str, kind: str, message: str) -> str | None:
    """The take of a shot that the render of this proposal made, by its kind (``kf``, ``v``)."""
    paths = sorted((root / "takes" / shot).glob(f"{kind}*.yaml"))
    found = (path.stem for path in paths if _made_for(path.with_suffix("")) == message)
    return next((f"{shot}/{name}" for name in found), None)


def _made_for(stem: Path) -> Any:
    """The message whose proposal a take was rendered for, or None."""
    extensions = _file(stem).get("extensions")
    ours = extensions.get("x-vinci") if isinstance(extensions, dict) else None
    return ours.get("proposal") if isinstance(ours, dict) else None


def _find(root: Path, rows: list[Any], clip: dict[str, Any], new: str | None = None) -> int | None:
    """Where the clip of a proposal is in the cut now, or None when that is not sure.

    ``new``: the take that the proposal made; the clip can play it in place of its own.
    """
    plays = sorted(_plays(rows, clip["take"]) + (_plays(rows, new) if new else []))
    if len(plays) != clip["of"]:
        return None
    index = plays[clip["nth"] - 1]
    if (
        rows[index]["take"] == clip["take"]
        and _file(root / "takes" / clip["take"]).get("output") != clip["output"]
    ):
        return None
    # One play keeps its proposal after a new trim. Two plays can change places: the trim tells.
    return index if clip["of"] == 1 or _trim(rows[index]) == _trim(clip) else None


def _plays(rows: list[Any], take: str) -> list[int]:
    return [n for n, row in enumerate(rows) if isinstance(row, dict) and row.get("take") == take]


def _trim(row: dict[str, Any]) -> tuple[float, float]:
    """The trim of a cut row in seconds; 0 is no trim."""
    return seconds(row.get("in")), seconds(row.get("out"))


def _file(stem: Path) -> dict[str, Any]:
    """A show file at its place in the layout (SPEC.md); {} when it is missing or damaged."""
    try:
        path = find(stem)
        data = parsed(path) if path else None
    except Exception:  # noqa: BLE001 - a damaged file is an issue on the issues page
        return {}
    return data if isinstance(data, dict) else {}

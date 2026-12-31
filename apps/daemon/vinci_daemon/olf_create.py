"""An agent of a talk makes something that is no shot of the show (``vinci.olf_create``): what the
pages Image, Video, Speak and Upscale of the Studio make, and each skill (COREPRODUC-1089).

It is a step of the talk like the others (``olf_steps``): the director sees one card with the price,
and the press makes it. What costs nothing, or fits in the budget of the show, starts at once. The
run is a normal run of the engine, so its result is in the library too. It comes into the talk as
files of the message that ends the step, and the agent can look at them.
"""

from __future__ import annotations

import io
import logging
import mimetypes
import threading
import time
from pathlib import Path
from typing import Any, BinaryIO

from vinci_mcp import olf_tools

from vinci_daemon import olf_agents as agents
from vinci_daemon import olf_alone, olf_steps, olf_team

log = logging.getLogger("vinci.olf.create")
SKILLS = {
    "picture": "@tryvinci/image-generate",
    "video": "@tryvinci/video-generate",
    "voice": "@tryvinci/tts",
    "upscale": "@tryvinci/image-upscale",
}
_FROM = {"picture": "i2i", "video": "i2v"}  # what a model must do that starts from a picture
_PICTURE = (  # where the models of the providers look for it, as the Video page sends it
    *("image", "media", "image_urls"),
    *("first_frame_url", "start_image_url", "last_frame_url", "tail_image_url"),
)
ENDED = ("completed", "failed", "cancelled")
LOOK = 1.0  # seconds between two looks at a run
RUNS = "runs.json"  # a run that was paid is never started again, also after a restart
MOST_FILES = 6  # in one message (vinci_olf.attachments.MAX_FILES)


def call(args: dict[str, Any]) -> dict[str, Any]:
    """Run ``vinci.olf_create`` for the agent of a thread.

    Raises:
        OlfError: What the agent has to change.
    """
    from vinci_olf import OlfError, load, steps

    me = olf_team.CALLER.get()
    if me is None:
        raise OlfError("vinci.olf_create works only for an agent that answers in a thread")
    kind = str(args.get("kind") or "")
    skill = SKILLS.get(kind) or str(args.get("skill") or "")
    if not skill:
        raise OlfError(f"kind must be one of {', '.join(SKILLS)}, or give skill (vinci.olf_app)")
    show = load(Path(me.root))
    inputs = dict(args["inputs"]) if isinstance(args.get("inputs"), dict) else {}
    named = {"prompt": "prompt", "aspect": "aspect_ratio", "seconds": "duration"}
    inputs |= {to: args[key] for key, to in named.items() if args.get(key) not in (None, "")}
    refs = args.get("from") if isinstance(args.get("from"), list) else []
    inputs |= _media([_asset(me, show, str(one)) for one in refs or []], kind)
    row: dict[str, Any] = {"kind": "run", "skill": skill, "inputs": inputs, "makes": kind or "file"}
    row["name"] = " ".join(str(args.get("name") or "").split())[:80] or skill.rpartition("/")[2]
    row["model"] = _model(me.engine, row, str(args.get("model") or ""))
    costs = price(me.engine, row)
    by = {"role": "agent", "name": olf_steps.AGENT_CLIS[me.agent].label}
    said = {"text": args.get("text"), "by": by, "thread": me.thread, "reopen": False}
    message = steps.create(show, row=row, **said)["message"]["id"]
    out = {"message": message, "price": costs["total"], "models": costs["models"]}
    if not costs["total"] or olf_steps.spend(me.home, me.root, costs["total"]):
        start(olf_steps.seat_of(me), message, row, costs["total"], bool(costs["total"]))
        return out | {"next": f"It is at work now. {olf_steps.WAITS}"}
    if olf_alone.on(me):
        olf_alone.GOES_ON.set(True)
        return out | {"next": f"The budget is too small, so it waits. {olf_alone.STUCK}"}
    return out | {"next": f"The director sees it with its price, and decides. {olf_steps.WAITS}"}


def _model(engine: Any, row: dict[str, Any], name: str) -> str:
    """The ID of the connected model that the director named; "" with no name: the routing picks."""
    from vinci_olf import OlfError
    from vinci_olf.render import named_model

    if not name:
        return ""
    try:
        spec = _steps(engine, row) or engine.skills.get(row["skill"]).workflow
    except KeyError as exc:
        raise OlfError(f"there is no skill {row['skill']}") from exc
    able = next((node.capability.value for node in spec.nodes if node.capability), "")
    return named_model(engine, name, able)


def _steps(engine: Any, row: dict[str, Any]) -> Any:
    """The steps of a picture or a video that starts from a picture, or None: the skill's own.

    Bug fixed before release (first occurrence, found with a real agent, COREPRODUC-1089): these two
    skills have no place for a picture, so the cheapest model drew from the words alone.
    """
    able = _FROM.get(row["makes"])
    if able is None or "image" not in row["inputs"]:
        return None
    from vinci_protocol.models import Capability

    spec = engine.skills.get(row["skill"]).workflow
    (node,) = spec.nodes
    params = node.params | {key: f"{{{{inputs.{key}}}}}" for key in _PICTURE}
    node = node.model_copy(update={"capability": Capability(able), "params": params})
    return spec.model_copy(update={"id": f"{spec.id}-from-picture", "nodes": [node]})


def _asset(me: agents.Turn, show: Any, given: str) -> tuple[str, str]:
    """A picture, a video or a sound to start from, in the store of the engine: its ID and type.

    Args:
        given: A take, an entry with a picture, a file of a message (``asset/...``), or
            ``library/`` and an item.
    """
    from vinci_olf import OlfError
    from vinci_olf.api import file_of
    from vinci_olf.plan import attached
    from vinci_olf.project import first_picture

    if given.startswith("library/"):
        item = me.engine.get_library_item(given.partition("/")[2])
        if item is None:
            raise OlfError(f"there is no {given[:80]}")
        return str(item["asset_id"]), str(item.get("mime") or "")
    kind = ""
    if given.startswith("asset/"):
        row, path = attached(show.root, given)
        kind = str(row["type"])
    else:
        doc = show.docs.get(given)
        if doc is None:
            raise OlfError(f"from: {given[:60]} is no take, entry, file or library item")
        if show.kind(given) == "take":
            path = show.root / (file_of(show, str(doc.data.get("output") or "")) or "?")
        else:
            path = doc.path.parent / str(first_picture(given, doc.data) or "")
    if not path.is_file():
        raise OlfError(f"from: {given[:60]} has no file here")
    kind = kind or mimetypes.guess_type(path.name)[0] or ""
    stored = me.engine.ingest_bytes(path.read_bytes(), mime=kind, filename=path.name)
    return str(stored.id), kind


def _media(rows: list[tuple[str, str]], kind: str) -> dict[str, Any]:
    """The inputs of a run for what it starts from, as the pages of the Studio send them."""
    of = {type_: [one for one, mime in rows if mime.startswith(type_)] for type_ in _TYPES}
    out: dict[str, Any] = {}
    if pictures := of["image"]:
        out |= {"image": pictures[0], "media": pictures[0]}
        if kind == "video":
            out |= {"first_frame_url": pictures[0], "start_image_url": pictures[0]}
            if len(pictures) > 1:
                out |= {"last_frame_url": pictures[1], "tail_image_url": pictures[1]}
        else:
            out["image_urls"] = pictures
    if of["video"]:
        out |= {"video": of["video"][0], "media": of["video"][0]}
    if of["audio"]:
        out |= {"audio": of["audio"][0], "reference": of["audio"][0]}
    return out


_TYPES = ("image", "video", "audio")


def price(engine: Any, row: dict[str, Any]) -> dict[str, Any]:
    """What a run would cost now: ``total`` in USD, and its ``models``.

    Raises:
        OlfError: The skill is not there, or no connected model can make it.
    """
    from vinci_olf import OlfError

    try:
        more = {"workflow": _steps(engine, row), "model_id": row["model"] or None}
        plan = engine.estimate_skill(row["skill"], row["inputs"], **more)
    except KeyError as exc:
        raise OlfError(f"there is no skill {row['skill']}") from exc
    except (LookupError, RuntimeError, ValueError) as exc:
        raise OlfError(f"no connected model can make this: {exc}") from exc
    names = {r["id"]: r for r in engine.models()}
    paid = [n for n in plan["nodes"] if names.get(n["model_id"], {}).get("provider") != "mock"]
    models = [str(names.get(n["model_id"], {}).get("display_name")) for n in plan["nodes"]]
    return {"total": sum(float(n["amount"]) for n in paid), "models": models}


def start(
    seat: agents.Turn, message: str, row: dict[str, Any], total: float, budgeted: bool
) -> None:
    """Start the run of a step on a thread of its own. ``budgeted``: the budget paid for it, and
    gets it back when nothing is made.

    Raises:
        OlfError: It is at work already.
    """
    from vinci_olf import OlfError
    from vinci_olf.proposal import WORKING

    key = (seat.root, message)
    with olf_steps._START:
        busy = key in WORKING
        if not busy:
            WORKING[key] = {"n": 1, "of": 1, "now": row["name"]}
    if busy:
        if budgeted:
            olf_steps.spend(seat.home, seat.root, -total)
        error = OlfError("this is at work already")
        error.status = 409
        raise error
    args = (seat, message, row, total, budgeted)
    threading.Thread(target=_work, args=args, name="vinci-olf-create", daemon=True).start()


def _work(
    seat: agents.Turn, message: str, row: dict[str, Any], total: float, budgeted: bool
) -> None:
    """Make it, put it into the talk, and wake the agent."""
    from vinci_olf.proposal import WORKING

    files: list[Any] = []
    event, text = "failed", ""
    try:
        run = _run(seat, message, row, total, WORKING[(seat.root, message)])
        state = str(run["state"])
        files = _files(seat.engine, row["name"], run.get("outputs") or [])
        event = {"completed": "done", "cancelled": "stopped"}.get(state, "failed")
        cost = f", for {_dollars(total)}" if total else ""
        why = str(run.get("error") or "the model gave nothing").rstrip(".")
        text = f"{row['name']} is ready{cost}." if files else f"{row['name']} was not made: {why}."
        event = event if files or event != "done" else "failed"
        text = "Stopped." if event == "stopped" else text
    except Exception as exc:  # noqa: BLE001 - the talk says why
        log.warning("%s was not made: %s", row["skill"], exc)
        text = f"{row['name']} was not made: {exc}"
    if budgeted and not files:
        olf_steps.spend(seat.home, seat.root, -total)
    try:
        olf_steps._end(seat, message, text, event, wake=event != "stopped", files=files)
    except Exception as exc:  # noqa: BLE001 - a deleted thread: the library has it
        log.warning("%s cannot tell %s: %s", message, seat.thread, exc)
        WORKING.pop((seat.root, message), None)


def _dollars(amount: float) -> str:
    from vinci_olf.steps import dollars

    return dollars(amount)


def _run(
    seat: agents.Turn, message: str, row: dict[str, Any], total: float, work: dict[str, Any]
) -> dict[str, Any]:
    """Start the run of a step, or take the one that it has already, and wait for its end."""
    eng = seat.engine
    with agents._LOCK:
        known = agents._read(seat.home, RUNS)
    run = eng.store.get_run(str(known.get(message) or "")) if known.get(message) else None
    if run is None or str(run["state"]) in ("failed", "cancelled"):
        bound = total + 1e-9 if total else None  # a free model has a price in the catalog
        more = {"workflow": _steps(eng, row), "model_id": row["model"] or None}
        run = eng.accept_run(row["skill"], dict(row["inputs"]), max_cost=bound, **more)
        with agents._LOCK:
            agents._write(seat.home, RUNS, agents._read(seat.home, RUNS) | {message: run["id"]})
        if str(run["state"]) == "awaiting_approval":
            why = str(run.get("awaiting_reason") or "")
            if total and ("max-cost" in why or "monthly cap" in why):
                eng.cancel_run(str(run["id"]))
                raise ValueError(why.replace("--max-cost", "the price that you saw"))
            eng.approve_run(str(run["id"]))  # the press, or the budget, is the approval
        else:
            eng.dispatch_run(str(run["id"]))
    while str((run := eng.store.get_run(str(run["id"])) or run)["state"]) not in ENDED:
        if work.get("stop"):
            return dict(eng.cancel_run(str(run["id"])))
        time.sleep(LOOK)
    return dict(run)


def _files(engine: Any, name: str, outputs: list[Any]) -> list[Any]:
    """What a run made, as files of a message."""
    from vinci_olf import attachments

    def find(digest: str) -> BinaryIO | None:
        if not engine.cas.exists(digest):
            return None
        if hasattr(engine.cas, "open"):
            return engine.cas.open(digest)  # type: ignore[no-any-return]
        return io.BytesIO(engine.cas.get(digest))

    given = [{"id": f"asset/{one}", "name": name} for one in dict.fromkeys(map(str, outputs))]
    return list(attachments.check(given[-MOST_FILES:], {}, find))


olf_tools.host(create=call)

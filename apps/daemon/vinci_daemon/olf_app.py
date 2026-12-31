"""What an agent does in the app itself, outside the pictures of a show (``vinci.olf_app``).

Decision of the product owner (2027-01-01, COREPRODUC-1089): "everything in the app should be doable
via the agent". The other tools make and change the show. This one says what was spent and what is
connected, gives a character a voice, exports the film, turns a take down, and names or settles the
talk. A key or a sign-in stays with the director: the agent asks for it with a card in the talk
(``_connect``), and never sees the key. Whatever deletes is a card too (``_delete``): no budget and
no **Go on without me** answers it.
"""

from __future__ import annotations

import logging
import shutil
import threading
import time
from pathlib import Path
from typing import Any

from vinci_mcp import olf_tools
from vinci_provider_sdk.agent_cli import AGENT_CLIS

from vinci_daemon import olf_agents as agents
from vinci_daemon import olf_alone, olf_steps, olf_team

log = logging.getLogger("vinci.olf.app")
WAIT = 40.0  # seconds that a call waits for an export: some agents end a tool after 60
_EXPORTS: dict[tuple[Any, ...], _Export] = {}
_LOCK = threading.Lock()


class _Export(threading.Thread):
    """An export at work. It goes on when nobody waits for it."""

    def __init__(self, show: Any, episode: str, options: dict[str, Any]) -> None:
        super().__init__(name="vinci-olf-export", daemon=True)
        self.show, self.episode, self.options = show, episode, options
        self.files: list[str] = []
        self.error: Exception | None = None

    def run(self) -> None:
        from vinci_olf.export import export

        try:
            self.files = export(self.show, self.episode, **self.options)["files"]
        except Exception as exc:  # noqa: BLE001 - the call that waits says it
            log.warning("export of %s for an agent failed: %s", self.episode, exc)
            self.error = exc


def call(args: dict[str, Any]) -> dict[str, Any]:
    """Run ``vinci.olf_app`` for the agent of a thread.

    Raises:
        OlfError: What the agent has to change, or to say to the director.
    """
    from vinci_olf import OlfError

    me = olf_team.CALLER.get()
    if me is None:
        raise OlfError("vinci.olf_app works only for an agent that answers in a thread of the show")
    do = str(args.get("do") or "")
    if do not in _DO:
        raise OlfError(f"do must be one of {', '.join(_DO)}")
    log.info("agent in %s: %s in the app", me.thread, do)
    return _DO[do](me, args)


def _spent(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """What was spent on this computer, and what is left of the show's budget."""
    out: dict[str, Any] = {"currency": "USD", "of": "all work in Vinci on this computer"}
    for by in ("provider", "day"):
        totals = me.engine.cost_report(by=by)["totals"]
        out[f"by_{by}"] = {key: round(cost, 4) for key, cost in totals.items() if cost}
    out["total"] = round(sum(out["by_provider"].values()), 4)
    if now := olf_steps.budget(me.home, me.root):
        out["budget_of_this_show"] = now
    return out | {"link": "[See what was spent](#cost)"}


def _connected(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Which providers can make something now."""
    rows = me.engine.doctor()["providers"]
    ready = [str(row.get("display_name") or key) for key, row in rows.items() if row["available"]]
    other = [name for name in olf_steps.PROVIDERS if not olf_steps.connected(me.engine, name)]
    out = {"ready": sorted(ready), "demo": bool(me.engine.config.demo), "others": other}
    return out | {"next": "To connect one, use do connect: the director gets a card here."}


def _connect(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Show the director a card in the talk, for the key or the sign-in of a provider."""
    from vinci_olf import OlfError, load, steps

    name = str(args.get("provider") or "").strip().lower()
    if name and name not in olf_steps.PROVIDERS:
        raise OlfError(f"provider must be one of {', '.join(olf_steps.PROVIDERS)}, or empty")
    if name and olf_steps.connected(me.engine, name):
        raise OlfError(f"{olf_steps.PROVIDERS[name]} is connected already: go on")
    if olf_alone.on(me):
        raise OlfError("the director is away, so nobody can connect it: use what is connected")
    sent = steps.connect(load(Path(me.root)), provider=name, **_said(me, args))
    now = "The director sees a card for the key or the sign-in."
    return {"message": sent["message"]["id"], "next": f"{now} {olf_steps.WAITS}"}


def _voices(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """The voices to choose from. With ``entry`` and ``voice``, the character gets one."""
    from vinci_olf import OlfError, load
    from vinci_olf.author import set_voice

    from vinci_daemon.olf_routes import _project_lock

    if not me.engine.provider_available("elevenlabs"):
        raise OlfError(
            "voices come from ElevenLabs, which is not connected: ask for it with do connect "
            "(provider elevenlabs). The free test voice is the same for everybody"
        )
    try:
        rows = me.engine.providers["elevenlabs"].voices()
    except Exception as exc:  # noqa: BLE001 - a network or a key: the agent says why
        raise OlfError(f"ElevenLabs gave no voice list: {exc}") from exc
    wanted, entry = str(args.get("voice") or "").strip(), str(args.get("entry") or "")
    if not wanted:
        return {"voices": rows, "next": "You cannot hear them. Say why a name fits, or ask."}
    found = [row for row in rows if wanted == row["id"]] or [
        row for row in rows if row["name"].lower().startswith(wanted.lower())
    ]
    if len(found) != 1:
        names = ", ".join(row["name"] for row in (found or rows)[:40])
        raise OlfError(f"{len(found)} voices have the name {wanted[:60]}. Give one of: {names}")
    with _project_lock(me.root):
        set_voice(load(Path(me.root)), entry, found[0]["id"], found[0]["name"])
    return {
        "entry": entry,
        "voice": found[0]["name"],
        "next": "New lines use it. Lines that are spoken already keep the old voice until they are "
        "spoken again: offer them in one step (vinci.olf_make, kind voices).",
    }


def _film(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Export a film into the show, and give a link to save each file."""
    from vinci_olf import OlfError, load

    show = load(Path(me.root))
    films = list(show.of_kind("episode"))
    episode = str(args.get("episode") or (films[0] if len(films) == 1 else ""))
    if episode not in films:
        raise OlfError(f"give episode: one of {', '.join(films) or 'none, there is no film yet'}")
    aspects = ("16:9", "9:16") if args.get("tall") is True else ("16:9",)
    options = {
        "aspects": aspects,
        "subtitles": args.get("subtitles") is not False,
        "sound": args.get("sound") is not False,
        "otio": args.get("timeline") is True,
        "home": me.home,
    }
    key = (me.root, episode, *options.values())
    with _LOCK:
        if (work := _EXPORTS.get(key)) is None:
            work = _EXPORTS[key] = _Export(show, episode, options)
            work.start()
    work.join(WAIT)
    if work.is_alive():
        return {"working": True, "next": "It still runs. Make the same call again to wait for it."}
    with _LOCK:
        _EXPORTS.pop(key, None)
    if work.error is not None:
        why = work.error
        raise why if isinstance(why, OlfError) else OlfError(f"the export failed: {why}")
    links = {Path(file).name: f"#show/{file}" for file in work.files}
    return {
        "links": links,
        "next": "Give the director a link to save the film: [Save the film](the link). Name the "
        "other files only when they asked for them.",
    }


def _reject(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Turn a take down, as the director does on its page."""
    from vinci_olf import load
    from vinci_olf.edit import set_take

    from vinci_daemon.olf_routes import _project_lock

    take = str(args.get("take") or "")
    with _project_lock(me.root):
        set_take(load(Path(me.root)), take, status="rejected")
    return {"take": take, "next": "It is rejected. Its file stays, and it can be approved again."}


def _said(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """What a card in the talk needs from the agent (``vinci_olf.steps.connect``)."""
    by = {"role": "agent", "name": AGENT_CLIS[me.agent].label}
    return {"text": args.get("text"), "by": by, "thread": me.thread, "reopen": False}


def _delete(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Ask the director to delete something, in every mode. Nothing is deleted here."""
    from vinci_olf import OlfError, load, steps

    given = args.get("what")
    if not isinstance(given, list) or not given or len(given) > 50:
        raise OlfError("what: give 1 to 50 IDs of what must go")
    show = load(Path(me.root))
    rows = [_named(me, show, str(one)) for one in dict.fromkeys(given)]
    sent = steps.erase(show, what=rows, **_said(me, args))
    now = "The director sees what goes, and only their press deletes it."
    if not olf_alone.on(me):
        return {"message": sent["message"]["id"], "next": f"{now} {olf_steps.WAITS}"}
    olf_alone.GOES_ON.set(True)
    return {"message": sent["message"]["id"], "next": f"{now} It waits for them. {olf_alone.STUCK}"}


def _named(me: agents.Turn, show: Any, key: str) -> dict[str, str]:
    """One thing to delete, as the director knows it, and what goes with it."""
    from vinci_olf import OlfError, steps
    from vinci_olf.threads import threads

    kind, _, name = key.partition("/")
    if kind == "library" and (item := me.engine.get_library_item(name)):
        words = " ".join(str(item.get("prompt") or item.get("media_kind") or "A file").split())
        return {"id": key, "name": words[:60], "about": "It goes to the trash of your library"}
    if kind == "skill" and _own_skill(me.engine, name):
        return {"id": key, "name": f"the skill {name}", "about": "Its folder in Vinci goes too"}
    if kind == "provider" and olf_steps.connected(me.engine, name):
        about = "Its key or sign-in is removed from this computer"
        return {"id": key, "name": f"{olf_steps.PROVIDERS[name]} from Vinci", "about": about}
    if kind == "thread":
        if name == me.thread:
            raise OlfError(
                "this is your own talk: the director deletes it in its menu, or settle it"
            )
        if row := next((row for row in threads(show.root) if row["id"] == name), None):
            about = f"With {steps.counted(len(row['messages']), 'message')}"
            return {"id": key, "name": f"the talk {row['title']}", "about": about}
    if kind in ("library", "skill", "provider", "thread"):
        raise OlfError(f"there is no {key[:80]}")
    return steps.part_of(show, key)


def _own_skill(engine: Any, name: str) -> Path | None:
    """The folder of a skill that a person installed; the ones of Vinci stay."""
    home = Path(engine.config.home) / "skills"
    rows = (skill for skill in engine.skills.list_skills() if skill.id == name)
    return next((Path(s.path) for s in rows if home in Path(s.path).parents), None)


def _out_of_plan(show: Any, thread: str, key: str) -> bool:
    """Take an episode or an entry out while nothing is made of it: the plan also takes out who and
    what only its script had made, and a thing out of its shots. False: the plan cannot do it."""
    from vinci_olf import OlfError, plan

    row = {"id": key, "remove": True}
    kind = show.kind(key)
    if kind not in ("episode", "character", "location", "prop"):
        return False
    given = {"episode": row} if kind == "episode" else {"entries": [row | {"kind": kind}]}
    try:
        plan.change(show, thread=thread, **given)
    except OlfError as exc:
        log.info("the plan does not take %s out: %s", key, exc)
        return False
    return True


def erase(seat: agents.Turn, what: list[dict[str, str]]) -> tuple[list[str], list[str]]:
    """Delete what a step names, after the press of the director (``olf_steps.answer``).

    Returns:
        The names of what is gone, and a sentence for each thing that is not.
    """
    from vinci_olf import load
    from vinci_olf.author import DELETE_KINDS, delete_item
    from vinci_olf.entries import remove
    from vinci_olf.threads import delete

    from vinci_daemon.olf_routes import _project_lock

    gone: list[str] = []
    notes: list[str] = []
    for one in what:
        key, name = one["id"], one["name"]
        kind, _, rest = key.partition("/")
        try:
            if kind == "library":
                seat.engine.delete_library_item(rest)
            elif kind == "skill":
                if (folder := _own_skill(seat.engine, rest)) is not None:
                    shutil.rmtree(folder)
            elif kind == "provider":
                for way in (rest, f"mcp_{rest}"):
                    if seat.engine.provider_available(way):
                        seat.engine.remove_provider(way)
            elif kind == "thread":
                works = olf_steps.at_work(seat.root, rest)
                delete(seat.root, rest)
                agents.forget(seat.root, rest)
                olf_steps.halt(works)
            else:
                with _project_lock(seat.root):
                    show = load(Path(seat.root))
                    whole = key in show.docs and show.kind(key) in DELETE_KINDS
                    if not _out_of_plan(show, seat.thread, key):
                        delete_item(show, key) if whole else remove(show, key)
            gone.append(name)
        except Exception as exc:  # noqa: BLE001 - the others can still go
            log.warning("%s was not deleted: %s", key, exc)
            notes.append(f"{name} is still there: {exc}")
    log.info("the director deleted %d of %d things", len(gone), len(what))
    return gone, notes


def _share(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """The whole show as one file."""
    now = "Give the director the link: it saves the whole show as one .volf file, with all takes."
    return {"link": "#show/share", "next": f"{now} Another person opens it with Import show."}


def _import(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Ask the director for a ``.volf`` file."""
    from vinci_olf import OlfError, load, steps

    if olf_alone.on(me):
        raise OlfError("the director is away, so nobody can choose a file: ask later")
    sent = steps.bring(load(Path(me.root)), **_said(me, args))
    now = "The director chooses the file in a card. It opens as a new show."
    return {"message": sent["message"]["id"], "next": f"{now} {olf_steps.WAITS}"}


def _skills(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """The skills in Vinci, or one more from a folder of this computer."""
    from vinci_olf import OlfError

    if folder := str(args.get("folder") or "").strip():
        from vinci_skills.loader import SkillLoader

        path = Path(folder).expanduser().resolve()
        for one in SkillLoader([path.parent]).list_skills():
            if Path(one.path).resolve() == path and _own_skill(me.engine, one.id):
                # The install would take the place of that folder, and only a press deletes.
                raise OlfError(f"{one.id} is there already: ask with do delete (skill/{one.id})")
        try:
            new = me.engine.install_skill(path)
        except (OSError, ValueError) as exc:
            raise OlfError(f"this folder is no skill that Vinci can take: {exc}") from exc
        return {"installed": new["id"], "link": "[Skills](#skills)"}
    rows = me.engine.skills.search(str(args.get("query") or ""))
    return {
        "skills": [
            {"id": skill.id, "tags": skill.tags, "own": bool(_own_skill(me.engine, skill.id))}
            for skill in rows[:60]
        ],
        "next": "To add one, ask the director for the folder that has it (folder).",
    }


def _library(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """What was made in Vinci outside of the shows and in them, the newest first."""
    from vinci_olf import OlfError

    if item := str(args.get("item") or ""):
        if me.engine.get_library_item(item) is None:
            raise OlfError(f"there is no {item[:60]} in the library")
        if isinstance(args.get("favorite"), bool):
            me.engine.favorite_library_item(item, args["favorite"])
        if args.get("restore") is True:
            me.engine.restore_library_item(item)
    query, kind = str(args.get("query") or "") or None, str(args.get("kind") or "") or None
    section = "trash" if args.get("trash") is True else "assets"
    found = me.engine.list_library(q=query, kind=kind, section=section, limit=40)
    keys = ("id", "media_kind", "prompt", "model_id", "saved_at", "favorite", "trashed_at")
    rows = [{key: row.get(key) for key in keys if row.get(key)} for row in found["items"]]
    return {"items": rows, "link": "[Your library](#assets)"}


CARDS = {"picture": "t2i", "video": "t2v", "voice": "tts", "text": "text"}
WIDE, HIGH = 400, 380  # the place of a card on the canvas (NODE_W and NODE_H of canvas-graph.ts)


def _canvas(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Read the canvas of the show's project, or add a page with cards to it. Nothing runs."""
    from vinci_olf import OlfError

    from vinci_daemon import projects

    saved = projects.store(me.engine)
    where = min(saved.linked("show").get(me.root, ()), default=projects.DEFAULT_ID)
    doc = saved.get(where)
    board = doc["board"] if isinstance(doc["board"], dict) else {}
    board = {"version": 1, "pages": [], "edgeStyle": "rounded"} | board
    cards = args.get("cards")
    if not cards:
        pages = [
            {
                "name": page.get("name"),
                "cards": [
                    {"makes": node.get("capability"), **(node.get("params") or {})}
                    for node in (page.get("graph") or {}).get("nodes", [])[:60]
                ],
            }
            for page in board["pages"]
        ]
        return {"pages": pages, "link": "[Open the canvas](#canvas)"}
    if not isinstance(cards, list) or len(cards) > 40:
        raise OlfError("cards: give 1 to 40 cards, each with name, makes and prompt")
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    by: dict[str, dict[str, Any]] = {}  # the cards by name
    for n, card in enumerate(cards, 1):
        name, makes = str(card.get("name") or f"card {n}"), str(card.get("makes") or "picture")
        starts = [str(one) for one in card.get("from") or []]
        if makes not in CARDS or name in by:
            raise OlfError(f"card {n}: makes is one of {', '.join(CARDS)}, and each name is new")
        if wrong := [one for one in starts if one not in by]:
            raise OlfError(f"card {n}: from names a card before it, not {wrong[0][:60]}")
        capability = CARDS[makes]
        pictures = [one for one in starts if by[one]["capability"] in ("t2i", "i2i")]
        if pictures and makes in ("picture", "video"):
            capability = "i2i" if makes == "picture" else "i2v"
        params = {"prompt": str(card.get("prompt") or ""), "label": name}
        for one in starts:  # a card names what it starts from, as a wire of the page does
            key = "" if one not in pictures else {"i2i": "media", "i2v": "image"}.get(capability)
            key = key or ("prompt" if by[one]["capability"] == "text" else "")
            if key and (key != "prompt" or not params["prompt"]):
                params[key] = f"{{{{nodes.{by[one]['id']}.output}}}}"
                edges.append({"src": by[one]["id"], "dst": f"n{n}", "input_key": key})
        taken = {(node["x"], node["y"]) for node in nodes}
        x = 80 + max((by[one]["x"] - 80 + WIDE for one in starts), default=0)
        y = by[starts[0]]["y"] if starts else 80  # beside what it starts from
        while (x, y) in taken:
            y += HIGH
        node = {"id": f"n{n}", "type": "generate", "capability": capability}
        by[name] = node | {"params": params, "x": x, "y": y}
        nodes.append(by[name])
    page = {
        "id": f"page_{int(time.time() * 1000):x}",
        "name": " ".join(str(args.get("title") or "From the talk").split())[:60],
        "graph": {"nodes": nodes, "edges": edges},
        "comments": [],
    }
    new = board | {"pages": [*board["pages"], page], "active": page["id"]}
    if not saved.save_board(where, new, doc["board_rev"]):
        raise OlfError("the canvas changed just now in a window: call this again")
    log.info("agent in %s: a canvas page with %d cards", me.thread, len(nodes))
    now = "The director runs the cards there and sees the price first: give the link."
    return {"page": page["name"], "link": "[Open the canvas](#canvas)", "next": now}


def _name(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Give this talk another title."""
    from vinci_olf.threads import rename

    return {"title": rename(me.root, me.thread, args.get("title"))["title"]}


def _settle(me: agents.Turn, args: dict[str, Any]) -> dict[str, Any]:
    """Settle this talk: the director is done with it."""
    from vinci_olf.threads import settle

    settle(me.root, me.thread, True)
    return {"settled": True, "next": "The talk opens again when the director writes in it."}


_DO = {
    "spent": _spent,
    "connected": _connected,
    "connect": _connect,
    "voices": _voices,
    "export": _film,
    "reject": _reject,
    "delete": _delete,
    "share": _share,
    "import": _import,
    "skills": _skills,
    "library": _library,
    "canvas": _canvas,
    "rename": _name,
    "settle": _settle,
}
olf_tools.host(app=call)

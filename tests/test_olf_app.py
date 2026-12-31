"""What an agent does in the app itself (``vinci.olf_app``, ``vinci_daemon.olf_app``): the product
owner wants "everything in the app" to go through the talk (COREPRODUC-1089)."""

from __future__ import annotations

import shutil
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from vinci_daemon import olf_agents, olf_app, olf_steps, olf_team
from vinci_mcp import olf_tools
from vinci_mcp.server import TOOL_NAMES
from vinci_olf import OlfError, load
from vinci_olf.threads import folder, threads
from vinci_runtime.engine import Engine

from test_olf_plan import change, engine, paid, root, thread, whole  # noqa: F401 - fixtures

Do = Callable[..., dict[str, Any]]
VOICES = [{"id": "v1", "name": "Lily - Velvety", "category": ""}, {"id": "v2", "name": "Bo"}]


@pytest.fixture
def do(root: Path, thread: str, engine: Engine) -> Iterator[Do]:  # noqa: F811
    """Call the tool as the agent of a talk."""
    home = Path(engine.config.home)
    me = olf_agents.Turn(str(root), thread, "claude_code", home=home, url="", engine=engine)
    token = olf_team.CALLER.set(me)
    yield lambda do, **more: olf_tools.call(engine, olf_tools.APP, {"do": do, **more})
    olf_team.CALLER.reset(token)


def test_only_an_agent_in_a_thread_has_it(engine: Engine) -> None:  # noqa: F811
    assert olf_tools.APP in olf_agents.SHOW_TOOLS and olf_tools.APP not in TOOL_NAMES
    with pytest.raises(OlfError, match="only for an agent that answers in a thread"):
        olf_tools.call(engine, olf_tools.APP, {"do": "spent"})
    assert set(olf_tools.SCHEMAS[olf_tools.APP]["do"]["enum"]) == set(olf_app._DO)


def test_what_was_spent_and_what_is_connected(
    do: Do,
    root: Path,  # noqa: F811
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    said = {"provider": {"fal": 1.25, "mock": 0.0}, "day": {"2027-01-01": 1.25}}
    monkeypatch.setattr(engine, "cost_report", lambda by: {"totals": said[by]})
    olf_steps.set_budget(Path(engine.config.home), str(root), 5.0)
    out = do("spent")
    assert (out["total"], out["by_provider"]) == (1.25, {"fal": 1.25})  # the free ones say nothing
    assert out["budget_of_this_show"] == {"limit": 5.0, "used": 0.0} and "#cost" in out["link"]
    rows = {"fal": {"available": True, "display_name": "Fal"}, "google": {"available": False}}
    monkeypatch.setattr(engine, "doctor", lambda: {"providers": rows})
    out = do("connected")
    assert out["ready"] == ["Fal"] and "do connect" in out["next"]


def test_a_character_gets_a_voice(
    do: Do,
    root: Path,  # noqa: F811
    change: Any,  # noqa: F811
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    whole(change)
    with pytest.raises(OlfError, match="do connect .provider elevenlabs"):
        do("voices")
    monkeypatch.setattr(engine, "provider_available", lambda name: name == "elevenlabs")
    monkeypatch.setitem(engine.providers, "elevenlabs", SimpleNamespace(voices=lambda: VOICES))
    assert do("voices")["voices"] == VOICES
    with pytest.raises(OlfError, match="0 voices have the name Zoe. Give one of: Lily"):
        do("voices", entry="char/mira", voice="Zoe")
    assert do("voices", entry="char/mira", voice="lily")["voice"] == "Lily - Velvety"
    show = load(root)
    entry = show.docs[show.docs["char/mira"].data["voice"]]
    assert entry.data["extensions"]["elevenlabs"]["voice_id"] == "v1"


def test_an_export_gives_links_and_can_take_long(
    do: Do,
    root: Path,  # noqa: F811
    change: Any,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading

    whole(change)
    with pytest.raises(OlfError, match="has no cut yet"):
        do("export")  # the only film; the reason of the engine
    assert olf_app._EXPORTS == {}  # the next call tries again
    gate, runs = threading.Event(), []

    def slow(show: Any, episode: str, **options: Any) -> dict[str, Any]:
        runs.append((episode, options["aspects"], options["subtitles"]))
        gate.wait(10)
        return {"files": ["exports/e01/e01-16x9.mp4", "exports/e01/e01.srt"]}

    monkeypatch.setattr("vinci_olf.export.export", slow)
    monkeypatch.setattr(olf_app, "WAIT", 0.05)
    assert do("export", subtitles=False)["working"] is True
    gate.set()
    monkeypatch.setattr(olf_app, "WAIT", 10.0)
    links = do("export", subtitles=False)["links"]
    assert links["e01-16x9.mp4"] == "#show/exports/e01/e01-16x9.mp4"
    assert runs == [("e01", ("16:9",), False)]  # the second call waited for the first one
    with pytest.raises(OlfError, match="give episode: one of e01"):
        do("export", episode="e09")


def test_the_talk_and_a_take(do: Do, root: Path) -> None:  # noqa: F811
    assert do("rename", title="The rain ad") == {"title": "The rain ad"}
    assert do("settle")["settled"] is True
    (row,) = threads(root)
    assert row["title"] == "The rain ad" and row["settled_at"]
    with pytest.raises(OlfError, match="no such take"):
        do("reject", take="e01/s01/sh010/v9")
    with pytest.raises(OlfError, match="do must be one of spent"):
        do("pay")
    shutil.rmtree(folder(root), ignore_errors=True)


# --- what only the director does ---


def left(root: Path) -> dict[str, Any]:  # noqa: F811
    """The last card of the talk, as the page gets it."""
    return [m for m in threads(root)[0]["messages"] if m.get("proposal")][-1]


@pytest.fixture
def press(root: Path, thread: str, engine: Engine, monkeypatch: pytest.MonkeyPatch) -> Do:  # noqa: F811
    """The director's answer to the last card. No agent starts after it."""
    monkeypatch.setattr(olf_team, "wake", lambda seat: None)
    home = Path(engine.config.home)
    seat = olf_agents.Turn(str(root), thread, "claude_code", home=home, url="", engine=engine)
    return lambda **body: olf_steps.answer(seat, left(root)["id"], **body)


@pytest.mark.parametrize("mode", ["asks", "budget", "alone"])
def test_only_a_press_deletes_in_every_mode(
    mode: str,
    do: Do,
    press: Do,
    root: Path,  # noqa: F811
    change: Any,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    """The rule of the product owner: "destructive actions … should always require an approval in
    every mode"."""
    whole(change)
    if mode != "asks":
        olf_steps.set_budget(Path(engine.config.home), str(root), 50.0, mode == "alone")
    shot = "e01/s01/sh010"
    out = do("delete", what=[shot], text="May I?")
    assert "only their press deletes it" in out["next"]
    assert ("It waits for them" in out["next"]) is (mode == "alone")
    card = left(root)["proposal"]
    assert (card["kind"], card["state"], card["left"]) == ("delete", "open", [shot])
    assert card["what"][0]["name"] == "Shot 01" and shot in load(root).docs
    press(decline=True)
    assert left(root)["proposal"]["state"] == "over" and shot in load(root).docs
    do("delete", what=[shot], text="May I now?")
    press()
    assert left(root)["proposal"]["state"] == "done" and shot not in load(root).docs
    assert threads(root)[0]["messages"][-1]["text"] == "Deleted Shot 01."


def test_what_can_be_deleted(do: Do, press: Do, root: Path, engine: Engine) -> None:  # noqa: F811
    talk = threads(root)[0]["id"]
    for key, why in (
        ("e01/s09", "no e01/s09 in this show"),
        ("library/nothing", "there is no library/nothing"),
        ("skill/@tryvinci/tts", "there is no skill"),  # the ones of Vinci stay
        ("provider/fal", "there is no provider/fal"),
        (f"thread/{talk}", "this is your own talk"),
    ):
        with pytest.raises(OlfError, match=why):
            do("delete", what=[key], text="May I?")
    with pytest.raises(OlfError, match="what: give 1 to 50"):
        do("delete", text="May I?")


def test_a_provider_in_a_card(
    do: Do,
    press: Do,
    root: Path,  # noqa: F811
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(OlfError, match="provider must be one of higgsfield"):
        do("connect", provider="visa", text="Please")
    assert "The director sees a card" in do("connect", provider="fal", text="Please")["next"]
    with pytest.raises(OlfError, match="fal is not connected yet"):
        press()
    ready = {"mcp_higgsfield", "fal"}
    monkeypatch.setattr(engine, "provider_available", lambda name: name in ready)
    press()
    assert threads(root)[0]["messages"][-1]["text"] == "fal is connected."
    with pytest.raises(OlfError, match="fal is connected already"):
        do("connect", provider="fal", text="Please")
    do("connect", text="Any of them")  # a sign-in counts too, and the card says which one
    press(provider="higgsfield")
    assert left(root)["proposal"]["state"] == "done"
    olf_steps.set_budget(Path(engine.config.home), str(root), 5.0, True)
    with pytest.raises(OlfError, match="nobody can connect it"):
        do("connect", provider="google", text="Please")


def test_a_show_goes_out_and_comes_in(do: Do, press: Do, root: Path, tmp_path: Path) -> None:  # noqa: F811
    assert do("share")["link"] == "#show/share"
    do("import", text="Choose it")
    with pytest.raises(OlfError, match="choose a .volf file first"):
        press(imported=str(tmp_path / "nothing"))
    press(imported=str(root))
    said = threads(root)[0]["messages"][-1]["text"]
    assert "is one of your shows now. [Open " in said and "/#shows/" in said


def test_the_canvas(do: Do, engine: Engine) -> None:  # noqa: F811
    from vinci_daemon import projects

    assert do("canvas")["pages"] == []
    cards = [
        {"name": "Still", "makes": "picture", "prompt": "a lamp"},
        {"name": "Clip", "makes": "video", "prompt": "it turns", "from": ["Still"]},
        {"name": "Line", "makes": "voice", "prompt": "It is lit."},
    ]
    with pytest.raises(OlfError, match="names a card before it, not Lamp"):
        do("canvas", cards=[cards[0] | {"from": ["Lamp"]}])
    assert do("canvas", cards=cards, title="Teaser")["page"] == "Teaser"
    graph = projects.store(engine).get("default")["board"]["pages"][0]["graph"]
    still, clip, line = graph["nodes"]
    assert (still["capability"], clip["capability"], line["capability"]) == ("t2i", "i2v", "tts")
    assert clip["params"]["image"] == "{{nodes.n1.output}}"  # so the page can run it
    assert graph["edges"] == [{"src": "n1", "dst": "n2", "input_key": "image"}]
    assert clip["y"] == still["y"] and line["y"] > still["y"]
    assert do("canvas")["pages"][0]["cards"][1]["label"] == "Clip"


def test_a_poster_in_the_talk(
    do: Do,
    press: Do,
    root: Path,  # noqa: F811
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """What is no shot of the show (``vinci.olf_create``): the price first, then the file."""
    import time

    from vinci_daemon import olf_create

    def make(**more: Any) -> dict[str, Any]:
        given = {"kind": "picture", "prompt": "a lamp", "name": "Poster", "text": "Like this?"}
        return olf_tools.call(engine, olf_tools.CREATE, given | more)

    with pytest.raises(OlfError, match="kind must be one of picture"):
        make(kind="poem")
    with pytest.raises(OlfError, match="is no take, entry, file or library item"):
        make(**{"from": ["e09/s01"]})
    with pytest.raises(OlfError, match="no model with a price is called 'Zoe'"):
        make(model="Zoe")
    real = olf_create.price
    monkeypatch.setattr(olf_create, "price", lambda eng, row: real(eng, row) | {"total": 0.5})
    assert "decides" in make()["next"]  # it costs money, so it waits
    assert left(root)["proposal"]["state"] == "open"
    with pytest.raises(OlfError, match="the price changed: it costs"):
        press(max_total=0.1)
    assert press(dry_run=True)["total"] == 0.5
    press(max_total=0.5)
    for _ in range(100):
        if left(root)["proposal"]["state"] == "done":
            break
        time.sleep(0.1)
    last = threads(root)[0]["messages"][-1]
    assert last["text"] == "Poster is ready, for $0.50." and len(last["files"]) == 1
    assert (root / last["files"][0]["file"]).is_file()


def test_a_plan_takes_nothing_out_with_no_press(
    do: Do,
    press: Do,
    root: Path,  # noqa: F811
    change: Any,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    """Bug fixed before release (first occurrence, found in this work): the plan of an agent took
    out an episode or a character with no question."""
    whole(change)
    script = "INT. SHED - DAY\n\n[WS 24mm 2s] A dry goat.\n\nANN\nTourists.\n"
    change(episode={"id": "e02", "title": "The short", "script": script})
    can = {"kind": "prop", "name": "Oil can", "remove": True}
    for given in ({"episode": {"id": "e02", "remove": True}}, {"entries": [can]}):
        with pytest.raises(OlfError, match="takes nothing out: use vinci.olf_app, do delete"):
            olf_tools.call(engine, olf_tools.PLAN, given)
    do("delete", what=["e02", "prop/oil-can"], text="The short version goes?")
    assert {"e02", "char/ann", "prop/oil-can"} <= set(load(root).docs)
    press()
    # The people and places that only its script had made go too, and the thing leaves its shots.
    show = load(root)
    assert not {"e02", "char/ann", "loc/shed", "prop/oil-can"} & set(show.docs)
    assert "char/mira" in show.docs and "oil-can" not in str([d.data for d in show.docs.values()])


def test_a_provider_that_is_removed_stays_away(
    do: Do,
    press: Do,
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bug fixed (first occurrence, found in this work, 0 reports): its key stayed on the disk, and
    the provider was there again when the Studio opened (``init_home``)."""
    home = Path(engine.config.home)
    monkeypatch.delenv("FAL_KEY", raising=False)
    engine.add_provider("fal", secret="stand-in-of-a-test")
    do("delete", what=["provider/fal"], text="You do not use it.")
    press()
    engine.init_home(demo=True)
    assert not engine.provider_available("fal")
    for file in home.rglob("*"):
        assert not file.is_file() or b"stand-in-of-a-test" not in file.read_bytes(), file
    monkeypatch.setenv("FAL_KEY", "from the shell")  # Vinci cannot take that one away
    engine.add_provider("fal", from_env="FAL_KEY")
    engine.remove_provider("fal")
    engine.init_home(demo=True)
    assert not engine.provider_available("fal")
    engine.add_provider("fal", from_env="FAL_KEY")
    assert engine.provider_available("fal")


def test_a_poster_from_a_shot_uses_the_picture_of_the_shot(
    do: Do,
    root: Path,  # noqa: F811
    change: Any,  # noqa: F811
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bug fixed before release (first occurrence, found with a real agent): the picture was in no
    step of the run, so the cheapest model drew from the words alone."""
    from vinci_daemon import olf_create
    from vinci_olf.render import render

    whole(change)
    render(load(root), "e01/s01/sh010", kind="keyframe", yes=True, engine=engine)
    monkeypatch.setattr(olf_create, "start", lambda *args: None)
    monkeypatch.delenv("FAL_KEY", raising=False)
    engine.init_home(demo=False)
    engine.add_provider("fal", secret="stand-in-of-a-test")
    given = {"prompt": "a poster", "name": "Poster", "text": "Like this?"}
    for kind, able in (("picture", "i2i"), ("video", "i2v")):
        more = {"kind": kind, "from": ["e01/s01/sh010/kf1"]}
        out = olf_tools.call(engine, olf_tools.CREATE, given | more)
        row = left(root)["proposal"]
        (node,) = olf_create._steps(engine, row).nodes
        assert node.capability.value == able and node.params["image"] == "{{inputs.image}}"
        assert row["inputs"]["image"] and out["price"] > 0
        assert "Upscale" not in out["models"][0] and out["models"] != ["FLUX Schnell"]
    from_words = olf_tools.call(engine, olf_tools.CREATE, given | {"kind": "picture"})
    assert from_words["models"] == ["FLUX Schnell"]
    named = given | {"kind": "picture", "model": "Nano Banana Pro", "from": ["e01/s01/sh010/kf1"]}
    assert "Nano Banana Pro" in olf_tools.call(engine, olf_tools.CREATE, named)["models"][0]


def test_a_skill_takes_no_place_of_another_one(
    do: Do,
    press: Do,
    engine: Engine,  # noqa: F811
    tmp_path: Path,
) -> None:
    """Bug fixed before release (first occurrence, found in a review): a new skill with the ID of
    one that the director has deleted its folder with no question."""
    mine = tmp_path / "mine"
    shutil.copytree(next(Path(s.path) for s in engine.skills.list_skills() if "tts" in s.id), mine)
    for name in ("vinci.yaml", "workflow.yaml"):
        words = (mine / name).read_text().replace("@tryvinci/tts", "@me/tts")
        (mine / name).write_text(words)
    assert do("skills", folder=str(mine))["installed"] == "@me/tts"
    kept = Path(engine.config.home) / "skills"
    (next(kept.rglob("vinci.yaml")).parent / "my-notes.txt").write_text("mine")
    with pytest.raises(OlfError, match="is there already: ask with do delete .skill/@me/tts."):
        do("skills", folder=str(mine))
    assert list(kept.rglob("my-notes.txt"))
    do("delete", what=["skill/@me/tts"], text="The new one takes its place.")
    press()
    assert not list(kept.rglob("my-notes.txt"))
    assert do("skills", folder=str(mine))["installed"] == "@me/tts"
    with pytest.raises(OlfError, match="this folder is no skill"):
        do("skills", folder=str(tmp_path / "nothing"))

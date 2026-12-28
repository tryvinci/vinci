"""The plan of a new show (``vinci_olf.plan``), the pictures of its characters (``vinci_olf.cast``)
and the text files of its notes: COREPRODUC-1013."""

from __future__ import annotations

import base64
import hashlib
import io
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any
from zipfile import ZipFile

import pytest
from PIL import Image
from vinci_core.catalog import Catalog
from vinci_olf import OlfError, attachments, batch, cast, load, plan, validate
from vinci_olf import threads as engine_threads
from vinci_olf.api import summary
from vinci_olf.author import (
    ASPECTS,
    add_character,
    add_episode,
    delete_item,
    new_show,
    next_episode,
    replace_sheet,
    set_entry,
    set_scene_cast,
    set_voice,
)
from vinci_olf.batch import render_batch
from vinci_olf.edit import set_take
from vinci_olf.package import pack
from vinci_olf.project import read, stamp
from vinci_olf.render import at_work, render, renders_now
from vinci_olf.resolve import stale
from vinci_olf.threads import check_files, folder, post, threads
from vinci_provider_sdk.mock import MockProvider
from vinci_runtime.engine import Engine

Change = Callable[..., dict[str, Any]]
SCRIPT = """\
INT. LAMP ROOM - NIGHT

[WS 24mm 4s] The great lamp turns above the sea.

[MS 35mm 3s] Mira climbs the last step with a can of oil.

MIRA
(quietly)
You are late again.

EXT. CLIFF - DAWN

[EWS 24mm 5s] A small boat comes through the fog.
"""
WORDS = "A keeper of 60, thin, long grey hair, a yellow coat, one glass eye."
PRICE = 0.04


@pytest.fixture
def engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Engine:
    monkeypatch.delenv("VINCI_ALLOW_LIVE_SPEND", raising=False)
    engine = Engine(tmp_path / "home")
    engine.init_home(demo=True)
    return engine


@pytest.fixture
def root(tmp_path: Path) -> Path:
    return new_show(tmp_path / "new-show", "New show").root


def png(color: str = "#c33", size: tuple[int, int] = (16, 9)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, "PNG")
    return out.getvalue()


def note(root: Path, text: str = "Hi", *files: tuple[str, bytes], thread: str = "") -> Any:
    """A director's note with files. The first one starts the start thread."""
    blobs = {hashlib.sha256(blob).hexdigest(): blob for _, blob in files}
    rows = [{"id": hashlib.sha256(blob).hexdigest(), "name": name} for name, blob in files]
    p = load(root)
    checked = check_files(p, rows, lambda d: io.BytesIO(blobs[d]) if d in blobs else None)
    by = {"role": "director", "name": ""}
    return post(p, by=by, text=text, files=checked, thread=thread, start=not thread)


@pytest.fixture
def thread(root: Path) -> str:
    return str(note(root, "A film about a lighthouse")["thread"])


@pytest.fixture
def change(root: Path, thread: str) -> Change:
    def run(**given: Any) -> dict[str, Any]:
        return plan.change(load(root), thread=thread, agent="Claude", **given)

    return run


def files(root: Path) -> dict[str, bytes]:
    """Every file of the show except its threads."""
    rows = {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    return {name: blob for name, blob in rows.items() if not name.startswith("threads/")}


def errors(root: Path) -> list[str]:
    return [str(i) for i in validate(load(root)) if i.level == "error"]


MIRA = {"kind": "character", "name": "Mira", "description": WORDS}


def whole(change: Change) -> dict[str, Any]:
    return change(
        title="Lamp Oil",
        look={"medium": "Stop-motion", "palette": ["#123456", "#00aaaa"]},
        frame="9:16",
        entries=[
            MIRA,
            {"kind": "location", "name": "Lamp Room", "description": "A round glass room."},
            {"kind": "prop", "name": "Oil can", "description": "A dented brass can."},
        ],
        episode={"title": "The last night", "script": SCRIPT},
    )


def test_one_call_writes_the_whole_plan(root: Path, change: Change) -> None:
    empty = change()
    assert (empty["title"], empty["frame"], empty["look"]) == (
        "New show",
        "16:9",
        {"medium": "2D anime"},
    )
    assert empty["missing"] == ["an episode with its script"] and empty["episodes"] == []
    assert empty["allowed"]["frame"] == list(ASPECTS) and "changed" not in empty

    before = stamp(root)
    done = whole(change)
    assert stamp(root) != before  # the page beside the talk sees it
    assert done["title"] == "Lamp Oil" and done["frame"] == "9:16"
    assert done["look"] == {"medium": "Stop-motion", "palette": ["#123456", "#00aaaa"]}
    (mira,) = done["characters"]
    assert (mira["id"], mira["description"], mira["picture"], mira["draw"]) == (
        "char/mira",
        WORDS,
        None,
        "new",
    )
    (episode,) = done["episodes"]
    assert [s["tag"] for s in episode["shots"]] == [
        "[WS 24mm 4s]",
        "[MS 35mm 3s]",
        "[CU 50mm 2s]",
        "[EWS 24mm 5s]",
    ]
    assert episode["shots"][2]["says"] == ["Mira: You are late again."]
    assert "script" not in episode and not episode["made"]
    # The cliff came from the script, with no words of its own yet; no shot uses the can.
    cliff, can = done["missing"]
    assert cliff == "the words of loc/cliff: it has only its name from the script"
    assert can.startswith("the shots of prop/oil-can: it is in no shot")
    assert done["unused"] == ["prop/oil-can"] and "pictures of char/mira (" in done["next"]

    p = load(root)
    assert (
        p.manifest["show"] == "new-show" and p.root.name == "new-show"
    )  # the slug and folder stay
    assert p.manifest["defaults"] == {"aspect": "9:16", "fps": 24, "resolution": ASPECTS["9:16"]}
    assert p.manifest["exports"] == ["9:16"]
    assert p.docs["show"].data["title"] == "Lamp Oil"
    (one,) = errors(root)
    assert "(char/mira): a character needs a sheet" in one
    assert summary(p)["bible"]["character"][0]["draw"] == "new"


def test_the_script_that_it_gives_makes_the_same_shots(root: Path, change: Change) -> None:
    whole(change)
    before, shots = files(root), change()["episodes"][0]
    assert "MIRA\n(quietly)\nYou are late again." in shots["script"]
    change(episode={"id": "e01", "script": shots["script"]})
    again = change()["episodes"][0]
    assert again["shots"] == shots["shots"] and again["script"] == shots["script"]
    assert set(files(root)) == set(before)


def test_names_with_other_letters_and_a_scene_with_no_place(change: Change) -> None:
    script = "[WS 24mm 2s] Rain.\n\n@Žofie\nAno.\n"
    change(episode={"script": script})
    seen = change()["episodes"][0]
    assert "\nŽOFIE\nAno." in seen["script"]
    change(episode={"id": "e01", "script": seen["script"]})
    assert change()["episodes"][0]["shots"] == seen["shots"]


@pytest.mark.parametrize(
    ("wrong", "says"),
    [
        ({"frame": "4:3"}, "frame must be one of 16:9"),
        ({"frame": ["16:9"]}, "frame must be one of 16:9"),
        ({"frame": {}}, "frame must be one of 16:9"),
        ({"look": {"medium": None}}, "look.medium must be text"),
        ({"look": {"a b": "x"}}, "no field name"),
        ({"entries": [MIRA, {"kind": "voice", "name": "x"}]}, "entry 2 (x): kind must be one of"),
        ({"entries": [{"kind": "prop", "name": "Rope"}]}, "a new entry needs a description"),
        ({"entries": [MIRA | {"picture": "asset/" + "0" * 64}]}, "no note has the file"),
        ({"entries": [MIRA | {"age": 60}]}, "no field 'age'"),
        ({"episode": {"script": "# nothing"}}, "no action or dialogue"),
        ({"episode": {"id": "e07", "script": SCRIPT}}, "no episode e07"),
        ({"episode": {"script": SCRIPT, "script_file": "x"}}, "not both"),
        ({"episode": {"script": "x" * 200_001}}, "at most 200,000"),
        ({"title": "  "}, "title must be text"),
    ],
)
def test_one_wrong_part_and_nothing_is_written(
    root: Path, change: Change, wrong: dict[str, Any], says: str
) -> None:
    before = files(root)
    with pytest.raises(OlfError, match=r".*") as caught:
        change(**({"title": "Lamp Oil", "entries": [MIRA]} | wrong))
    assert says in str(caught.value)
    assert files(root) == before


def test_a_full_disk_leaves_the_show_as_it_was(
    root: Path, change: Change, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed before release (found in two reviews): an old file did not come back, because a new
    one had its room."""
    change(entries=[MIRA], episode={"script": SCRIPT})
    before, write_bytes, swap = files(root), Path.write_bytes, plan.swap
    many = "\n\n".join(
        f"INT. ROOM {n} - DAY\n\n[WS 3s] Tom waits.\n\nTOM\nHello." for n in range(6)
    )
    call = {"entries": [MIRA | {"remove": True}], "episode": {"id": "e01", "script": many}}
    steps: list[str] = []

    def write(path: Path, blob: bytes) -> int:
        if path.is_relative_to(root):
            steps.append("write")
            if len(steps) > full:  # and it stays full
                raise OSError("no space left on device")
        return write_bytes(path, blob)

    def change_place(draft: Path, target: Path) -> None:
        steps.append("swap")
        if len(steps) == full + 1:  # APFS needs some room for a new name too
            raise OSError("no space left on device")
        swap(draft, target)

    monkeypatch.setattr(Path, "write_bytes", write)
    monkeypatch.setattr(plan, "swap", change_place)
    failed = set()
    for full in range(100):  # the disk is full one step later each time, until it is not
        steps.clear()
        try:
            change(**call)
            break
        except OlfError as exc:
            assert "check the show folder and its disk" in str(exc)
            assert files(root) == before, full
            failed.add(steps[full])
    assert failed == {"write", "swap"} and not list(root.glob(".plan-*"))
    assert list(load(root).of_kind("character")) == ["char/tom"]


def test_no_words_go_when_the_disk_stays_full(
    root: Path, change: Change, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed before release (first occurrence, found in a review): the file of a character that
    went did not come back, and its copy went with the drafts."""
    bo = {"kind": "character", "name": "Bo", "description": WORDS}
    change(entries=[bo, MIRA], episode={"script": SCRIPT})
    before, swap = files(root), plan.swap
    steps: list[Path] = []

    def change_place(draft: Path, target: Path) -> None:
        steps.append(target)
        if len(steps) > 1:  # also when the old files come back
            raise OSError("no space left on device")
        swap(draft, target)

    monkeypatch.setattr(plan, "swap", change_place)
    entries = [bo | {"description": "A boy of 9."}, MIRA | {"remove": True}]
    script = "INT. LAMP ROOM - NIGHT\n\n[WS 3s] Tom waits.\n\nTOM\nHello."
    with pytest.raises(OlfError, match="check the show folder and its disk") as error:
        change(entries=entries, episode={"id": "e01", "script": script})
    first = steps[0].relative_to(root).as_posix()
    [kept] = root.glob(".plan-*")
    assert files(kept)[f"old/{first}"] == before[first]
    assert str(error.value).endswith(f"The old words of {first} are in {kept.name}/old of the show")
    now = files(root)
    assert {name for name in before if now.get(name) != before[name]} == {first}  # none is gone
    pack(load(root), tmp_path / "show.volf")
    assert not any("/.plan-" in name for name in ZipFile(tmp_path / "show.volf").namelist())


def test_it_works_only_in_a_thread_that_can_plan(root: Path, thread: str) -> None:
    p = load(root)
    director, agent = {"role": "director", "name": ""}, {"role": "agent", "name": "Codex"}
    old = post(p, by=director, text="A note of an older app", episode="e01")["thread"]
    by = {"thread": thread, "agent": "Codex"}
    helper = post(p, by=agent, text="A task", started_by=by)["thread"]
    first = post(p, by=agent, text="An agent wrote first")["thread"]
    post(p, by=director, text="And I answered", thread=first)
    for wrong in (old, helper, first, "", "th-000000000000", "../x", None):
        with pytest.raises(OlfError, match="only in the thread that started"):
            plan.change(p, thread=wrong, title="X")
    assert [t.get("start") for t in threads(root) if t["id"] == thread] == [True]
    # The director's note about the whole show: no shot, no episode, no citation (COREPRODUC-1021).
    about = post(p, by=director, text="A better title, please")["thread"]
    assert plan.change(p, thread=about, title="Low Tide")["title"] == "Low Tide"


def test_comments_and_other_lines_stay(root: Path, change: Change) -> None:
    whole(change)
    manifest, style = root / "project.yaml", root / "bible/style.yaml"
    manifest.write_text("# my show\n" + manifest.read_text().replace("fps: 24", "fps: 24  # film"))
    style.write_text(
        "id: style/main\nlook:\n  medium: 3D animation  # ours\n  grade: warm  # the old one\n"
        "lenses: [24mm]  # few\n"
    )
    mira = root / "bible/characters/mira/mira.yaml"
    mira.write_text(mira.read_text() + "# her voice comes later\n")
    change(title='The "Lamp": Oil', look={"grade": "cold", "grain": "fine"})
    change(entries=[{"kind": "character", "name": "mira", "description": "Another one."}])
    text = manifest.read_text()
    assert text.startswith("# my show\n") and "# film" in text
    assert read(manifest)["title"] == 'The "Lamp": Oil'
    assert style.read_text() == (
        'id: style/main\nlook:\n  medium: 3D animation  # ours\n  grade: "cold"\n'
        '  grain: "fine"\nlenses: [24mm]  # few\n'
    )
    assert mira.read_text().endswith("# her voice comes later\n")
    change(look={"grain": None})
    assert "grain" not in style.read_text() and "# ours" in style.read_text()


def test_names_that_exist_and_a_new_name(root: Path, change: Change) -> None:
    change(entries=[{"kind": "character", "name": "Mira Voss", "description": WORDS}])
    (one,) = change(entries=[{"kind": "character", "name": "MIRA", "description": "Old."}])[
        "characters"
    ]
    assert (one["name"], one["description"]) == ("Mira Voss", "Old.")  # her first name finds her
    row = {"kind": "character", "id": one["id"], "name": "Mara Voss"}
    (one,) = change(entries=[row])["characters"]
    assert (one["id"], one["name"], one["description"]) == ("char/mira", "Mara Voss", "Old.")
    done = change(entries=[{"kind": "character", "name": "Mara Quinn", "description": "New."}])
    assert [c["name"] for c in done["characters"]] == ["Mara Quinn", "Mara Voss"]
    with pytest.raises(OlfError, match="can be .* or .*: give id"):
        change(entries=[{"kind": "character", "name": "Mara", "description": "Who?"}])


def test_entries_that_go(root: Path, change: Change) -> None:
    whole(change)
    with pytest.raises(OlfError, match="char/mira is still in e01/s01"):
        change(entries=[MIRA | {"remove": True}])
    done = change(entries=[{"kind": "prop", "name": "Oil can", "remove": True}])
    assert done["props"] == [] and not (root / "bible/props/oil-can").exists()
    # Another script: the cliff had only its name from the old one, so it goes with it.
    script = "INT. LAMP ROOM - DAY\n\n[MS 35mm 3s] A door opens.\n"
    done = change(entries=[MIRA | {"remove": True}], episode={"id": "e01", "script": script})
    assert done["characters"] == [] and [p["id"] for p in done["places"]] == ["loc/lamp-room"]
    assert errors(root) == []


def test_the_length_of_a_line_stays_when_the_plan_is_written_again(
    root: Path, thread: str, change: Change
) -> None:
    """Bug fixed before release (first occurrence, found in a real test, COREPRODUC-1042): the plan
    gave the script back with no tag at a line, so the next change of the script lost its length."""
    script = (
        "EXT. BENCH - DAY\n\nRAVI\n(tired)\n[CU 85mm 4s] You came.\n\nASHA\nYou knew I would.\n"
    )
    change(episode={"script": script})
    (now,) = plan.change(load(root), thread=thread)["episodes"]
    assert "RAVI\n(tired)\n[CU 85mm 4s] You came." in now["script"]
    assert "ASHA\nYou knew I would." in now["script"]  # as the rules make it: no tag
    (again,) = change(episode={"id": "e01", "script": now["script"]})["episodes"]
    assert [one["tag"] for one in again["shots"]] == [one["tag"] for one in now["shots"]]


def test_a_new_film_gets_no_notes_of_a_removed_one(root: Path, change: Change) -> None:
    """Bug fixed before release (found in a review, 0 reports, COREPRODUC-1042): it got the number of
    the film that was gone, so an agent answered about the wrong shot."""
    whole(change)
    script = "INT. SHED - DAY\n\n[WS 24mm 2s] A dry goat.\n"
    for title in ("Two", "Three"):
        new = "e02" if title == "Two" else "e03"
        change(episode={"id": new, "title": title, "script": script})
    # Nobody wrote about it: its number is free again.
    change(episode={"id": "e03", "remove": True})
    change(episode={"id": "e03", "title": "Three again", "script": script})
    by = {"role": "director", "name": ""}
    post(load(root), by=by, text="The goat is too fat", shot="e03/s01/sh010")
    change(episode={"id": "e03", "remove": True})
    with pytest.raises(OlfError, match="no episode e03: use e01, e02, e04"):
        change(episode={"id": "e03", "title": "Another film", "script": script})
    done = change(episode={"id": "e04", "title": "Another film", "script": script})
    assert "new episode: e04" in done["changed"]
    assert next_episode(load(root)) == "e05" == add_episode(load(root), "By hand")


def test_an_episode_that_nobody_wants_goes(root: Path, change: Change, engine: Engine) -> None:
    """Missing until v0.5.2 (found in a real test, COREPRODUC-1042): "forget the short version"."""
    whole(change)
    with pytest.raises(OlfError, match="e01 is the only one here"):
        change(episode={"id": "e01", "remove": True})
    short = "INT. SHED - DAY\n\n[WS 24mm 2s] A dry goat.\n\nANN\nTourists.\n"
    change(episode={"id": "e02", "title": "The short", "script": short})
    before = {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    with pytest.raises(OlfError, match="give its id and remove: true"):  # what an agent tried first
        change(episode={"id": "e02", "script": ""})
    with pytest.raises(OlfError, match="no such episode to remove: the show has e01, e02"):
        change(episode={"id": "e03", "remove": True})
    render(load(root), "e01/s01/sh010", kind="keyframe", yes=True, engine=engine)
    with pytest.raises(OlfError, match="e01 stays: it has takes"):
        change(episode={"id": "e01", "remove": True})
    was = [line for line in errors(root) if "char/ann" not in line]  # Mira has no picture yet
    done = change(episode={"id": "e02", "remove": True})  # also in a show with takes
    # The people and places that only its script had made go with it, and the rest is as it was.
    assert done["changed"] == ["removed e02", "removed char/ann", "removed loc/shed"]
    assert [one["id"] for one in done["episodes"]] == ["e01"] and errors(root) == was
    assert not (root / "episodes/e02/episode.yaml").exists()
    left = [p for p in before if p.is_file() and "e02" not in p.parts]
    assert all(p.read_bytes() == before[p] for p in left if p.name != "olf.lock")
    assert "new episode: e02" in change(episode={"id": "e02", "script": short})["changed"]


def test_a_new_script_keeps_what_a_person_gave(
    root: Path, thread: str, change: Change, engine: Engine
) -> None:
    """Bug fixed before release (found in a review): Mira went with the picture of the person."""
    names = ("MIRA", "TOM", "ANN", "BO", "KIM")
    script = "INT. LAMP ROOM - DAY\n\n" + "\n".join(f"{name}\nHello.\n" for name in names)
    change(episode={"script": script})
    replace_sheet(load(root), "char/mira", base64.b64encode(png("#36c")).decode())
    set_voice(load(root), "char/tom", "voice-1", "Old man")
    add_character(load(root), "Nora", "")  # from the form: no script had her
    people = root / "bible/characters"
    (people / "bo/ideas.txt").write_text("A limp?", encoding="utf-8")
    with (people / "kim/kim.yaml").open("a", encoding="utf-8") as own:
        own.write("# Ask Ann about her\n")
    sheet = (people / "mira/sheet.png").read_bytes()
    done = change(episode={"id": "e01", "script": "[WS 24mm 3s] The sea is calm."})
    kept = ["char/bo", "char/kim", "char/mira", "char/nora", "char/tom"]
    assert [c["id"] for c in done["characters"]] == kept
    assert "removed char/ann" in done["changed"] and "removed loc/lamp-room" in done["changed"]
    assert (people / "mira/sheet.png").read_bytes() == sheet
    # Also in a show with takes, and an agent that takes her out itself leaves the picture there.
    render(load(root), "e01/s01/sh010", kind="keyframe", yes=True, engine=engine)
    change(episode={"id": "e02", "script": "[WS 24mm 3s] A boat."})
    assert sorted(load(root).of_kind("character")) == kept


def test_an_entry_stays_while_a_file_does_not_read(root: Path, thread: str, change: Change) -> None:
    """Bug fixed before release (first occurrence, found in a review of the page World): a scene
    with a typing error names Ann, and nobody saw it, so she went."""
    for episode in ("e01", "e02"):
        change(episode={"id": episode, "script": "INT. LAMP ROOM - DAY\n\nANN\nHello.\n"})
    scene = root / "episodes/e02/scenes/s01.yaml"
    scene.write_text(f"{scene.read_text()}\nprops: [prop/rope\n")
    change(episode={"id": "e01", "script": "[WS 24mm 3s] The sea is calm."})
    assert "char/ann" in load(root).docs
    out = {"kind": "character", "name": "Ann", "remove": True}
    with pytest.raises(OlfError, match="it can use char/ann: episodes/e02/scenes/s01.yaml"):
        change(entries=[out])


def test_the_picture_of_a_removed_entry_stays(root: Path, thread: str, change: Change) -> None:
    row = note(root, "", ("her.png", png("#36c")), thread=thread)["message"]["files"][0]
    given = [
        {"kind": kind, "name": name, "description": WORDS, "picture": row["id"]}
        for kind, name in (("character", "Mira"), ("location", "Cliff"), ("prop", "Oil can"))
    ]
    change(entries=given)
    gone = [{"kind": one["kind"], "name": one["name"], "remove": True} for one in given]
    assert (
        "removed char/mira; bible/characters/mira/sheet.png stay" in change(entries=gone)["changed"]
    )
    kept = ("characters/mira/sheet.png", "locations/cliff/main.png", "props/oil-can/main.png")
    old = {name: (root / "bible" / name).read_bytes() for name in kept}
    assert not [doc for doc in load(root).docs if doc.startswith(("char/", "loc/", "prop/"))]
    done = change(entries=given)  # they come back under their names, and no file is written over
    assert [done[key][0]["id"] for key in ("characters", "places", "props")] == [
        "char/mira",
        "loc/cliff",
        "prop/oil-can",
    ]
    assert {name: (root / "bible" / name).read_bytes() for name in kept} == old
    assert errors(root) == []
    # Mira comes back with another picture: it gets a name of its own.
    row = note(root, "", ("other.png", png("#c63")), thread=thread)["message"]["files"][0]
    change(entries=[given[0] | {"remove": True, "picture": None}])
    change(entries=[given[0] | {"picture": row["id"]}])
    sheet = load(root).docs["char/mira"].data["sheet"]
    assert (root / "bible/characters/mira" / sheet).read_bytes() == png("#c63")
    assert {name: (root / "bible" / name).read_bytes() for name in kept} == old


def test_words_that_a_person_saves_meanwhile_stay(
    root: Path, change: Change, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed before release (found in a review): the plan wrote the old words over them."""
    whole(change)
    real, words = plan._check, "The words of the person."

    def meanwhile(*args: Any) -> None:
        set_entry(load(root), "char/mira", description=words)
        real(*args)

    monkeypatch.setattr(plan, "_check", meanwhile)
    with pytest.raises(OlfError, match="mira.yaml changed while you wrote, so nothing is written"):
        change(title="Other", entries=[{"kind": "character", "id": "char/mira", "name": "Mia"}])
    p = load(root)
    assert p.docs["char/mira"].data["description"] == words and p.manifest["title"] == "Lamp Oil"
    change(title="Other")  # the words of the person are in no file that this changes
    assert load(root).docs["char/mira"].data["description"] == words


def test_words_that_a_person_saves_between_two_files_stay(
    root: Path, change: Change, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed before release (found in a review): all files were checked first, then written."""
    whole(change)
    change(entries=[{"kind": "character", "name": "Bo", "description": WORDS}])
    before, swap, words = files(root), plan.swap, "The words of the person."

    def meanwhile(draft: Path, target: Path) -> None:
        if target.name == "bo.yaml" and words not in str(files(root)):
            set_entry(load(root), "char/mira", description=words)
        swap(draft, target)

    monkeypatch.setattr(plan, "swap", meanwhile)
    with pytest.raises(OlfError, match="mira.yaml changed while you wrote, so nothing is written"):
        change(
            entries=[{"kind": "character", "id": f"char/{k}", "name": "X"} for k in ("bo", "mira")]
        )
    assert load(root).docs["char/mira"].data["description"] == words
    mira = "bible/characters/mira/mira.yaml"
    assert files(root) | {mira: b""} == before | {mira: b""}


def test_a_person_uses_a_character_that_the_plan_takes_out(
    root: Path, change: Change, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed before release (found in a review): the scene then named a character of no file."""
    change(entries=[MIRA], episode={"script": "[WS 24mm 3s] The sea is calm."})
    real = plan._check

    def meanwhile(*args: Any) -> None:
        monkeypatch.setattr(plan, "_check", real)
        set_scene_cast(load(root), "e01/s01", ["char/mira"])
        real(*args)

    monkeypatch.setattr(plan, "_check", meanwhile)
    with pytest.raises(OlfError, match="the show changed while you wrote, so nothing is written"):
        change(entries=[MIRA | {"remove": True}])
    assert "char/mira" in load(root).docs and "unknown reference" not in str(errors(root))


def test_a_title_is_no_script(root: Path, change: Change) -> None:
    whole(change)
    delete_item(load(root), "e01/s02")  # nothing uses the cliff now, which had only its name
    done = change(title="Love scenes, part 2")
    assert [p["id"] for p in done["places"]] == ["loc/cliff", "loc/lamp-room"]


def test_anime_camerawork_goes_with_the_anime_look(root: Path, change: Change) -> None:
    change(entries=[MIRA], episode={"script": SCRIPT})
    shot = "e01/s01/sh030"
    assert load(root).docs[shot].data["camera"]["template"] == "cam/kuchipaku-hold"
    change(look={"medium": "Live-action"})
    assert "template" not in load(root).docs[shot].data["camera"]


def test_what_is_made_does_not_change(root: Path, change: Change, engine: Engine) -> None:
    whole(change)
    cast.draw(load(root), engine=engine, yes=True)
    render(load(root), "e01/s01/sh010", kind="keyframe", yes=True, engine=engine)
    before = files(root)
    for given, tool in (
        ({"look": {"medium": "3D animation"}}, "vinci.olf_recast"),
        ({"frame": "1:1"}, "the show has takes"),
        ({"entries": [MIRA | {"description": "Young."}]}, "vinci.olf_recast"),
        ({"entries": [{"kind": "prop", "name": "Oil can", "remove": True}]}, "vinci.olf_recast"),
        ({"episode": {"id": "e01", "script": SCRIPT}}, "vinci.olf_retake"),
    ):
        with pytest.raises(OlfError, match=tool):
            change(**given)
    assert files(root) == before
    # The same values again are no change, so an agent can send its whole plan.
    done = change(
        title="Lamp Oil 2",
        frame="9:16",
        look={"medium": "Stop-motion"},
        entries=[MIRA, {"kind": "character", "name": "Tom", "description": "A boy."}],
        episode={"id": "e02", "title": "Day", "script": "[WS 24mm 3s] Tom runs."},
    )
    assert done["title"] == "Lamp Oil 2" and len(done["characters"]) == 2
    assert [e["made"] for e in done["episodes"]] == [True, False]
    change(episode={"id": "e02", "script": "[WS 24mm 3s] Tom sleeps."})  # nothing of it is made
    assert change()["episodes"][1]["shots"][0]["words"] == "Tom sleeps."


def test_a_plan_waits_while_its_pictures_are_drawn(root: Path, change: Change) -> None:
    whole(change)
    with at_work(root, [("e01/s01/sh010", "keyframe")]):
        assert renders_now(root)
        for given in ({"frame": "1:1"}, {"episode": {"id": "e01", "script": SCRIPT}}):
            with pytest.raises(OlfError, match="drawn now"):
                change(**given)
        change(title="Still possible")
    assert not renders_now(root)
    change(frame="1:1")


def test_two_writers_at_once(root: Path, change: Change) -> None:
    names = [f"Person {chr(65 + n)}" for n in range(6)]
    failed: list[Exception] = []

    def write(name: str) -> None:
        try:
            change(entries=[{"kind": "character", "name": name, "description": WORDS}])
        except Exception as exc:  # noqa: BLE001 - the test says which
            failed.append(exc)

    work = [threading.Thread(target=write, args=(name,)) for name in names]
    [one.start() for one in work]
    [one.join() for one in work]
    assert failed == []
    assert sorted(c["name"] for c in change()["characters"]) == names


# The text files of a note


def test_a_script_as_a_file(root: Path, thread: str, change: Change) -> None:
    text = "\ufeff" + SCRIPT.replace("\n", "\r\n")
    sent = note(root, "Use it", ("Lamp.fountain", text.encode()), thread=thread)["message"]
    (row,) = sent["files"]
    assert (row["type"], row["name"]) == ("text/plain", "Lamp.fountain")
    assert (root / f"threads/files/{row['id'][6:]}.txt").read_bytes() == text.encode()
    done = change(episode={"script_file": row["id"][:20]})
    assert len(done["episodes"][0]["shots"]) == 4
    seen = engine_threads.threads(root)[0]["messages"][-1]["files"]
    assert seen[0] | {"file": ""} == row | {"file": ""} and seen[0]["file"].endswith(".txt")

    picture = note(root, "Her", ("a.png", png()), thread=thread)["message"]["files"][0]
    with pytest.raises(OlfError, match="a.png is not a text file"):
        change(episode={"id": "e01", "script_file": picture["id"]})
    with pytest.raises(OlfError, match="Lamp.fountain is not a picture"):
        change(entries=[MIRA | {"picture": row["id"]}])


def test_a_long_script(root: Path, thread: str, change: Change) -> None:
    line = "[MS 35mm 2s] The lamp turns one more time over the dark and quiet water.\n\n"
    script = "INT. LAMP ROOM - NIGHT\n\n" + line * 400
    row = note(root, "", ("long.txt", script.encode()), thread=thread)["message"]["files"][0]
    (episode,) = change(episode={"script_file": row["id"]})["episodes"]
    assert len(episode["shots"]) == plan.MOST_SHOTS
    assert episode["more_shots"] == 400 - plan.MOST_SHOTS
    assert change()["episodes"][0]["script"].endswith("characters)")  # not the whole of it
    assert len(load(root).of_kind("shot")) == 400


@pytest.mark.parametrize(
    ("name", "blob", "says"),
    [
        ("a.txt", b"\xff\xfe\x00x", "not plain text in UTF-8"),
        ("a.md", b"one\x00two", "it is not plain text"),
        ("a.txt", b"\n \n", "it is empty"),
        ("a.txt", ("é" * 200_001).encode(), "200,001 characters: at most 200,000"),
        ("a.html", b"<p>hello</p>", "a.html is not a file that a note takes"),
    ],
)
def test_a_wrong_text_file(root: Path, thread: str, name: str, blob: bytes, says: str) -> None:
    with pytest.raises(OlfError) as caught:
        note(root, "x", (name, blob), thread=thread)
    assert says in str(caught.value)
    assert not (folder(root) / "files").exists()


def test_an_older_app_reads_a_thread_with_a_text_file(root: Path) -> None:
    long = ("é" * 200_000).encode()
    sent = note(root, "Both", ("s.txt", long), ("a.png", png()))
    assert [f["type"] for f in sent["message"]["files"]] == ["image/png", "text/plain"]
    data = read(folder(root) / f"{sent['thread']}.yaml")
    (message,) = data["messages"]
    older = set(attachments.TYPES) - {attachments.TEXT}
    assert [f["type"] for f in message["files"]] == ["image/png"]  # each type that it knows
    assert all(f["type"] in older for f in message["files"]) and len(message["texts"]) == 1
    # A correction keeps both files, and a delete takes both with it.
    p = load(root)
    rows = [{"id": f["id"], "name": f["name"]} for f in sent["message"]["files"]]
    kept = check_files(p, rows, lambda _: None, sent["message"]["id"])
    by = {"role": "director", "name": ""}
    new = post(p, by=by, text="Yes", files=kept, replaces=sent["message"]["id"])
    assert new["message"]["files"] == sent["message"]["files"]
    engine_threads.delete(root, sent["thread"])
    assert list((folder(root) / "files").iterdir()) == []


# The pictures of the characters


@pytest.fixture
def paid(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The fake models have a price: the prompt of each request that ran. "Tom" fails first."""
    real, submit, ran = Engine.catalog, MockProvider.submit, list[str]()
    fails = {"Tom": 1}

    def priced(self: Any) -> Catalog:
        found = real(self)
        for model in found.models:
            model.pricing.amount = PRICE
        return found

    def counted(self: Any, req: Any) -> Any:
        prompt = str(req.inputs.get("prompt"))
        for name, left in fails.items():
            if f"sheet of {name}" in prompt and left:
                fails[name] -= 1
                raise RuntimeError("the model said no")
        ran.append(prompt)
        return submit(self, req)

    monkeypatch.setattr(Engine, "catalog", priced)
    monkeypatch.setattr(MockProvider, "submit", counted)
    return ran


TOM = {"kind": "character", "name": "Tom", "description": "A boy of 9 in a red cap."}


def test_draw_the_characters(root: Path, change: Change, engine: Engine, paid: list[str]) -> None:
    change(entries=[MIRA, TOM], episode={"script": SCRIPT})
    before = files(root)
    quote = cast.draw(load(root), engine=engine, dry_run=True)
    assert [c["character"] for c in quote["characters"]] == ["char/mira", "char/tom"]
    assert quote["total"] == pytest.approx(2 * PRICE) and quote["unpriced"] == []
    with pytest.raises(OlfError, match="Confirm the price"):
        cast.draw(load(root), engine=engine)
    with pytest.raises(OlfError, match="the price changed"):
        cast.draw(load(root), engine=engine, yes=True, max_total=PRICE)
    assert files(root) == before and paid == []

    done = cast.draw(load(root), engine=engine, yes=True, max_total=quote["total"])
    mira, tom = done["characters"]
    assert mira["file"] == "bible/characters/mira/sheet.png" and mira["error"] == ""
    assert "the model said no" in tom["error"] and tom["file"] is None
    p = load(root)
    entry = p.lock[str(p.asset_id("sheet.png", p.docs["char/mira"].path.parent))]
    assert entry["source"] == "generated" and entry["license"]
    assert "four times side by side" in paid[0] and WORDS in paid[0] and "2D anime" in paid[0]

    # Again: only Tom, and nothing is paid twice.
    quote = cast.draw(load(root), engine=engine, dry_run=True)
    assert [(c["character"], c["amount"]) for c in quote["characters"]] == [("char/tom", PRICE)]
    cast.draw(load(root), engine=engine, yes=True, max_total=quote["total"])
    assert len(paid) == 2 and errors(root) == []
    assert cast.draw(load(root), engine=engine, dry_run=True)["characters"] == []


def test_the_result_of_a_lost_run_costs_nothing(
    root: Path, change: Change, engine: Engine, paid: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    change(entries=[MIRA])
    with monkeypatch.context() as broken:
        broken.setattr(cast, "set_sheet", lambda *_: (_ for _ in ()).throw(OSError("disk full")))
        done = cast.draw(load(root), engine=engine, yes=True)
    assert done["characters"][0]["error"] == "disk full" and len(paid) == 1
    quote = cast.draw(load(root), engine=engine, dry_run=True)
    assert quote["total"] == 0 and quote["characters"][0]["made"]
    cast.draw(load(root), engine=engine, yes=True, max_total=0)
    assert len(paid) == 1 and errors(root) == []


def test_other_words_for_a_drawn_character(
    root: Path, change: Change, engine: Engine, paid: list[str]
) -> None:
    change(entries=[MIRA])
    cast.draw(load(root), engine=engine, yes=True)
    red = MIRA | {"description": WORDS.replace("yellow", "red")}
    (mira,) = change(entries=[red])["characters"]
    assert mira["draw"] == "again" and mira["picture"] == "bible/characters/mira/sheet.png"
    done = cast.draw(load(root), engine=engine, yes=True)
    assert done["characters"][0]["again"]
    assert "red coat" in paid[1] and "The attached picture is the sheet of this person" in paid[1]
    home = root / "bible/characters/mira"
    assert read(home / "mira.yaml")["sheet"] == "sheet-2.png"
    assert (home / "sheet.png").is_file()  # it was paid for
    assert change()["characters"][0].get("draw") is None
    # The agent sees that a picture fits the new words.
    done = change(entries=[red | {"description": red["description"] + " She smiles."}])
    assert done["characters"][0]["draw"] == "again"
    done = change(entries=[red | {"description": "She smiles.", "picture": "keep"}])
    assert done["characters"][0].get("draw") is None and len(paid) == 2


def test_a_picture_that_the_director_gave_stays(
    root: Path, thread: str, change: Change, engine: Engine, paid: list[str]
) -> None:
    row = note(root, "Mira", ("her.png", png("#36c")), thread=thread)["message"]["files"][0]
    place = {"kind": "location", "name": "Cliff", "description": "White.", "picture": row["id"]}
    (mira,) = change(entries=[MIRA | {"picture": row["id"]}, place])["characters"]
    assert mira["picture"] == "bible/characters/mira/sheet.png" and "draw" not in mira
    assert (root / mira["picture"]).read_bytes() == png("#36c")
    assert change()["places"][0]["picture"] == "bible/locations/cliff/main.png"
    (mira,) = change(entries=[MIRA | {"description": "Other words."}])["characters"]
    assert "draw" not in mira
    assert cast.draw(load(root), engine=engine, yes=True)["characters"] == [] and paid == []
    with pytest.raises(OlfError, match="no drawn picture to keep"):
        change(entries=[MIRA | {"picture": "keep"}])
    # Another picture in place of it, also for the place.
    row = note(root, "", ("b.png", png("#fff")), thread=thread)["message"]["files"][0]
    done = change(entries=[MIRA | {"picture": row["id"]}, place | {"picture": row["id"]}])
    assert done["characters"][0]["picture"] == "bible/characters/mira/sheet-2.png"
    assert (root / "bible/locations/cliff/main.png").read_bytes()[:4] == b"\x89PNG"
    assert errors(root) == []


def test_a_picture_of_a_removed_character_stays_when_it_was_paid(
    root: Path, change: Change, engine: Engine, paid: list[str]
) -> None:
    change(entries=[MIRA])
    cast.draw(load(root), engine=engine, yes=True)
    change(entries=[MIRA | {"remove": True}])
    assert (root / "bible/characters/mira/sheet.png").is_file()
    assert load(root).of_kind("character") == {} and errors(root) == []
    # She can come back, and her picture with the same words is not paid again.
    assert change(entries=[MIRA])["characters"][0]["id"] == "char/mira" and errors(root) == []
    assert cast.draw(load(root), engine=engine, dry_run=True)["total"] == 0
    cast.draw(load(root), engine=engine, yes=True, max_total=0)
    assert len(paid) == 1 and errors(root) == []


def test_a_picture_that_comes_while_the_model_draws(
    root: Path,
    thread: str,
    change: Change,
    engine: Engine,
    paid: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    change(entries=[MIRA])
    row = note(root, "", ("her.png", png("#0f0")), thread=thread)["message"]["files"][0]
    real = cast.run_one

    def slow(*args: Any, **opts: Any) -> Any:
        done = real(*args, **opts)
        if not opts.get("dry_run"):
            again = cast.draw(load(root), engine=engine, dry_run=True)
            assert again["running"]  # another window waits
            with pytest.raises(OlfError, match="drawn now") as caught:
                cast.draw(load(root), engine=engine, yes=True)
            assert caught.value.status == 409
            change(entries=[MIRA | {"picture": row["id"]}])
        return done

    monkeypatch.setattr(cast, "run_one", slow)
    done = cast.draw(load(root), engine=engine, yes=True)
    assert done["characters"][0]["file"] is None and not done["characters"][0]["error"]
    sheet = root / "bible/characters/mira/sheet.png"
    assert sheet.read_bytes() == png("#0f0") and read(sheet.with_name("mira.yaml"))["sheet"]
    assert not cast.draw(load(root), engine=engine, dry_run=True)["running"]


def test_a_new_look_of_the_show_comes_before_new_pictures_of_the_people(
    root: Path, change: Change, engine: Engine
) -> None:
    """``next_ones``. Bug fixed before release (found with a real agent, 0 reports, COREPRODUC-1044):
    after the shots had the new look, the plan went back to the characters."""
    whole(change)
    cast.draw(load(root), engine=engine, yes=True)
    render_batch(load(root), "e01", mode="keyframes", yes=True, engine=engine)
    style = root / "bible/style.yaml"
    style.write_text(style.read_text(encoding="utf-8").replace("Stop-motion", "Watercolour"))
    mira = "char/mira"
    assert cast.next_ones(load(root)) == {mira: "again"}  # each picture is old: she comes first
    render_batch(load(root), "e01", mode="stale", yes=True, engine=engine)
    p = load(root)
    assert cast.wants(p, mira) == "again" and cast.next_ones(p) == {}  # World still offers it
    assert cast.draw(p, engine=engine, dry_run=True)["characters"] == []
    assert change()["next"].startswith("when they are good, ask for the approval of e01/s01/sh010/")
    for take in p.of_kind("take"):
        if not stale(p, take):
            set_take(load(root), take, status="rejected")
    assert cast.next_ones(load(root)) == {mira: "again"}  # nobody wants these: draw her first


def test_from_the_plan_to_the_first_pictures(
    root: Path, change: Change, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    whole(change)
    cast.draw(load(root), engine=engine, yes=True)
    first = ("e01/s01/sh010", "keyframe")
    with at_work(root, [first]):  # another window draws it now
        plan = render_batch(load(root), "e01", mode="keyframes", dry_run=True, engine=engine)
    assert len(plan["jobs"]) == 3 and first[0] not in [job["shot"] for job in plan["jobs"]]
    other = at_work(root, [first])

    def slow(*given: Any, **asked: Any) -> Any:  # and here it starts while this plan is made
        if given[1] == first[0]:
            other.__enter__()
        return render(*given, **asked)

    with monkeypatch.context() as here:
        here.setattr(batch, "render", slow)
        again = render_batch(load(root), "e01", mode="keyframes", dry_run=True, engine=engine)
    other.__exit__(None, None, None)
    assert again["jobs"] == plan["jobs"]
    done = render_batch(load(root), "e01", mode="keyframes", yes=True, engine=engine)
    assert not any(job.get("error") for job in done["jobs"]) and len(done["takes"]) == 8
    seen = change()
    assert seen["episodes"][0]["made"]
    assert seen["next"].startswith("when they are good, ask for the approval of e01/s01/sh010/")
    assert "the show has takes" in seen["allowed"]["fixed"]

"""The world of a show: its entries, and the threads about them (vinci_olf.world, COREPRODUC-1024)."""

from __future__ import annotations

import hashlib
import io
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from ruamel.yaml import YAML
from vinci_daemon import olf_agents
from vinci_olf import OlfError, entries, load, validate
from vinci_olf.api import summary
from vinci_olf.cast import main_picture
from vinci_olf.project import stamp
from vinci_olf.threads import brings, post, threads
from vinci_olf.world import face

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401
from test_olf_threads import Call, call, client, director, listed, path  # noqa: F401

DIRECTOR = {"role": "director", "name": ""}
SHEET = "bible/characters/mira/sheet.png"


def test_a_lost_picture_does_not_empty_the_page(path: str) -> None:  # noqa: F811
    """Bug fixed (found with this page, each show with a lost picture): the shots of such a show do
    not resolve, so each character, place and thing said "0 shots"."""
    before = {row["id"]: row for rows in summary(load(path))["bible"].values() for row in rows}
    assert before["char/mira"]["used_in"] and before["loc/lighthouse"]["used_in"]
    (Path(path) / SHEET).unlink()
    show_now = summary(load(path))
    after = {row["id"]: row for rows in show_now["bible"].values() for row in rows}
    assert any(shot["error"] for shot in show_now["shots"].values())
    for entry in ("char/mira", "loc/lighthouse"):
        assert after[entry]["used_in"] == before[entry]["used_in"]


def test_a_thread_is_about_an_entry(client: TestClient, path: str) -> None:  # noqa: F811
    body = {"path": path, "text": "Give her a yellow coat", "entry": "char/mira"}
    about = [{"entry": "char/mira", "part": "from the side"}]
    posted = client.post("/olf/threads", json=body | {"about": about})
    assert posted.status_code == 200, posted.text
    (row,) = listed(client, path)
    assert row["entry"] == "char/mira" and row["messages"][0]["about"] == about
    assert brings(row) is None  # it is not about the whole show
    (shown,) = client.get("/olf/activity", params={"path": path}).json()["threads"]
    assert (shown["entry"], shown["entry_name"]) == ("char/mira", "Mira Sol")
    assert shown["picture"] == SHEET

    world = client.post("/olf/threads", json={"path": path, "text": "Add a cat", "entry": "world"})
    assert world.status_code == 200
    for wrong in ({"entry": "char/nobody"}, {"entry": "voice/mira"}, {"entry": "../mira"}):
        answer = client.post("/olf/threads", json={"path": path, "text": "Hm"} | wrong)
        assert answer.status_code == 400 and "no entry" in answer.json()["detail"]
    for wrong_about in ([{"entry": "char/nobody"}], ["char/mira"], [{}] * 21):
        answer = client.post("/olf/threads", json=body | {"about": wrong_about})
        assert answer.status_code == 400


def test_an_older_version_shows_a_thread_about_an_entry(path: str) -> None:  # noqa: F811
    """Version 0.5.1 hides a thread with a field of another shape. The two new fields are none that
    it checks, so it shows the words."""
    known = {"id", "title", "created", "settled_at", "episode", "messages", "last_cite"}
    message = {"id", "by", "created", "hidden", "parts", "cites"}
    about = [{"entry": "style", "part": ""}]
    made = post(load(path), by=DIRECTOR, text="Warmer", entry="style", about=about)
    file = Path(path) / "threads" / f"{made['thread']}.yaml"
    data = YAML(typ="safe").load(file.read_text())
    assert set(data) == known | {"entry"} and set(data["messages"][0]) == message | {"about"}
    assert threads(path)[0]["entry"] == "style"
    file.write_text(file.read_text().replace("entry: style\n", "entry: 7\n", 1))
    assert not threads(path)  # a field of another type, by hand


def test_the_face_of_an_entry(path: str) -> None:  # noqa: F811
    root = Path(path)
    assert face(root, "char/mira") == {"name": "Mira Sol", "picture": SHEET, "views": False}
    assert face(root, "char/nobody") == {}
    with pytest.raises(OlfError):
        post(load(path), by=DIRECTOR, text="Hm", entry="cam/x")


def test_the_agent_knows_what_the_note_is_about(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
) -> None:
    about = [{"entry": "char/mira", "part": "from the side"}]
    thread = note("Give her a yellow coat", entry="char/mira", about=about)
    wait(show, thread)
    ((text,),) = prompts(show[2], thread).values()
    assert 'about "char/mira" of the show\'s world' in text
    assert 'Points at "char/mira" of the show\'s world: "from the side"' in text
    world = note("Who is missing?", entry="world")
    wait(show, world)
    ((text,),) = prompts(show[2], world).values()
    assert olf_agents.ABOUT_WORLD in text


CAT = "A grumpy black cat with one torn ear. He walks two steps behind Mira."


def png(color: str = "#c90", size: tuple[int, int] = (32, 18)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, "PNG")
    return out.getvalue()


def proposal(client: TestClient, path: str, made: dict[str, Any]) -> dict[str, Any]:  # noqa: F811
    rows = [m for row in listed(client, path) for m in row["messages"] if m["id"] == made["id"]]
    return rows[0]["proposal"]  # type: ignore[no-any-return]


def attach(client: TestClient, path: str, blob: bytes, **body: Any) -> tuple[str, str]:  # noqa: F811
    """A director's note with one picture: its thread, and the ID of the file."""
    up = client.post("/assets", files={"file": ("me.png", blob, "image/png")})
    assert up.status_code == 200, up.text
    digest = hashlib.sha256(blob).hexdigest()
    row = {"id": f"asset/{digest}", "name": "me.png"}
    made = client.post("/olf/threads", json={"path": path, "text": "", "files": [row]} | body)
    assert made.status_code == 200, made.text
    return made.json()["thread"], row["id"]


def test_something_new_is_words_only(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    thread = director(client, path, text="Add a grumpy cat")["thread"]
    says = {"thread": thread, "text": "This is Soot. Is he right?"}
    new = {"do": "add", "kind": "character", "name": "Soot", "changes": {"description": CAT}}
    for wrong in ({"thread": ""}, {"thread": "th-000000000000"}, {"name": ""}, {"changes": None}):
        with pytest.raises(OlfError):
            entries.work(load(path), engine=None, **new | says | wrong)
    assert "char/soot" not in load(path).docs
    made = call("world", **new | says)
    assert made["entry"] == "char/soot" and proposal(client, path, made)["state"] == "open"
    shown = client.get("/olf/project", params={"path": path}).json()
    (soot,) = [row for row in shown["bible"]["character"] if row["id"] == "char/soot"]
    assert soot["draw"] == "new" and soot["used_in"] == []
    # One that no shot has stops nothing: the show has no error, and the page no fault.
    assert not [i for i in shown["issues"] if i["level"] == "error"] and shown["faults"] == []

    # Version 0.5.1 has no such proposal: it reads the words (``threads._renamed``).
    file = YAML(typ="safe").load((Path(path) / "threads" / f"{thread}.yaml").read_text())
    assert "proposal" not in file["messages"][-1] and file["messages"][-1]["offer"]["kind"] == "new"

    body = {"path": path, "entries": ["char/soot"]}
    quote = client.post("/olf/cast", json=body | {"dry_run": True}).json()
    assert [row["character"] for row in quote["characters"]] == ["char/soot"]
    done = client.post("/olf/cast", json=body | {"yes": True, "max_total": quote["total"]}).json()
    assert done["characters"][0]["file"] == "bible/characters/soot/sheet.png"
    assert proposal(client, path, made)["state"] == "used"
    # Only the press of the director takes somebody out.
    go = {"do": "remove", "thread": thread, "text": "May he go?"}
    assert "only the director's press" in call("world", do="remove", entry="char/soot")["error"]
    assert "char/mira is in" in call("world", entry="char/mira", **go)["error"]
    asked = call("world", entry="char/soot", **go)
    card = listed(client, path)[0]["messages"][-1]
    assert card["id"] == asked["message"] and card["proposal"]["kind"] == "delete"
    assert "char/soot" in load(path).docs
    body = {"path": path, "thread": thread, "message": card["id"]}
    pressed = client.post("/olf/step", json=body)
    assert pressed.status_code == 200, pressed.text
    assert "char/soot" not in load(path).docs and proposal(client, path, made)["state"] == "stale"


def test_draw_a_place_and_a_thing(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    """Only the entries of the call, each kind with a picture of its own form."""
    thread = director(client, path, text="A cellar, and a rope")["thread"]
    for kind, name in (("location", "Cellar"), ("prop", "Rope")):
        words = {"description": f"An old {name.lower()}."}
        call("world", do="add", kind=kind, name=name, changes=words, thread=thread, text="Here.")
    body = {"path": path, "entries": ["loc/cellar", "prop/rope", "char/mira"]}
    done = client.post("/olf/cast", json=body | {"yes": True}).json()["characters"]
    assert [row["file"] for row in done] == [
        "bible/locations/cellar/main.png",
        "bible/props/rope/main.png",
    ]
    p = load(path)
    assert not [i for i in validate(p) if i.level == "error"]
    assert p.docs["loc/cellar"].data["references"] == {"main": "main.png"}
    # Other words offer the drawing again; the first picture stays in the folder.
    call("world", do="words", entry="loc/cellar", changes={"description": "A dry cellar."})
    again = client.post("/olf/cast", json=body | {"yes": True}).json()["characters"]
    assert [(row["character"], row["again"]) for row in again] == [("loc/cellar", True)]
    assert load(path).docs["loc/cellar"].data["references"] == {"main": "main-2.png"}
    assert (Path(path) / "bible/locations/cellar/main.png").is_file()
    wrong = client.post("/olf/cast", json=body | {"entries": ["char/nobody"], "yes": True})
    assert wrong.status_code == 400 and "no entry char/nobody" in wrong.json()["detail"]


def test_words_that_make_a_take_old_go_to_recast(call: Call, path: str) -> None:  # noqa: F811
    """``path`` has a take with Mira, and none with the fox mask alone."""
    with pytest.raises(OlfError, match="vinci.olf_recast"):
        entries.work(
            load(path), engine=None, do="words", entry="char/mira", changes={"description": "Tall."}
        )
    thread_free = entries.work(load(path), engine=None)["entries"]
    assert {"char/mira", "loc/lighthouse"} <= {row["entry"] for row in thread_free}


def test_the_persons_own_picture(client: TestClient, path: str) -> None:  # noqa: F811
    """With no agent: Vinci asks, the director says yes, and can take it back."""
    blob = png()
    thread, file = attach(client, path, blob, entry="char/mira")
    ask = {"path": path, "thread": thread}
    made = client.post("/olf/world/picture", json=ask | {"entry": "char/mira", "file": file}).json()
    row = proposal(client, path, made)
    assert row["state"] == "open" and row["was"] == "sheet.png"
    assert (Path(path) / row["src"]).read_bytes() == blob
    old = (Path(path) / SHEET).read_bytes()
    takes = {take: doc.data for take, doc in load(path).of_kind("take").items()}

    press = ask | {"message": made["id"]}
    for _ in range(2):  # a second press changes nothing
        done = client.post("/olf/world/picture", json=press).json()["proposal"]
        assert done["state"] == "used"
        p = load(path)
        assert p.docs["char/mira"].data["sheet"] == "sheet-2.png"
        assert (Path(path) / "bible/characters/mira/sheet-2.png").read_bytes() == blob
    assert not [i for i in validate(p) if i.level == "error"]
    assert (Path(path) / SHEET).read_bytes() == old
    assert {take: doc.data for take, doc in p.of_kind("take").items()} == takes
    back = client.post("/olf/world/picture", json=press | {"undo": True}).json()["proposal"]
    assert back["state"] == "open" and load(path).docs["char/mira"].data["sheet"] == "sheet.png"
    client.post("/olf/world/picture", json=press)  # and again: the same file, not a third one
    assert load(path).docs["char/mira"].data["sheet"] == "sheet-2.png"

    # A newer picture takes the place: the first offer is old then.
    thread, file = attach(client, path, png("#09c"), entry="char/mira")
    ask = {"path": path, "thread": thread}
    newer = client.post(
        "/olf/world/picture", json=ask | {"entry": "char/mira", "file": file}
    ).json()
    client.post("/olf/world/picture", json=ask | {"message": newer["id"]})
    assert proposal(client, path, made)["state"] == "stale"
    late = client.post("/olf/world/picture", json=press | {"undo": True})
    assert late.status_code == 409


def test_a_picture_for_a_thing_and_a_wrong_file(client: TestClient, path: str) -> None:  # noqa: F811
    thread, file = attach(client, path, png(), entry="prop/fox-mask")
    ask = {"path": path, "thread": thread}
    for wrong in ({"entry": "style"}, {"entry": "char/nobody"}, {"file": "asset/" + "0" * 64}):
        body = ask | {"entry": "prop/fox-mask", "file": file} | wrong
        assert client.post("/olf/world/picture", json=body).status_code == 400
    was = load(path).docs["prop/fox-mask"].data.get("references")
    body = ask | {"entry": "prop/fox-mask", "file": file}
    made = client.post("/olf/world/picture", json=body).json()
    client.post("/olf/world/picture", json=ask | {"message": made["id"]})
    now = load(path).docs["prop/fox-mask"].data["references"]
    assert now != was and "main.png" in (now.values() if isinstance(now, dict) else now)
    client.post("/olf/world/picture", json=ask | {"message": made["id"], "undo": True})
    assert (load(path).docs["prop/fox-mask"].data.get("references") or {}) == (was or {})


def test_a_lost_picture_comes_back(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    root = Path(path)
    blob = (root / SHEET).read_bytes()
    lock = load(path).lock
    assert SHEET in {row["uri"] for row in lock.values()}  # its take keeps the hash
    copy = root / "threads" / "files" / f"{hashlib.sha256(blob).hexdigest()}.png"
    (root / SHEET).unlink()
    shown = client.get("/olf/project", params={"path": path}).json()
    if shown["faults"]:  # no copy on this computer: it has a place, a kind and a name
        assert shown["faults"] == [
            {
                "entry": "char/mira",
                "name": "Mira Sol",
                "kind": "picture",
                "file": SHEET,
                "why": f"missing file {SHEET}",
                "used_in": ["e02/s03/sh014", "e02/s03/sh015"],
            }
        ]
        # The agent still sees which shots have her.
        assert [row["shot"] for row in call("recast", entry="char/mira")["used_by"]] == [
            "e02/s03/sh014",
            "e02/s03/sh015",
        ]
        words = {"changes": {"description": "A sailor."}}
        assert (
            "propose the change" in call("world", do="words", entry="char/mira", **words)["error"]
        )
        assert "do find" in call("recast", entry="char/mira", **words)["error"]
        found = call("world", do="find", entry="char/mira")
        assert found["lost"] == [SHEET]
        copy.parent.mkdir(parents=True, exist_ok=True)
        copy.write_bytes(blob)
        assert call("world", do="find", entry="char/mira")["back"] == [SHEET]
    assert (root / SHEET).read_bytes() == blob
    assert client.get("/olf/project", params={"path": path}).json()["faults"] == []

    # A copy in the show from the start: the page says nothing.
    copy.parent.mkdir(parents=True, exist_ok=True)
    copy.write_bytes(blob)
    entries._LOOKED.clear()
    (root / SHEET).unlink()
    assert client.get("/olf/project", params={"path": path}).json()["faults"] == []
    assert (root / SHEET).read_bytes() == blob


def test_no_copy_of_a_lost_picture(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    """Forget it: the page then offers to draw a new one."""
    shutil.rmtree(Path(path) / "threads", ignore_errors=True)
    before = stamp(path)
    (Path(path) / SHEET).unlink()
    assert stamp(path) != before  # an open page sees it
    entries.load(path)
    call("world", do="forget", entry="char/mira")
    assert load(path).docs["char/mira"].data.get("sheet") is None
    assert SHEET not in {row["uri"] for row in load(path).lock.values()}


def test_another_picture_for_a_lost_one(client: TestClient, path: str) -> None:  # noqa: F811
    """No error stays: with one, no shot renders."""
    (Path(path) / SHEET).unlink()
    thread, file = attach(client, path, png(), entry="char/mira")
    ask = {"path": path, "thread": thread}
    made = client.post("/olf/world/picture", json=ask | {"entry": "char/mira", "file": file}).json()
    client.post("/olf/world/picture", json=ask | {"message": made["id"]})
    assert not [i for i in validate(load(path)) if i.level == "error"]


def test_a_value_of_a_wrong_type_is_a_fault_with_a_place(client: TestClient, path: str) -> None:  # noqa: F811
    """Bug fixed (found by a test of the start page, 0 reports): the show did not open at all."""
    homes = {"characters/mira/mira": "char/mira", "locations/lighthouse/lighthouse": "loc/lighthouse"}
    wrong = (5, "x", [[1]], ["x", 5], {"a": ["b"]})
    for home, entry in homes.items():
        file = Path(path) / f"bible/{home}.yaml"
        good = file.read_text()
        for field in ("description", "sheet", "sheets", "references", "variants", "likeness"):
            for value in wrong:
                data = YAML(typ="safe").load(good) | {field: value}
                with file.open("w") as out:
                    YAML(typ="safe").dump(data, out)
                got = client.get("/olf/project", params={"path": path})
                assert got.status_code == 200, (entry, field, value)
                if any(one["level"] == "error" for one in got.json()["issues"]) and value == 5:
                    assert entry in [one["entry"] for one in got.json()["faults"]], (field, value)
        file.write_text(good)


def test_a_file_that_vinci_cannot_read(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    file = Path(path) / "bible/characters/mira/mira.yaml"
    good = file.read_text()
    file.write_text(good + "description: [\n")
    (fault,) = client.get("/olf/project", params={"path": path}).json()["faults"]
    assert (fault["entry"], fault["name"], fault["kind"]) == ("char/mira", "Mira Sol", "file")
    assert len(fault["used_in"]) == 2  # who is in a shot does not need the file
    seen = call("world", do="file", entry="char/mira")
    assert seen["source"] == file.read_text() and "cannot read" in seen["why"]
    with pytest.raises(OlfError, match="nothing changed"):
        entries.work(load(path), engine=None, do="file", entry="char/mira", source="id: char/tom\n")
    assert file.read_text() == seen["source"]
    # The half line has a word: the thread of the note says that it goes.
    refused = call("world", do="file", entry="char/mira", source=good)["error"]
    assert "nothing changed. Words that go: description." in refused
    assert file.read_text() == seen["source"]
    thread = director(client, path, text="Repair it")["thread"]
    says = {"thread": thread, "text": "I took out the half line at the end."}
    assert call("world", do="file", entry="char/mira", source=good, **says)["back"] is True
    (row,) = listed(client, path)
    assert row["messages"][-1]["parts"] == [f"{says['text']}\n\nWords that go: description."]
    assert file.read_text() == good
    assert client.get("/olf/project", params={"path": path}).json()["faults"] == []


def test_the_text_of_a_repair_is_the_answer(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
) -> None:
    """One message in the thread. With no other words the agent needs no text: its last words are
    the answer then."""
    file = Path(show[1]) / "bible/characters/mira/mira.yaml"
    good = file.read_text()
    for wrong, said in (
        ("broken: [", "I took out a line that was not finished.\n\nWords that go: broken."),
        ("]", "The file is right again."),
    ):
        file.write_text(f"{good}{wrong}\n")
        messages, turn = wait(show, note("Repair it", entry="char/mira"))
        assert turn is None and file.read_text() == good
        assert [m["parts"] for m in messages[1:]] == [[said]]


def test_a_repair_keeps_the_file_of_the_person(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    """Bugs fixed before release (first occurrence each, found in two reviews): a refused repair
    changed the letters and the line ends, and one that lost the picture of a character, or changed
    its look, said nothing."""
    file = Path(path) / "bible/characters/mira/mira.yaml"
    good = file.read_text()
    old = good.replace("name: Mira Sol", "name: Mirá Sol: keeper")  # the second colon needs quotes
    blob = old.replace("\n", "\r\n").encode("cp1252")  # as an old editor on Windows saves it
    file.write_bytes(blob)
    seen = call("world", do="file", entry="char/mira")["source"]
    assert "name: Mirá Sol: keeper\n" in seen and "\r" not in seen
    fixed = seen.replace("Mirá Sol: keeper", '"Mirá Sol: keeper"')
    thread = director(client, path, text="Repair it")["thread"]
    for wrong, why in (
        ("only words\n", "expected a mapping"),
        ("id: char/tom\n", "it must keep id: char/mira"),
        (fixed.replace("char/mira", "loc/lighthouse"), "duplicate id"),
        (fixed.replace("sheet: sheet.png", "sheet: ../../../../../x.png"), "outside the project"),
        (fixed.replace("sheet: sheet.png", ""), "Words that go: sheet, sheet.png."),
        (fixed.replace("long hair", "a bald head"), "New words: a, bald, head."),
        (fixed.replace("sheet: sheet.png", "# sheet: sheet.png"), "go: sheet, sheet.png."),
        (fixed.replace("long hair, large", "large hair, long"), "Words at another place: "),
        (
            fixed.replace("Lighthouse", '"Lighthouse').replace("voice/mira", 'voice/mira"'),
            "Fields that go: voice.",
        ),
    ):
        assert why in call("world", do="file", entry="char/mira", source=wrong)["error"]
        assert file.read_bytes() == blob
    bald = {"do": "file", "entry": "char/mira", "source": fixed.replace("long hair", "a bald head")}
    for where in ({}, {"thread": "th-000000000000"}):  # the director would not see it
        assert "thread" in call("world", **bald, **where, text="Bald.")["error"]
        assert file.read_bytes() == blob
    assert call("world", do="file", entry="char/mira", source=fixed)["back"] is True
    assert file.read_bytes() == fixed.replace("\n", "\r\n").encode()
    (row,) = listed(client, path)
    assert row["id"] == thread and len(row["messages"]) == 1  # each word is there: nothing to say


def test_the_usual_repairs_need_no_words_for_the_director(call: Call, path: str) -> None:  # noqa: F811
    file = Path(path) / "bible/characters/mira/mira.yaml"
    good = file.read_text().replace("Lighthouse keeper", '"Keeper # 5 of the lighthouse:')
    good = good.replace("large tail.", 'large tail."')
    for wrong, right in (
        ('large tail."', "large tail."),  # the quote at the end is missing
        ('"Keeper # 5 of the lighthouse: and', "Keeper of 5 lighthouses: and"),  # a colon in plain text
        ('["#eef6fb", "#7cc7e8"', '["#eef6fb, "#7cc7e8"'),
        ("  winter:", "\twinter:"),
        ("accessories: [prop/bell", "accessories: prop/bell"),
    ):
        assert wrong in good
        old = good.replace(wrong, right, 1)
        file.write_text(old)
        fixed = old.replace("Keeper of 5 lighthouses: and", '"Keeper of 5 lighthouses: and')
        fixed = fixed if old != fixed else good
        assert "words" not in call("world", do="file", entry="char/mira", source=fixed), right
        assert file.read_text() == fixed


@pytest.mark.parametrize("codec", ["utf-8-sig", "utf-16"])
def test_a_repair_of_a_file_in_another_encoding(call: Call, path: str, codec: str) -> None:  # noqa: F811
    """Bug fixed before release (first occurrence, found in a review): it told the director of
    words that nobody had changed."""
    file = Path(path) / "bible/characters/mira/mira.yaml"
    old = file.read_text().replace("name: Mira Sol", "name: Mirá Sol: keeper")
    file.write_bytes(old.encode(codec))
    assert call("world", do="file", entry="char/mira")["source"] == old
    fixed = old.replace("Mirá Sol: keeper", '"Mirá Sol: keeper"  # a note of the agent')
    done = call("world", do="file", entry="char/mira", source=fixed)
    assert done["back"] is True and "words" not in done
    assert file.read_bytes() == fixed.encode()


def test_words_that_a_person_saves_during_a_repair_stay(
    call: Call,  # noqa: F811
    path: str,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bug fixed before release (first occurrence, found in a review): the repair wrote over them."""
    file = Path(path) / "bible/characters/mira/mira.yaml"
    good, real = file.read_text(), entries._not_right
    file.write_text(good + "]\n")

    def meanwhile(*args: Any) -> str:
        file.write_text(good + "# by the person\n")
        return real(*args)

    monkeypatch.setattr(entries, "_not_right", meanwhile)
    refused = call("world", do="file", entry="char/mira", source=good)["error"]
    assert "mira.yaml changed meanwhile, so nothing is written" in refused
    assert file.read_text() == good + "# by the person\n"


def test_a_picture_out_of_the_show(client: TestClient, path: str, tmp_path: Path) -> None:  # noqa: F811
    """Bug fixed before release (first occurrence, found with a test): the show did not open."""
    other = tmp_path / "library" / "rope"
    other.mkdir(parents=True)
    words = "id: prop/rope\nname: Rope\ndescription: Old.\nreferences: [main.png]\n"
    (other / "rope.yaml").write_text(words)
    (other / "main.png").write_bytes(png())
    (Path(path) / "bible/props/rope").symlink_to(other)
    shown = client.get("/olf/project", params={"path": path})
    assert shown.status_code == 200
    (fault,) = shown.json()["faults"]
    assert (fault["entry"], fault["kind"]) == ("prop/rope", "file") and "outside" in fault["why"]


def test_remove_keeps_the_files_of_the_person(
    path: str,  # noqa: F811
    tmp_path: Path,
) -> None:
    """Bug fixed before release (first occurrence, found in a review): the whole folder went, also
    behind a link to another place, and also while a scene with a typing error used the entry."""
    home = Path(path) / "bible/props/rope"
    words = "id: prop/rope\nname: Rope\ndescription: An old rope.\nreferences: [mine.png]\n"

    def rope(folder: Path) -> None:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "rope.yaml").write_text(words)

    rope(home)
    (home / "mine.png").write_bytes(png())
    (home / "notes.txt").write_text("From my grandfather")
    scene = Path(path) / "episodes/e02/scenes/s03.yaml"
    good = scene.read_text()
    scene.write_text(f"{good}\nprops: [prop/rope\n")
    with pytest.raises(OlfError, match="it can use prop/rope: episodes/e02/scenes/s03.yaml"):
        entries.remove(load(path), "prop/rope")
    scene.write_text(good)
    assert (home / "rope.yaml").read_text() == words
    gone = entries.remove(load(path), "prop/rope")
    left = ["bible/props/rope/mine.png", "bible/props/rope/notes.txt"]
    assert gone == {"entry": "prop/rope", "removed": True, "files_that_stay": left}
    assert "prop/rope" not in load(path).docs and all((Path(path) / one).is_file() for one in left)

    shutil.rmtree(home)
    rope(home)
    assert entries.remove(load(path), "prop/rope") == {"entry": "prop/rope", "removed": True}
    assert not home.exists()  # nothing was in it but the words
    # Links of the person: only the entry's own goes, and the others are named (found in a second review).
    rope(home)
    (home / "rope.yaml").rename(home.parent / "shared.yaml")
    (home / "rope.yaml").symlink_to("../shared.yaml")
    (home / "photos").symlink_to(tmp_path)
    (home / "old.png").symlink_to("lost.png")
    left = ["bible/props/rope/old.png", "bible/props/rope/photos"]
    assert entries.remove(load(path), "prop/rope")["files_that_stay"] == left
    assert (home / "photos").is_symlink() and (home / "old.png").is_symlink()
    assert (home.parent / "shared.yaml").read_text() == words
    (home.parent / "shared.yaml").unlink()
    shutil.rmtree(home)
    rope(tmp_path / "library")
    home.symlink_to(tmp_path / "library")
    with pytest.raises(OlfError, match="outside"):
        entries.remove(load(path), "prop/rope")
    assert (tmp_path / "library/rope.yaml").read_text() == words


def test_one_picture_for_two_entries(client: TestClient, path: str) -> None:  # noqa: F811
    """Bug fixed before release (first occurrence, found in a review): the first card said that its
    entry has another picture now, and Undo was refused."""
    blob, made = png(), {}
    was = {key: main_picture(load(path), key) for key in ("char/mira", "prop/fox-mask")}
    for entry in was:
        thread, file = attach(client, path, blob, entry=entry)
        ask = {"path": path, "thread": thread}
        offer = client.post("/olf/world/picture", json=ask | {"entry": entry, "file": file}).json()
        made[entry] = ask | {"message": offer["id"]}
        client.post("/olf/world/picture", json=made[entry])
        # A second time: the entry has it, so there is nothing to ask.
        again = client.post("/olf/world/picture", json=ask | {"entry": entry, "file": file})
        assert again.status_code == 400 and "has this picture now" in again.json()["detail"]
    assert not [i for i in validate(load(path)) if i.level == "error"]
    for entry, press in made.items():
        assert proposal(client, path, {"id": press["message"]})["state"] == "used"
        back = client.post("/olf/world/picture", json=press | {"undo": True}).json()["proposal"]
        assert back["state"] == "open" and main_picture(load(path), entry) == was[entry]


def test_a_field_that_an_entry_does_not_have(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    path: str,  # noqa: F811
) -> None:
    """The page Bible could do it. Before release the tool said "These can: " and no field."""
    home = Path(path) / "bible/props/rope"
    home.mkdir()
    words = "id: prop/rope\nname: Rope  # from the boat\n"
    (home / "rope.yaml").write_text(words)
    old = {"do": "words", "entry": "prop/rope", "changes": {"description": "An old rope."}}
    assert call("world", **old)["changed"] == ["description"]
    assert load(path).docs["prop/rope"].data["description"] == "An old rope."
    # A file from Windows keeps the end of each line (found in a second review).
    (home / "rope.yaml").write_bytes(words.replace("\n", "\r\n").encode())
    assert call("world", **old)["changed"] == ["description"]
    assert (home / "rope.yaml").read_bytes().count(b"\r\n") == 3
    assert (home / "rope.yaml").read_bytes().count(b"\n") == 3

    file = Path(path) / "bible/style.yaml"
    was = f"{file.read_text()}extensions: {{ x-made: 2026-12-27 }}\n"  # a date is no text in YAML
    file.write_text(was)
    look = {"look.contrast": "high", "look.palette": ["red"]}
    assert "red" in call("recast", entry="style", changes=look)["error"]
    assert "red" in call("world", do="words", entry="style", changes=look)["error"]
    for wrong in ("lenses", "negatives", "look.two words", "look"):
        refused = call("recast", entry="style", changes={wrong: "x"})["error"]
        assert f"{wrong} cannot change in style" in refused and "look.<name>" in refused
    assert file.read_text() == was
    # A file with no place for the field says so now, and not after the payment.
    file.write_text("look: {}\n")
    refused = call("recast", entry="style", changes={"look.contrast": "high"})["error"]
    assert "no place for look.contrast" in refused
    file.write_text(was)
    # The style has takes: the change is a proposal. Its thread is for this version only.
    look["look.palette"] = ["#101010"]
    thread = director(client, path, text="More contrast")["thread"]
    says = {"thread": thread, "text": "More contrast", "propose": True}
    made = call("recast", entry="style", changes=look, **says)
    offer = proposal(client, path, made)
    assert offer["before"]["look.contrast"] is None and offer["state"] == "open"
    stored = YAML(typ="safe").load((Path(path) / f"threads/{thread}.yaml").read_text())
    assert "proposal" not in stored["messages"][-1] and "offer" in stored["messages"][-1]


def test_restore_takes_only_what_an_entry_names(client: TestClient, path: str) -> None:  # noqa: F811
    """Two bugs fixed before release (first occurrence, found in a review): a damaged copy of the
    store came back as the picture, and one that the person deleted came back at each start."""
    root = Path(path)
    blob = (root / SHEET).read_bytes()
    thread, file = attach(client, path, png(), entry="char/mira")
    ask = {"path": path, "thread": thread}
    made = client.post("/olf/world/picture", json=ask | {"entry": "char/mira", "file": file}).json()
    client.post("/olf/world/picture", json=ask | {"message": made["id"]})
    client.post("/olf/world/picture", json=ask | {"message": made["id"], "undo": True})
    (root / "bible/characters/mira/sheet-2.png").unlink()  # nothing names it now
    assert entries.restore(load(path)) == []
    assert not (root / "bible/characters/mira/sheet-2.png").exists()

    class Store:
        def __init__(self, copy: bytes) -> None:
            self.copy, self.cas = copy, self

        def exists(self, _: str) -> bool:
            return True

        def get(self, _: str) -> bytes:
            return self.copy

    (root / SHEET).unlink()
    assert entries.restore(load(path), Store(blob[:100])) == [] and not (root / SHEET).exists()
    entries._LOOKED.clear()
    assert entries.restore(load(path), Store(blob)) == [SHEET]
    assert (root / SHEET).read_bytes() == blob

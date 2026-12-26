"""COREPRODUC-831: delete an episode, scene or shot; add a location or prop; set a shot's cast,
props and dialogue. The Lamp Oil sample is loaded as the host loads it (empty media stand-ins,
hashes from ``media.json``): it has takes, a cut, scene lab plans and storyboards to delete."""

from __future__ import annotations

import base64
import io
import json
import shutil
from pathlib import Path

import pytest
from PIL import Image
from vinci_olf import OlfError, load, validate
from vinci_olf.api import lamp_oil_path, sample_path
from vinci_olf.author import (
    add_entry,
    add_shot,
    delete_item,
    set_scene_cast,
    set_shot_direction,
)
from vinci_olf.project import Project, read


@pytest.fixture
def lamp(tmp_path: Path) -> tuple[Path, dict[str, str]]:
    """A writable Lamp Oil with media stand-ins, and the hashes the host passes to ``load``."""
    source = lamp_oil_path()
    assert source is not None
    media = json.loads((source / "media.json").read_text())
    root = Path(shutil.copytree(source, tmp_path / "show"))
    for rel in media:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(b"")
    return root, {rel: item["sha256"] for rel, item in media.items()}


def _errors(p: Project) -> list[str]:
    return [str(i) for i in validate(p) if i.level == "error"]


def _png() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "#c33").save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


def test_delete_a_shot_takes_its_takes_plans_storyboards_and_cut_clips(lamp) -> None:
    root, hashes = lamp
    p = load(root, hashes=hashes)
    assert _errors(p) == []
    scene = root / "episodes/e01/scenes/s01.yaml"
    out = delete_item(p, "e01/s01/sh030")
    assert out["cut"] == 1 and "e01/s01/sh030" in out["deleted"]
    assert {"takes/e01/s01/sh030", "scenes/e01/s01/sh030", "storyboards/e01/s01/sh030.png"} <= set(
        out["files"]
    )
    assert not (root / "takes/e01/s01/sh030").exists()
    assert not (root / "storyboards/e01/s01/sh030.mp4").exists()
    assert "sh030" not in scene.read_text() and "e01/s01/sh040" in scene.read_text()
    q = load(root, hashes=hashes)
    assert _errors(q) == [] and "e01/s01/sh030" not in q.docs
    assert not any("sh030" in str(v.get("uri")) for v in q.lock.values())
    cut = [r["take"] for r in read(root / "episodes/e01/episode.yaml")["cut"]]
    assert len(cut) == 9 and not any("sh030" in t for t in cut)


def test_add_shot_in_a_scene_whose_control_is_no_object(tmp_path: Path) -> None:
    root = Path(shutil.copytree(sample_path(), tmp_path / "show"))
    path = root / "episodes/e02/scenes/s03.yaml"
    path.write_text(path.read_text().replace("shots:\n", "control: 5\nshots:\n", 1))
    shot = add_shot(load(root), "e02/s03", "A new shot.")  # the Issues page names the broken line
    assert load(root).docs[shot].data["control"] == {"first_frame": "keyframe"}


def test_delete_the_last_inline_shot_leaves_an_empty_list(tmp_path: Path) -> None:
    root = Path(shutil.copytree(sample_path(), tmp_path / "show"))
    shot = add_shot(load(root), "e02/s03", "A new shot.")
    delete_item(load(root), shot)
    for sid in ("e02/s03/sh014", "e02/s03/sh015"):
        delete_item(load(root), sid)
    assert read(root / "episodes/e02/scenes/s03.yaml")["shots"] == []
    p = load(root)
    assert _errors(p) == [] and p.of_kind("shot").keys() == {"e02/s03/sh016"}  # its own file
    delete_item(p, "e02/s03/sh016")
    assert not (root / "episodes/e02/scenes/s03/sh016.yaml").exists() and _errors(load(root)) == []


def test_delete_a_scene_and_an_episode_keep_the_show_valid(lamp) -> None:
    root, hashes = lamp
    out = delete_item(load(root, hashes=hashes), "e01/s03")
    assert out["cut"] == 3 and {"e01/s03", "e01/s03/sh010", "e01/s03/sh010/v5"} <= set(
        out["deleted"]
    )
    assert (
        not (root / "episodes/e01/scenes/s03.yaml").exists()
        and not (root / "scenes/e01/s03").exists()
    )
    assert read(root / "episodes/e01/episode.yaml")["scenes"] == ["e01/s01", "e01/s02"]
    assert _errors(load(root, hashes=hashes)) == []
    out = delete_item(load(root, hashes=hashes), "e01")
    assert not (root / "episodes/e01").exists() and not (root / "takes/e01").exists()
    assert read(root / "seasons/01.yaml")["episodes"] == []
    p = load(root, hashes=hashes)
    assert _errors(p) == [] and not p.of_kind("shot") and not p.of_kind("take")
    assert all(
        not str(v.get("uri")).startswith(("takes/", "storyboards/")) for v in p.lock.values()
    )


def test_delete_refuses_missing_ids_and_a_use_elsewhere(lamp) -> None:
    root, hashes = lamp
    p = load(root, hashes=hashes)
    for bad in ("e09", "e01/s09", "e01/s01/sh999", "char/mira", "e01/s01/sh010/v1", ""):
        with pytest.raises(OlfError, match="no such episode, scene or shot"):
            delete_item(p, bad)
    # Another shot names sh030's storyboard: the delete stops before any change.
    scene = root / "episodes/e01/scenes/s01.yaml"
    board = read(scene)["shots"][2]["control"]["storyboard"]
    anchor = "camera: {framing: wide, lens: 24mm, template: cam/tsuke"
    used = f"control: {{ storyboard: {board} }}\n    {anchor}"
    scene.write_text(scene.read_text().replace(anchor, used, 1))
    before = {f: f.read_bytes() for f in root.rglob("*") if f.is_file()}
    with pytest.raises(OlfError, match="e01/s01/sh020 uses asset/.*nothing was deleted"):
        delete_item(load(root, hashes=hashes), "e01/s01/sh030")
    assert {f: f.read_bytes() for f in root.rglob("*") if f.is_file()} == before


def test_add_a_location_and_a_prop_with_a_reference(lamp) -> None:
    root, hashes = lamp
    p = load(root, hashes=hashes)
    loc = add_entry(p, "location", "  Boat   House ", "A wooden boat house by the cove.")
    assert loc == "loc/boat-house"
    assert read(root / "bible/locations/boat-house/boat-house.yaml") == {
        "id": loc,
        "name": "Boat House",
        "description": "A wooden boat house by the cove.",
    }
    prop = add_entry(p, "prop", "Brass Lantern", "Tomas's lantern.", image=_png(), label="Front")
    data = read(root / "bible/props/brass-lantern/brass-lantern.yaml")
    assert prop == "prop/brass-lantern" and data["references"] == {"front": "front.png"}
    assert (root / "bible/props/brass-lantern/front.png").is_file()
    q = load(root, hashes=hashes)
    assert _errors(q) == [] and {loc, prop} <= set(q.docs)
    for args, message in [
        (("location", "boat house", "Again."), "has loc/boat-house"),  # same name, any case
        (
            ("prop", "Matches", "A box."),
            "has prop/matches",
        ),  # same ID: the sample's prop has no name
        (("prop", "Lamp room", "x"), None),  # a location's name is free for a prop
        (("voice", "Mira", "x"), "a location or a prop"),
        (("location", " !! ", "x"), "a name with a letter"),
        (("location", "Cove", " "), "needs a description"),
        (
            (
                "prop",
                "Rope",
                "A coil of rope.",
            ),
            None,
        ),
    ]:
        if message is None:
            assert add_entry(q, *args).startswith("prop/")
            continue
        with pytest.raises(OlfError, match=message):
            add_entry(q, *args)
    with pytest.raises(OlfError, match="not a PNG"):
        add_entry(q, "prop", "Net", "A fishing net.", image=base64.b64encode(b"nope").decode())
    assert not (root / "bible/props/net").exists()  # a bad picture writes nothing


def test_set_a_shots_cast_props_and_dialogue(lamp) -> None:
    root, hashes = lamp
    p = load(root, hashes=hashes)
    shot = "e01/s01/sh070"
    lines = [{"speaker": "char/mira", "line": "  I'll light it. ", "delivery": "quiet"}]
    out = set_shot_direction(
        p,
        shot,
        characters=["char/mira", "char/tomas", "char/mira"],
        props=["prop/matches"],
        dialogue=lines,
    )
    assert out == {
        "characters": ["char/mira", "char/tomas"],
        "props": ["prop/matches"],
        "dialogue": [{"speaker": "char/mira", "line": "I'll light it.", "delivery": "quiet"}],
    }
    text = (root / "episodes/e01/scenes/s01.yaml").read_text()
    assert '      - { speaker: char/mira, line: "I\'ll light it.", delivery: "quiet" }\n' in text
    q = load(root, hashes=hashes)
    assert _errors(q) == [] and q.docs[shot].data["dialogue"] == out["dialogue"]
    # None takes the field off (the scene's cast applies again); [] states none.
    assert set_shot_direction(q, shot, characters=None, dialogue=[]) == {
        "characters": None,
        "dialogue": [],
    }
    node = load(root, hashes=hashes).docs[shot].data
    assert "characters" not in node and node["dialogue"] == [] and node["props"] == ["prop/matches"]
    q = load(root, hashes=hashes)
    for fields, message in [
        ({"characters": ["char/nobody"]}, "char/nobody: no such character"),
        ({"props": ["loc/lamp-room"]}, "loc/lamp-room: no such prop"),
        ({"dialogue": [{"speaker": "char/ghost", "line": "Boo"}]}, "char/ghost: no such character"),
        ({"dialogue": [{"speaker": "char/mira"}]}, "'line' is a required property"),
        (
            {"dialogue": [{"speaker": "char/mira", "line": "x", "mood": "sad"}]},
            "Additional properties",
        ),
        ({"dialogue": "hello"}, "must be a list"),
        ({"blocking": {}}, "no field 'blocking'"),
    ]:
        with pytest.raises(OlfError, match=message):
            set_shot_direction(q, shot, **fields)
    with pytest.raises(OlfError, match="no such shot"):
        set_shot_direction(q, "e01/s01/sh999", props=[])


def test_a_scene_keeps_the_people_its_shots_need(lamp) -> None:
    root, hashes = lamp
    scene, shot, path = "e01/s01", "e01/s01/sh030", root / "episodes/e01/scenes/s01.yaml"
    set_shot_direction(load(root, hashes=hashes), shot, characters=None)  # it takes the scene's
    before, p = path.read_text(), load(root, hashes=hashes)
    ways = "its own cast with them in it, or take .* out of episodes/e01/scenes/s01.yaml"
    message = f"char/tomas speaks .* in {shot}.*{ways}; nothing was saved"
    with pytest.raises(OlfError, match=message):
        set_scene_cast(p, scene, ["char/mira"])
    assert path.read_text() == before and p.docs[scene].data["characters"][1] == "char/tomas"
    # A shot with its own cast does not need him in the scene's.
    both = ["char/mira", "char/tomas"]
    set_shot_direction(load(root, hashes=hashes), shot, characters=both)
    assert set_scene_cast(load(root, hashes=hashes), scene, ["char/mira"]) == ["char/mira"]
    assert _errors(load(root, hashes=hashes)) == []
    # An error the files had already does not stop an edit of the cast.
    head, tail = path.read_text().split(f"id: {shot}")
    tail = tail.replace("    characters: [char/mira, char/tomas]\n", "", 1)
    path.write_text(f"{head}id: {shot}{tail}")
    assert _errors(load(root, hashes=hashes)) != []
    assert set_scene_cast(load(root, hashes=hashes), scene, ["char/mira"]) == ["char/mira"]
    assert set_scene_cast(load(root, hashes=hashes), scene, both) == both
    assert _errors(load(root, hashes=hashes)) == []
    good, turned = path.read_text(), both[::-1]
    for broken in ("dialogue: [hello]", "blocking: [hello, {a: b}]"):  # rows that are no objects
        row = f"shots:\n  - id: {scene}/sh999\n    {broken}\n"
        path.write_text(good.replace("shots:\n", row, 1))
        assert set_scene_cast(load(root, hashes=hashes), scene, turned) == turned


def test_set_direction_on_a_shot_in_its_own_file(tmp_path: Path) -> None:
    root = Path(shutil.copytree(sample_path(), tmp_path / "show"))
    shot, path = "e02/s03/sh016", root / "episodes/e02/scenes/s03/sh016.yaml"
    line = [{"speaker": "char/mira", "line": "Who's there?"}]
    before = path.read_text()
    # Its cast is `{ $remove: [char/mira] }`: she cannot speak here (validate's rule).
    with pytest.raises(OlfError, match="char/mira speaks .* not in its cast.*nothing was saved"):
        set_shot_direction(load(root), shot, dialogue=line)
    assert path.read_text() == before
    set_shot_direction(load(root), shot, characters=["char/mira"], dialogue=line)
    text = path.read_text()
    assert (
        "characters: [char/mira]\n" in text
        and '  - { speaker: char/mira, line: "Who\'s there?" }\n' in text
    )
    assert (
        text.startswith("# A shot in its own file") and _errors(load(root)) == []
    )  # comments stay


def test_a_shot_title_is_one_line_and_never_makes_a_take_stale(lamp) -> None:
    """The Lamp Oil sample names its 12 shots; a new title keeps every take fresh.

    SPEC.md, Hash input: a title is a name for people, so it is not in ``inputs_hash``.
    """
    from vinci_olf.api import summary
    from vinci_olf.author import set_shot
    from vinci_olf.resolve import stale

    root, hashes = lamp
    p = load(root, hashes=hashes)
    assert not _errors(p)
    shots = summary(p)["shots"]
    names = [shots[s]["title"] for s in sorted(shots)]
    assert names[:3] == ["The lighthouse", "Up the path", "At the gate"]
    assert len([s for s in shots.values() if s["title"]]) == 12
    takes = sorted(p.of_kind("take"))
    fresh = {t for t in takes if not stale(p, t, {})}
    assert fresh  # the sample has fresh takes to keep fresh
    scene = root / "episodes/e01/scenes/s01.yaml"
    before = scene.read_text()
    assert set_shot(p, "e01/s01/sh070", title="  Mira   decides ") == {"title": "Mira decides"}
    after = scene.read_text()
    # One line changes.
    assert before.replace("    title: Mira looks up\n", '    title: "Mira decides"\n') == after
    q = load(root, hashes=hashes)
    assert {t for t in takes if not stale(q, t, {})} == fresh and not _errors(q)
    assert set_shot(q, "e01/s01/sh070", title="") == {"title": None}  # "" removes it
    assert "Mira decides" not in scene.read_text()
    assert summary(load(root, hashes=hashes))["shots"]["e01/s01/sh070"]["title"] is None

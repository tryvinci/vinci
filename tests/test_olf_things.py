"""Who and what is in the picture of each shot (COREPRODUC-1039): the product of an ad, a person who
only speaks in another scene, short sentences and names in capitals. The cases are from the first
real test of a start talk."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
from vinci_olf import OlfError, cast, load, plan
from vinci_olf.api import file_of, show_card, summary
from vinci_olf.author import set_shot_direction
from vinci_olf.edit import set_take
from vinci_olf.names import whole_names
from vinci_olf.render import at_work, prompt, references, render
from vinci_olf.resolve import resolve
from vinci_olf.script import _sentences, import_script, preview, tagged
from vinci_runtime.engine import Engine

from test_olf_plan import (  # noqa: F401
    MIRA,
    PRICE,
    Change,
    change,
    engine,
    errors,
    files,
    note,
    paid,
    png,
    root,
    thread,
)

AD = """\
INT. ST BUS - DAWN

[WS 24mm 3s] First light. Meera sleeps with her head on the window.

[CU 50mm 2s] A cold Monsoon Brew can stands on the seat beside her.

[MS 35mm 3s] She opens it and smiles.

[INS 85mm 2s] The can alone, wet with rain.

MEERA
Finally.
"""
CAN = {
    "kind": "prop",
    "name": "Monsoon Brew can",
    "description": "A slim blue can with a yellow sun and the name monsoon brew.",
}
MEERA = {"kind": "character", "name": "MEERA", "description": "A student of 20 in a red scarf."}
BUS = """\
INT. ST BUS - DAWN

First light. Meera sleeps with her head on the window. The road is wet.

The conductor switches off his torch.

INT. BUS STAND - DAY

MEERA
My bag. Where is it?

THE CONDUCTOR
Here.
"""


def words(show: Path, shot: str) -> str:
    return prompt(resolve(load(show), shot), "keyframe")


def shows(done: dict[str, Any], episode: int = 0) -> list[list[str]]:
    """Who and what is in each shot of an episode, as the agent reads it."""
    return [shot["in"] for shot in done["episodes"][episode]["shots"]]


# A. ``shots``


def test_the_product_of_an_ad_is_in_the_pictures_of_its_shots(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    """Bug fixed (first occurrence, found in the first real test, 0 reports): the photo of the can
    was in no shot, and each shot had all people of its scene."""
    photo = note(root, "Our can", ("can.png", png("#1f4a70")), thread=thread)
    can = CAN | {"picture": photo["message"]["files"][0]["id"]}
    done = change(template="ad", entries=[MEERA, can], episode={"title": "Rain", "script": AD})
    # What Vinci guesses: the whole name of the thing, and everybody of the scene.
    assert shows(done) == [
        ["Meera"],
        ["Meera", "Monsoon Brew can"],
        ["Meera"],
        ["Meera"],
        ["Meera"],
    ]
    assert done["props"][0]["shots"] == ["e01/s01/sh020"]

    given = {
        "e01/s01/sh020": ["monsoon brew can"],
        "e01/s01/sh030": ["Meera", "prop/monsoon-brew-can"],
        "e01/s01/sh040": ["Monsoon Brew can"],
    }
    done = change(shots=given)
    assert shows(done) == [
        ["Meera"],
        ["Monsoon Brew can"],
        ["Meera", "Monsoon Brew can"],
        ["Monsoon Brew can"],
        ["Meera"],
    ]
    assert done["props"][0]["shots"] == ["e01/s01/sh020", "e01/s01/sh030", "e01/s01/sh040"]
    assert "shots: who and what is in 3" in done["changed"] and done["unused"] == []
    photo_of_can = load(root).asset_id("main.png", root / "bible/props/monsoon-brew-can")
    assert references(resolve(load(root), "e01/s01/sh040")) == [photo_of_can]
    assert "Exactly" not in words(root, "e01/s01/sh040")  # nobody is in the picture of the can

    # Nobody and nothing, and the shot keeps that when a new thing comes.
    change(shots={"e01/s01/sh030": []})
    scarf = {"kind": "prop", "name": "it", "description": "A test."}
    assert shows(change(entries=[scarf]))[2] == []


@pytest.mark.parametrize(
    ("given", "says"),
    [
        ({"e01/s01/sh010": ["Tom"]}, "Meera, Monsoon Brew can"),
        ({"e01/s01/sh010": ["Sun"]}, "char/sun or prop/sun"),
        ({"e01/s09/sh010": ["Meera"]}, "no shot e01/s09/sh010: the show has e01/s01/sh010, e01"),
        ({"e01/s01/sh010": "Meera"}, "shots must be an object"),
        ({"e01/s01/sh010": [1]}, "shots must be an object"),
        ({}, "shots must be an object"),
        ([], "shots must be an object"),
    ],
)
def test_a_wrong_shot_and_nothing_is_written(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    given: Any,
    says: str,
) -> None:
    sun = {"name": "Sun", "description": "A sun."}
    change(entries=[MEERA, CAN], episode={"script": AD})
    if "Sun" in str(given):
        change(entries=[sun | {"kind": "prop"}, sun | {"kind": "character"}])
    before = files(root)
    with pytest.raises(OlfError) as caught:
        change(title="Other", shots=given)
    assert says in str(caught.value) and files(root) == before


def test_the_shots_of_a_show_with_takes(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    change(entries=[MEERA, CAN], episode={"script": AD})
    cast.draw(load(root), engine=engine, yes=True)
    render(load(root), "e01/s01/sh010", kind="keyframe", yes=True, engine=engine)
    kept = files(root)
    with pytest.raises(OlfError, match="e01/s01/sh010 has a take.*vinci.olf_retake"):
        change(shots={"e01/s01/sh010": []})
    assert files(root) == kept
    more = {"title": "Two", "id": "e02", "script": "[WS 2s] The bag falls.\n\n[MS 2s] Dark."}
    bag = {"kind": "prop", "name": "Bag", "description": "A jute bag."}
    done = change(entries=[bag], episode=more, shots={"e02/s01/sh020": ["Meera", "Bag"]})
    assert shows(done, 1) == [["Bag"], ["Meera", "Bag"]]
    with at_work(root, [("e02/s01/sh010", "keyframe")]):  # the picture is drawn now
        with pytest.raises(OlfError, match="drawn now"):
            change(shots={"e02/s01/sh010": []})
        rain = {"kind": "prop", "name": "Dark", "description": "A test."}
        assert shows(change(entries=[rain]), 1)[1] == shows(done, 1)[1]


def test_who_speaks_is_the_first_one_in_the_camerawork(root: Path, change: Change) -> None:  # noqa: F811
    """The words of ``kuchipaku-hold`` name the first person of the shot: only her mouth moves."""
    amma = {"kind": "character", "name": "Amma", "description": "A woman of 50."}
    change(entries=[MEERA, amma], episode={"script": AD})
    change(shots={"e01/s01/sh050": ["Amma", "Meera"]})
    assert load(root).docs["e01/s01/sh050"].data["characters"] == ["char/meera", "char/amma"]


def test_the_agent_sees_a_thing_that_is_in_no_shot(change: Change) -> None:  # noqa: F811
    done = change(entries=[MEERA, CAN | {"name": "Brass key"}], episode={"script": AD})
    assert done["props"][0]["shots"] == [] and done["unused"] == ["prop/brass-key"]
    (why,) = [row for row in done["missing"] if "prop/brass-key" in row]
    assert "no shot" in why


def test_a_long_list_of_shots_is_short(change: Change) -> None:  # noqa: F811
    lines = "\n\n".join(f"[MS 2s] The Monsoon Brew can rolls {n} m." for n in range(80))
    done = change(entries=[CAN], episode={"script": lines})
    rows = done["props"][0]["shots"]
    assert len(rows) == plan.MOST_LISTED + 1 and rows[-1] == f"{80 - plan.MOST_LISTED} more"


# B. What Vinci guesses


def test_a_person_who_only_speaks_in_another_scene(root: Path, change: Change) -> None:  # noqa: F811
    """Bug fixed (in every version with a script import, 0 reports): nobody speaks in the first
    scene, so it had no people."""
    view = preview(BUS)
    assert view["scenes"][0]["characters"] == [row["id"] for row in view["characters"]]
    assert [row["name"] for row in view["characters"]] == ["Meera", "The Conductor"]
    change(episode={"script": BUS})
    assert load(root).docs["e01/s01"].data["characters"] == view["scenes"][0]["characters"]


def test_the_thing_or_the_script_first(root: Path, change: Change) -> None:  # noqa: F811
    change(episode={"script": AD})
    done = change(entries=[CAN])
    assert shows(done)[1] == ["Meera", "Monsoon Brew can"]
    assert "prop/monsoon-brew-can: in 1 shot that says its name" in done["changed"]
    assert "[INS 85mm 2s] The can alone" in change()["episodes"][0]["script"]
    # A second thing goes beside the first one. "it" and "smiles" are no whole name.
    seat = {"kind": "prop", "name": "SEAT", "description": "A green bus seat."}
    done = change(entries=[seat])
    assert load(root).docs["e01/s01/sh020"].data["props"] == [
        "prop/monsoon-brew-can",
        "prop/seat",
    ]
    assert shows(done)[2] == ["Meera"]


def test_a_link_that_a_person_wrote_stays(root: Path, change: Change) -> None:  # noqa: F811
    change(entries=[CAN], episode={"script": AD})
    set_shot_direction(load(root), "e01/s01/sh020", props=[])
    set_shot_direction(load(root), "e01/s01/sh010", props=["prop/monsoon-brew-can"])
    window = {"kind": "prop", "name": "Window", "description": "A bus window."}
    done = change(entries=[window])
    assert shows(done)[:2] == [["Meera", "Monsoon Brew can"], ["Meera"]]


def test_a_thing_that_goes_leaves_its_shots(root: Path, change: Change) -> None:  # noqa: F811
    change(entries=[CAN], episode={"script": AD})
    change(shots={"e01/s01/sh040": ["Monsoon Brew can"]})
    done = change(entries=[CAN | {"remove": True}])
    assert done["props"] == [] and "prop/" not in str(errors(root))
    assert "props" not in load(root).docs["e01/s01/sh020"].data
    assert load(root).docs["e01/s01/sh040"].data["props"] == []  # nobody and nothing, as it was
    assert shows(change(entries=[CAN]))[1] == ["Meera", "Monsoon Brew can"]  # it comes back


def test_a_script_with_no_agent_has_its_things(root: Path, change: Change) -> None:  # noqa: F811
    change(entries=[CAN], episode={"script": "[WS 2s] Rain."})
    import_script(load(root), "e01", AD)
    assert load(root).docs["e01/s02/sh020"].data["props"] == ["prop/monsoon-brew-can"]


@pytest.mark.parametrize(
    ("text", "names", "found"),
    [
        ("She can open it.", ["Monsoon Brew can"], []),
        ("The MONSOON BREW CAN rolls.", ["Monsoon Brew can"], ["Monsoon Brew can"]),
        ("The great lamp turns.", ["Lamp", "Great lamp"], ["Great lamp"]),
        ("The great lamp and a small lamp.", ["Lamp", "Great lamp"], ["Lamp", "Great lamp"]),
        ("The lamps turn.", ["Lamp"], []),
        ("रमा पीला छाता खोलती है।", ["पीला छाता"], ["पीला छाता"]),
        ("ミラは黄色い傘を開く。", ["黄色い傘"], ["黄色い傘"]),
        ("تفتح ميرا المظلة الصفراء.", ["المظلة الصفراء"], ["المظلة الصفراء"]),
        ("Rain.", ["???"], []),
        # The next word touches the name: the longer thing wins here too.
        ("그는 기름 램프를 든다.", ["램프", "기름 램프"], ["기름 램프"]),
        ("彼は花瓶を持つ。", ["花", "花瓶"], ["花瓶"]),
        ("彼は石油ランプを持つ。", ["ランプ", "石油ランプ"], ["石油ランプ"]),
        ("石油ランプの横にランプがある。", ["ランプ", "石油ランプ"], ["ランプ", "石油ランプ"]),
        ("เขาถือตะเกียงน้ำมันอยู่", ["ตะเกียง", "ตะเกียงน้ำมัน"], ["ตะเกียงน้ำมัน"]),
        ("เขาถือตะเกียงอยู่", ["ตะเกียง", "ตะเกียงน้ำมัน"], ["ตะเกียง"]),
    ],
)
def test_the_whole_name_of_a_thing(text: str, names: list[str], found: list[str]) -> None:
    assert whole_names(text, {name: name for name in names}) == found


@pytest.mark.parametrize(
    ("name", "script", "found"),
    [
        # The script writes the name with its capital, so the small word is another one.
        ("Can", "Nadia can hear the crowd. She opens a Can. CAN on the grass.", [1, 2]),
        (
            "Wave",
            "Surfers wave at the shore. Now they hold a “Wave” up. Wave stands alone.",
            [1, 2],
        ),
        ("Go", "They go home. A blue Go stands on the bar.", [1]),
        # A capital at the start of a sentence, or of a first mention, does not say it.
        ("Lantern", "Lantern in the fog. She lifts the lantern.", [0, 1]),
        ("Lantern", "She lifts the LANTERN. The lantern goes out.", [0, 1]),
        ("lantern", "She lifts the Lantern. The lantern goes out.", [0, 1]),
        # Two words are always the name, and an alphabet with no capitals has no such sign.
        ("Monsoon Brew", "She opens a Monsoon Brew. The monsoon brew is cold.", [0, 1]),
        ("छाता", "रमा छाता खोलती है। छाता पीला है।", [0, 1]),
    ],
)
def test_a_product_with_a_common_word_as_its_name(name: str, script: str, found: list[int]) -> None:
    """Bug fixed before release (found in a review, 0 reports, COREPRODUC-1042): the product Can was
    in the picture of "Nadia can hear the crowd."."""
    shots = [
        shot
        for scene in preview(f"EXT. BEACH - DAY\n\n{script}", things={"prop/it": name})["scenes"]
        for shot in scene["shots"]
    ]
    assert len(shots) == len(re.findall(r"[.।]", script))
    assert [n for n, shot in enumerate(shots) if shot.get("props")] == found


def test_a_product_that_comes_after_its_script(root: Path, change: Change) -> None:  # noqa: F811
    lines = ["Nadia can hear the crowd.", "She opens a Can.", "The CAN is empty."]
    change(episode={"script": "\n\n".join(f"[MS 2s] {one}" for one in lines)})
    done = change(entries=[{"kind": "prop", "name": "Can", "description": "A blue can."}])
    assert shows(done)[:3] == [[], ["Can"], ["Can"]]


# C. The next step draws the things too


def test_the_next_step_draws_the_things_of_the_shots(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    key = {"kind": "prop", "name": "Brass key", "description": "Old."}  # in no shot
    done = change(entries=[MEERA, CAN, key], episode={"script": AD})
    assert "the pictures of char/meera, prop/monsoon-brew-can (vinci.olf_make)" in done["next"]
    assert [row.get("draw") for row in done["props"]] == [None, "new"]
    quote = cast.draw(load(root), engine=engine, dry_run=True)
    assert [row["character"] for row in quote["characters"]] == [
        "char/meera",
        "prop/monsoon-brew-can",
    ]
    assert quote["total"] == pytest.approx(2 * PRICE)
    cast.draw(load(root), engine=engine, yes=True, max_total=quote["total"])
    assert "Only this one thing" in paid[1] and "no labels" not in paid[1]
    assert cast.draw(load(root), engine=engine, dry_run=True)["characters"] == []
    (seen,) = [row for row in summary(load(root))["bible"]["prop"] if row["id"] != "prop/brass-key"]
    assert seen["draw"] == "" and seen["used_in"] == ["e01/s01/sh020"]


# D. The words for the picture model


def test_the_picture_model_keeps_the_label(root: Path, thread: str, change: Change) -> None:  # noqa: F811
    photo = note(root, "", *((f"{n}.png", png(f"#{n}{n}{n}")) for n in range(5)), thread=thread)
    ids = [row["id"] for row in photo["message"]["files"]]
    place = {"kind": "location", "name": "ST bus", "description": "A red bus."}
    amma = {"kind": "character", "name": "Amma", "description": "A woman of 50."}
    rows = [MEERA, amma, CAN, place]
    change(
        entries=[row | {"picture": one} for row, one in zip(rows, ids, strict=False)],
        episode={"script": AD},
    )
    change(shots={"e01/s01/sh020": ["Amma", "Meera", "Monsoon Brew can"]})
    view = resolve(load(root), "e01/s01/sh020")
    view["style"]["references"] = [f"asset/{n:064d}" for n in range(8)]
    refs = references(view)
    can = str(load(root).asset_id("main.png", root / "bible/props/monsoon-brew-can"))
    assert len(refs) == 8 and refs[2] == can  # two people, the can, the place, then the style
    text = prompt(view, "keyframe")
    (role,) = [one for one in text.split("Image ") if one.startswith("3 shows the Monsoon Brew")]
    for word in ("material", "colours", "label", "logo", "lettering", "exactly", "background"):
        assert word in role
    assert "its state in this shot" in role


# E. Short sentences


@pytest.mark.parametrize(
    ("text", "want"),
    [
        (
            "She opens her bag. Nothing. She empties it on the seat: a comb, a key.",
            ["She opens her bag. Nothing.", "She empties it on the seat: a comb, a key."],
        ),
        (
            "Dawn. Meera sleeps with her head on the window.",
            ["Dawn. Meera sleeps with her head on the window."],
        ),
        ("Rain.", ["Rain."]),
        ("Rain. Wind.", ["Rain. Wind."]),
        ("Rain. Wind. Dark. The bus stops here.", ["Rain. Wind. Dark. The bus stops here."]),
        ("Doors slam. Tom runs.", ["Doors slam.", "Tom runs."]),
        ("वह अपना बैग खोलती है। कुछ नहीं। वह रोती है।", ["वह अपना बैग खोलती है। कुछ नहीं।", "वह रोती है।"]),
        ("彼女は鞄を開ける。空だ。バスが止まる。", ["彼女は鞄を開ける。空だ。", "バスが止まる。"]),
        (
            "تفتح ميرا حقيبتها الآن. لا شيء. ثم تبكي ميرا.",
            ["تفتح ميرا حقيبتها الآن. لا شيء.", "ثم تبكي ميرا."],
        ),
    ],
)
def test_a_short_sentence_is_no_shot_of_its_own(text: str, want: list[str]) -> None:
    """Bug fixed (in every version with a script import, 0 reports): "Nothing." was a shot, with a
    picture and a video of its own."""
    assert _sentences(text) == want
    assert [shot["description"] for shot in preview(text)["scenes"][0]["shots"]] == want
    again = preview(tagged(text))["scenes"][0]["shots"]
    assert [shot["description"] for shot in again] == want


def test_a_tagged_paragraph_stays_one_shot() -> None:
    shots = preview("[WS 24mm 2s] Rain.\n\n[CU 2s] A bag. Nothing. She looks up.")["scenes"][0][
        "shots"
    ]
    assert [shot["description"] for shot in shots] == ["Rain.", "A bag. Nothing. She looks up."]


# F. Names in capitals


def test_a_name_in_capitals_is_a_name(root: Path, change: Change) -> None:  # noqa: F811
    done = change(
        entries=[
            MEERA | {"name": "AGNELO"},
            {"kind": "prop", "name": "BMW", "description": "A blue car."},
            {"kind": "character", "name": "DJ Ravi", "description": "A DJ."},
        ],
        episode={"script": "AGNELO\nThe bread is here.\n\nBENTO\nGood.\n"},
    )
    assert [row["name"] for row in done["characters"]] == ["Agnelo", "Bento", "DJ Ravi"]
    assert done["props"][0]["name"] == "BMW"  # a thing is no name of a script
    assert done["episodes"][0]["shots"][0]["words"] == "Agnelo speaks."
    # One that the script made, with its ID. A name that somebody chose can have capitals later.
    bento = {"kind": "character", "id": "char/bento", "name": "BENTO"}
    assert change(entries=[bento | {"description": "A boy."}])["characters"][1]["name"] == "Bento"
    assert change(entries=[bento])["characters"][1]["name"] == "BENTO"


# The card of the show


def test_the_card_of_a_show_has_its_newest_picture(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    """COREPRODUC-1041: "No still yet" stayed until a picture was approved."""
    change(episode={"script": "[WS 2s] Rain falls.\n\n[MS 2s] The road is wet."})
    assert show_card(load(root))["still"] is None
    for shot in ("e01/s01/sh020", "e01/s01/sh010", "e01/s01/sh010"):
        render(load(root), shot, kind="keyframe", yes=True, engine=engine)
    p = load(root)
    first = [p.docs[f"e01/s01/sh010/kf{n}"].data["output"] for n in (1, 2)]
    assert show_card(p)["still"] == file_of(p, first[1])
    set_take(p, "e01/s01/sh020/kf1", status="approved")
    assert show_card(load(root))["still"] == file_of(p, p.docs["e01/s01/sh020/kf1"].data["output"])

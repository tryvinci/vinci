"""A voice from outside the picture, and script words that are no picture (COREPRODUC-1047). Most
cases are from the first plan of a real agent: the script The Last Ferry."""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path
from typing import Any

import pytest
from vinci_media import letters
from vinci_olf import cast, load, previs, validate
from vinci_olf.api import lamp_oil_path, sample_path, summary
from vinci_olf.author import set_shot_direction, set_voice
from vinci_olf.entries import work
from vinci_olf.export import _first_names, cues
from vinci_olf.layout import staging
from vinci_olf.render import prompt, references, render
from vinci_olf.resolve import inputs_hash, resolve, stale
from vinci_olf.retake import confirm, try_take
from vinci_olf.script import parse, preview, speaker, tagged
from vinci_olf.validate import NO_PICTURE
from vinci_runtime.engine import Engine

from test_olf_plan import (  # noqa: F401
    Change,
    change,
    engine,
    errors,
    root,
    thread,
)

FERRY = (Path(__file__).parent / "fixtures/scripts/the-last-ferry.fountain").read_text("utf-8")
BOOTH = """\
INT. TICKET BOOTH - NIGHT

OLD THOMAS
Next one is at six.

IRA (O.S.)
I have a concert at eight.
"""
LONG = "One two three four five six seven eight nine ten eleven twelve."  # 5.5 s


def read(text: str, **known: Any) -> list[dict[str, Any]]:
    """The scenes of a script. The list of the rules (``tagged``) gives the same shots."""
    lenses = ["24mm", "35mm", "50mm", "85mm"]
    scenes = preview(text, lenses=lenses, **known)["scenes"]
    again = preview(tagged(text), lenses=lenses, **known)["scenes"]
    keys = ("characters", "shots")
    assert [[one[k] for k in keys] for one in again] == [[one[k] for k in keys] for one in scenes]
    return scenes


def rows(text: str, scene: int = 0) -> list[tuple[Any, ...]]:
    """Each shot of a scene: its words, who is in it, who says what, and its length."""
    one = read(text)[scene]
    return [
        (
            shot["description"],
            [key.split("/")[1] for key in shot.get("characters", one["characters"])],
            [f"{row['speaker'].split('/')[1]}: {row['line']}" for row in shot.get("dialogue", [])],
            float(shot["duration"][:-1]),
        )
        for shot in one["shots"]
    ]


def room(*blocks: str) -> str:
    return "\n\n".join(["INT. LAMP ROOM - NIGHT", *blocks])


# The reader


@pytest.mark.parametrize(
    ("note", "outside"),
    [
        *(
            (note, True)
            for note in ("(V.O.)", "(V/O)", "(VO)", "(O.S.)", "(O/S)", "(OS)", "(O.C.)")
        ),
        *((note, True) for note in ("(OFF)", "(off)", "(v.o.)", "(os)", "(voice over)")),
        *((note, True) for note in ("(Voice-over)", "(OFF SCREEN)", "(off camera)", "(offstage)")),
        *((note, True) for note in ("(V.O.) (CONT'D)", "(CONT'D) (O.S.)", "(O.S., muffled)")),
        *(
            (note, True)
            for note in ("(on the radio, V.O.)", "（V.O.）", "（Ｖ．Ｏ．）", "(V.O.) ^")
        ),
        *((note, False) for note in ("", "(CONT'D)", "(into the phone)", "(into the radio)")),
        *((note, False) for note in ("(off his look)", "(to Tom, off screen)", "(OFFICER)")),
        *(
            (note, False)
            for note in ("(turns the lamp off)", "(looks off camera)", "(para os dois)")
        ),
    ],
)
@pytest.mark.parametrize("name", ["MIRA", "रमा", "@Žofie", "AYŞE HANIM", "花子"])
def test_a_note_says_that_nobody_sees_the_speaker(name: str, note: str, outside: bool) -> None:
    if name.startswith("@") and not outside and note != note.upper():
        note = ""  # after @, a note in small letters is a part of the name
    cue = f"{name} {note}".strip()
    (scene,) = parse(f"{cue}\nHello there.")
    (beat,) = scene["beats"]
    assert beat["speaker"] == speaker(cue) == name.removeprefix("@")
    assert bool(beat.get("outside")) is outside


@pytest.mark.parametrize(
    ("notes", "outside", "delivery"),
    [
        ("(O.S.)", True, None),
        ("(V.O.)", True, None),
        ("（Ｖ．Ｏ．）", True, None),
        ("(off screen)", True, None),
        ("(V.O., quiet)", True, "quiet"),
        ("(on the radio, V.O., quiet)", True, "on the radio, quiet"),
        ("(quietly)\n(O.S.)", True, "quietly"),
        ("(quietly)", False, "quietly"),
        ("(to Tom, off screen)", False, "to Tom, off screen"),
    ],
)
def test_the_note_can_be_below_the_name(notes: str, outside: bool, delivery: str | None) -> None:
    """As the text of the tool shows it for "(tired)". Only above the words: later she walked out."""
    (beat,) = parse(f"MIRA\n{notes}\nHello there.")[0]["beats"]
    assert (bool(beat.get("outside")), beat.get("delivery")) == (outside, delivery)
    assert read(room("Tom waits.", f"MIRA\n{notes}\nHello there."))
    (beat,) = parse(f"MIRA\nHello.\n{notes}\nGoodbye.")[0]["beats"]
    assert beat["line"] == "Hello. Goodbye." and "outside" not in beat


def test_we_see_who_speaks_and_then_listens() -> None:
    (scene,) = read(BOOTH)
    assert scene["characters"] == ["char/old-thomas"]  # nobody sees Ira in this scene
    (shot,) = scene["shots"]
    assert shot["description"] == "Old Thomas speaks." and "characters" not in shot
    assert [row["speaker"] for row in shot["dialogue"]] == ["char/old-thomas", "char/ira"]
    assert shot["duration"] == "5.5s"  # 2.5 s and 3 s


def test_a_voice_over_an_action() -> None:
    """The shot lasts as long as the longer one: the action, or all lines over it."""
    lamp, walk = (
        "The lamp turns.",
        "The keeper climbs the long stairs of the lighthouse to the lamp.",
    )
    assert rows(room(lamp, f"IRA (V.O.)\n{LONG}")) == [(lamp, [], [f"ira: {LONG}"], 5.5)]
    assert rows(room(walk, "IRA (V.O.)\nI was ten."))[0][3] == rows(room(walk))[0][3] == 5
    both = rows(room(lamp, "IRA (V.O.)\nI was ten.", "TOM (O.S.)\nI was not."))
    assert both == [(lamp, [], ["ira: I was ten.", "tom: I was not."], 3.0)]


def test_a_narrator_comes_first() -> None:
    lamp, dog = "The lamp turns.", "A dog barks."
    said = "IRA (V.O.)\nI was ten."
    assert rows(room(said, lamp, dog)) == [
        (lamp, [], ["ira: I was ten."], 2.0),
        (dog, [], [], 2.0),
    ]
    # No action before the next line: the words stay in their order.
    assert rows(room(said, "TOM\nHello.", lamp)) == [
        ("Lamp room, with nobody in it.", [], ["ira: I was ten."], 1.5),
        ("Tom speaks.", ["tom"], ["tom: Hello."], 1.5),
        (lamp, ["tom"], [], 2.0),
    ]
    assert rows(room(said)) == [("Lamp room, with nobody in it.", [], ["ira: I was ten."], 1.5)]
    assert rows(said)[0][0] == "The place, with nobody in it."  # a script with no heading
    # Two long ones: the second one does not fit.
    long = rows(room(f"IRA (V.O.)\n{LONG}", f"IRA (V.O.)\n{LONG}", lamp, dog))
    assert [(row[0], len(row[2]), row[3]) for row in long] == [
        (lamp, 1, 5.5),
        ("Lamp room, with nobody in it.", 1, 5.5),
        (dog, 0, 2.0),
    ]


def test_what_does_not_fit_gets_a_shot_of_its_own() -> None:
    three = room("OLD THOMAS\nHello.", *[f"IRA (O.S.)\n{LONG}"] * 2)
    assert rows(three) == [
        ("Old Thomas speaks.", ["old-thomas"], ["old-thomas: Hello.", f"ira: {LONG}"], 7.0),
        ("Old Thomas listens.", ["old-thomas"], [f"ira: {LONG}"], 5.5),
    ]
    tag = room("OLD THOMAS\nHello.", "IRA (O.S.)\n[ECU 85mm 4s] Where?", "IRA (O.S.)\nWhen?")
    assert rows(tag) == [
        ("Old Thomas speaks.", ["old-thomas"], ["old-thomas: Hello."], 1.5),
        ("Old Thomas listens.", ["old-thomas"], ["ira: Where?", "ira: When?"], 5.5),
    ]
    (scene,) = read(tag)
    assert [shot["camera"]["framing"] for shot in scene["shots"]] == [
        "close_up",
        "extreme_close_up",
    ]
    two = rows(room("TOM\nHi.", "MIRA\nHi.", "Tom and Mira look up.", *[f"IRA (O.S.)\n{LONG}"] * 2))
    assert two[-1][:2] == ("Tom and Mira listen.", ["tom", "mira"])


def test_the_speaker_is_never_in_the_picture_of_their_voice() -> None:
    """The format says who is outside only by leaving them out of the shot. So the thoughts of a
    person whom the picture shows cannot be over that picture: they are heard over the place."""
    walk = "Mira walks on the beach."
    assert rows(room(walk, "MIRA (V.O.)\nI was ten.", "She stops.")) == [
        (walk, ["mira"], [], 2.5),
        ("Lamp room, with nobody in it.", [], ["mira: I was ten."], 1.5),
        ("She stops.", ["mira"], [], 2.0),
    ]
    first = rows(room("MIRA (V.O.)\nI was ten.", walk))
    assert [row[0] for row in first] == ["Lamp room, with nobody in it.", walk]
    # She is in the scene, and this picture does not have her.
    late = rows(room("Tom waits.", "MIRA (O.S.)\nI come!", walk, "TOM\nHi."))
    assert late[0][1:3] == (["tom"], ["mira: I come!"]) and late[1][1] == ["tom", "mira"]


def test_words_that_are_no_picture() -> None:
    lines = (
        "SERIES OF SHOTS - THE MUSIC ON THE WATER",
        "MONTAGE",
        "MONTAGE - MIRA AT WORK",
        "BEGIN MONTAGE",
        "Montage:",
        "END MONTAGE",
        "END OF MONTAGE",
        "END SERIES",
        "END OF SERIES OF SHOTS",
        "INTERCUT - MIRA AND TOM",
        "BACK TO SCENE",
        "THE END",
        "The end.",
        "FIN",
        "ENDE",
    )
    for line in lines:
        (scene,) = read(room("The lamp turns.", line, "A dog barks."))
        assert [one["description"] for one in scene["shots"]] == ["The lamp turns.", "A dog barks."]
        assert line in scene["script"]
    for action in (
        "The end of the pier breaks off.",
        "Montage of old photos on the wall.",
        "Fin runs into the water.",
        "THE ENDLESS SEA.",
    ):
        assert [row[0] for row in rows(room(action))] == [action]
    assert rows("FIN\nI am Fin.")[0][2] == ["fin: I am Fin."]
    # No action is lost, on the same line or on the next one.
    want = ["Mira runs.", "Tom falls down."]
    assert [row[0] for row in rows(room("MONTAGE - Mira runs. Tom falls down."))] == want
    assert [row[0] for row in rows(room("CUT TO:\nMira runs. Tom falls down."))] == want
    assert [
        row[0] for row in rows(room("SERIES OF SHOTS\n- Mira runs.\n- Tom falls down."))
    ] == want
    for word in ("INTERCUT -", "BACK TO SCENE -", "BACK TO SCENE.", "END OF MONTAGE:"):
        text = room("The lamp turns.", f"{word} Mira runs. Tom falls down.")
        assert [row[0] for row in rows(text)] == ["The lamp turns.", *want]
    assert [row[0] for row in rows(room("MONTAGE - मीरा दौड़ती है।"))] == ["मीरा दौड़ती है।"]


@pytest.mark.parametrize(
    ("line", "said"),
    [
        *(
            (line, True)
            for line in (
                "MONTAGE - Mira cries in the kitchen",  # an action, or a title: nobody can know
                "MONTAGE of their summer: they swim, they dance.",
                "INTERCUT BETWEEN Mira and Tom running.",
                "INTERCUT - INT. Mira's car / INT. Tom's house",
            )
        ),
        *(
            (line, False)
            for line in (
                "MONTAGE - MIRA AT WORK",
                "INTERCUT - INT. CAR / INT. HOUSE",
                "INTERCUT - MR. SMITH'S CAR / KITCHEN",
                "Intercut",
                "THE END",
                "CUT TO:",
            )
        ),
    ],
)
def test_an_agent_sees_what_made_no_shot(
    line: str,
    said: bool,
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
) -> None:
    script = room("The lamp turns.", line, "A dog barks.")
    done = change(episode={"id": "e01", "script": script})
    assert [shot["words"] for shot in done["episodes"][0]["shots"]] == [
        "The lamp turns.",
        "A dog barks.",
    ]
    assert list(load(root).of_kind("location")) == ["loc/lamp-room"]  # INTERCUT makes no place
    assert any(f"no shot shows {line!r}" in one for one in done["changed"]) is said


@pytest.mark.parametrize(
    "marks", ["-- |-- ", "- |- ", "– |– ", "• |• ", "* |* ", "A) |B) ", "1. |2. "]
)
@pytest.mark.parametrize("gap", ["\n", "\n\n"])
def test_the_items_of_a_list(marks: str, gap: str) -> None:
    """Each item is one shot, also with two sentences."""
    a, b = marks.split("|")
    text = f"{a}Tom stops counting. A coin rolls away.{gap}{b}A heron turns\nits head."
    assert [row[0] for row in rows(room(text))] == [
        "Tom stops counting. A coin rolls away.",
        "A heron turns its head.",
    ]
    assert f"{b}A heron" in read(room(text))[0]["script"]


def test_what_is_no_list() -> None:
    for text in (
        "- 5 degrees on the wall.",
        "- 5 degrees on the wall.\n\n- 7 degrees at night.",
        "A. S. Pushkin reads a letter.",
        "- A heron on a post.",  # one item
        "1. A heron on a post.",
    ):
        assert [row[0] for row in rows(room(text))] == text.split("\n\n")
    # One item is enough below a montage, also after a voice.
    text = room("MONTAGE", "- Tom runs.", "IRA (V.O.)\nHe ran.", "- Tom falls.", "- 5 degrees.")
    assert [row[0] for row in rows(text)] == ["Tom runs.", "Tom falls.", "- 5 degrees."]
    assert rows(room("MIRA\n- You!\n- Me?"))[0][2] == ["mira: - You! - Me?"]


def test_a_tag_beside_the_name() -> None:
    """Bug fixed (in each version with tags, 0 reports): these were silent pictures."""
    for cue in ("[CU 50mm 3s] MIRA", "MIRA [CU 50mm 3s]", "[CU 50mm 3s] @Mira"):
        assert rows(f"{cue}\nYou are late.") == [
            ("Mira speaks.", ["mira"], ["mira: You are late."], 3.0)
        ]
    for cue in ("MIRA [CU 50mm 3s] (V.O.)", "MIRA (V.O.) [CU 50mm 3s]", "[CU 50mm 3s] MIRA (V.O.)"):
        shot = rows(room("The lamp turns.", f"{cue}\nYou are late."))[1]
        assert shot == ("Lamp room, with nobody in it.", [], ["mira: You are late."], 3.0)
        assert "[" not in parse(f"{cue}\nYou are late.")[0]["script"]


@pytest.mark.parametrize(
    "before", ["A dog؟ ", "کتا۔ ", "「犬」", "『犬』", "«A dog» ", "A dog barks\n"]
)
def test_a_tag_with_only_a_framing_starts_a_shot(before: str) -> None:
    shots = read(f"{before}[CU] An eye opens.")[0]["shots"]
    assert [one["description"] for one in shots] == [before.strip(), "An eye opens."]
    assert shots[1]["camera"]["framing"] == "close_up"
    assert len(read("She writes [CU] on the wall.")[0]["shots"]) == 1


def test_the_last_ferry() -> None:
    """The script of the first real plan: who is in the picture of each scene, and who is heard."""
    scenes = read(FERRY)
    ira, thomas, captain = "char/ira", "char/old-thomas", "char/captain"
    assert [scene["characters"] for scene in scenes] == [
        [ira],
        [thomas],
        [ira, thomas, captain],
        [captain],
        [captain, ira],
        [thomas, ira],
    ]
    assert [len(scene["shots"]) for scene in scenes] == [5, 4, 8, 3, 6, 5]
    lines = [
        [
            (shot["description"], [row["speaker"] for row in shot["dialogue"]])
            for shot in scene["shots"]
            if shot.get("dialogue")
        ]
        for scene in scenes
    ]
    assert lines == [
        [("Ira speaks (out of breath).", [ira])],
        [
            ("Old Thomas speaks.", [thomas, ira]),
            ("Old Thomas speaks (looks up at last).", [thomas]),
        ],
        [],
        [("Captain speaks (into the radio).", [captain, thomas])],
        [("Captain speaks (from the deck).", [captain])],
        [("Old Thomas speaks (quietly, to nobody).", [thomas])],
    ]
    words = [shot["description"] for scene in scenes for shot in scene["shots"]]
    assert not [one for one in words if one.startswith("-") or "SERIES" in one or "THE END" in one]
    assert words[14:17] == [
        "A heron on a post turns its head.",
        "Old Thomas stops counting. A coin rolls off the table.",
        "On the ferry, the CAPTAIN (50s, a woman with short white hair) puts her hand on the wheel "
        "and listens.",
    ]
    said = [row["line"] for s in scenes for shot in s["shots"] for row in shot.get("dialogue", [])]
    assert len(said) == 8 and said[1:3] == [
        "Next one is at six in the morning.",
        "I have a concert at eight. On the other side.",
    ]
    assert "SERIES OF SHOTS - THE MUSIC" in scenes[2]["script"]
    assert scenes[-1]["script"].endswith("FADE OUT.\n\nTHE END")


# The show


@pytest.fixture
def booth(root: Path, change: Change) -> dict[str, Any]:  # noqa: F811
    done: dict[str, Any] = change(title="The Last Ferry", episode={"script": BOOTH})
    return done


SHOT = "e01/s01/sh010"


def test_nobody_moves_a_mouth_for_the_voice(booth: dict[str, Any], root: Path) -> None:  # noqa: F811
    view = resolve(load(root), SHOT)
    for text in (prompt(view, "video", from_frame=True), prompt(_pins(view), "video")):
        assert "Old Thomas's mouth moves to speak a short line" in text
        assert "Then everybody in the picture listens with a closed mouth" in text
        assert "Ira" not in text and "char/ira" not in text
    text = prompt(view, "video")
    assert 'Old Thomas says: "Next one is at six."' in text
    assert 'A voice from outside the picture says: "I have a concert at eight."' in text
    assert "Ira" not in text and "Ira" not in prompt(view, "keyframe")

    set_shot_direction(load(root), SHOT, characters=[])
    view = resolve(load(root), SHOT)
    for text in (prompt(view, "video", from_frame=True), prompt(_pins(view), "video")):
        assert "Nobody in the picture speaks" in text and "mouth moves" not in text
    assert "Nobody in the picture speaks." in prompt(view, "video")


def _pins(view: dict[str, Any]) -> dict[str, Any]:
    return view | {"camera": view["camera"] | {"render": "reference"}}


def test_the_voice_of_somebody_outside(
    booth: dict[str, Any],
    root: Path,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    """Another voice makes the voice take old, and no picture."""
    cast.draw(load(root), engine=engine, yes=True)
    set_voice(load(root), "char/ira", "ira-1", "Ira one")
    made = {
        kind: render(load(root), SHOT, kind=kind, engine=engine, yes=True)["takes"][-1]
        for kind in ("keyframe", "video", "audio")
    }
    p = load(root)
    heard = p.docs[made["audio"]]
    assert heard.data["kind"] == "audio" and not any(stale(p, take) for take in made.values())
    view = resolve(p, SHOT)
    assert [one["id"] for one in view["heard"]] == ["char/ira"]
    assert view["heard"][0]["voice"]["id"].startswith("voice/")
    set_voice(load(root), "char/ira", "ira-2", "Ira two")
    p = load(root)
    assert {kind: stale(p, take) for kind, take in made.items()} == {
        "keyframe": False,
        "video": False,
        "audio": True,
    }


@pytest.mark.parametrize(
    ("show", "digest"),
    [
        (sample_path, "425218832464760cdfe899585a9801c75cef264e9a2df482675a01878015b523"),
        (lamp_oil_path, "ab8581dc9a3193f64d746a9f8a16b5f4a15efbae400e3f881810e7b0b8d47d34"),
    ],
)
def test_the_hashes_of_a_show_with_no_voice_from_outside(
    show: Any, digest: str, tmp_path: Path
) -> None:
    """The digest of all hashes is from the engine before this rule (2026-12-28): no take of a show
    gets old."""
    source = show()
    media = json.loads(rows.read_text()) if (rows := source / "media.json").is_file() else {}
    folder = Path(shutil.copytree(source, tmp_path / "show"))
    for rel in media:
        (folder / rel).parent.mkdir(parents=True, exist_ok=True)
        (folder / rel).write_bytes(b"")
    p = load(folder, hashes={rel: row["sha256"] for rel, row in media.items()})
    views = {shot: resolve(p, shot) for shot in sorted(p.of_kind("shot"))}
    kinds = ("keyframe", "video", "audio")
    hashes = {shot: {k: inputs_hash(view, k) for k in kinds} for shot, view in views.items()}
    assert hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest() == digest
    assert not any("heard" in view for view in views.values())
    assert not any(stale(p, take) for take in p.of_kind("take"))


def test_who_is_only_heard_needs_no_picture(
    booth: dict[str, Any],
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    p = load(root)
    assert list(cast.next_ones(p)) == ["char/old-thomas"]
    issues = [str(one) for one in validate(p)]
    assert not [one for one in issues if "char/ira" in one]
    assert [one for one in issues if NO_PICTURE in one and "char/old-thomas" in one]
    missing = " ".join(booth["missing"])
    assert "char/old-thomas" in missing and "char/ira" not in missing and booth["unused"] == []
    ira = next(row for row in booth["characters"] if row["id"] == "char/ira")
    assert ira["only_heard"] and "draw" not in ira
    row = next(one for one in summary(p)["bible"]["character"] if one["id"] == "char/ira")
    assert (row["used_in"], row["heard_in"], row["draw"]) == ([], [SHOT], "new")
    rows_ = {one["entry"]: one for one in work(p, engine=engine)["entries"]}
    assert rows_["char/ira"]["only_heard"] and "only_heard" not in rows_["char/old-thomas"]
    # The director can draw her on her page. The picture of the shot does not get it.
    cast.draw(p, engine=engine, entries=["char/ira"], yes=True)
    p = load(root)
    assert p.docs["char/ira"].data["sheet"] and references(resolve(p, SHOT)) == []
    # A picture shows her in the next film: now the step draws her.
    more = {"id": "e02", "title": "Two", "script": "IRA\nI am here."}
    assert "only_heard" not in next(
        one for one in change(episode=more)["characters"] if one["id"] == "char/ira"
    )


def test_the_plan_and_the_way_back(root: Path, change: Change) -> None:  # noqa: F811
    """The script of the answer gives the same shots again, with nobody more in a picture."""
    more = room(
        "MIRA (V.O.)\nI was ten.",
        "The lamp turns.",
        "Tom waits.",
        "MIRA (O.S.)\n(far away)\nI come!",
        f"MIRA (O.S.)\n{LONG}",
        "Mira walks in.",
        "MIRA (V.O.)\n[MS 35mm 4s] I was late.",
        "TOM\n[MS 35mm 3s] Hello.",
        "ANNA (V.O.)\nShe was not late.",
    )
    for script in (FERRY, more):
        first = change(episode={"id": "e01", "script": script})
        plan = change_view(change)
        again = change(episode={"id": "e01", "script": plan["script"]})
        keys = ("tag", "words", "says", "in")
        strip = [
            [{k: shot.get(k) for k in keys} for shot in done["episodes"][0]["shots"]]
            for done in (first, again)
        ]
        assert strip[0] == strip[1]
        assert change_view(change)["script"] == plan["script"]
    assert "MIRA (O.S.)\n(far away)\nI come!" in plan["script"]
    assert "ANNA (V.O.)\nShe was not late." in plan["script"]
    assert "Mira, off screen: I come!" in str(first["episodes"][0]["shots"])


def change_view(change: Change) -> dict[str, Any]:  # noqa: F811
    episode: dict[str, Any] = change()["episodes"][0]
    return episode


def test_an_agent_sees_who_it_left_out(
    booth: dict[str, Any],
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
) -> None:
    done = change(shots={SHOT: []})
    said = " ".join(done["changed"])
    assert f"{SHOT}: Ira and Old Thomas only heard, a voice from outside the picture" in said
    # "Old Thomas speaks." is no picture without him.
    assert load(root).docs[SHOT].data["description"] == "Ticket booth, with nobody in it."
    done = change(shots={SHOT: ["Old Thomas", "Ira"]})
    assert "only heard" not in " ".join(done["changed"])
    assert done["episodes"][0]["shots"][0]["words"] == "Old Thomas speaks."
    # Words that somebody wrote stay.
    from vinci_olf.author import set_shot

    set_shot(load(root), SHOT, description="A coin rolls.")
    assert change(shots={SHOT: ["Ira"]})["episodes"][0]["shots"][0]["words"] == "A coin rolls."
    asked = {"shot": SHOT, "kind": "keyframe"}
    p = load(root)
    assert "Old Thomas: a voice from outside" in try_take(p, engine=engine, **asked)["only_heard"]
    cast.draw(p, engine=engine, entries=["char/ira", "char/old-thomas"], yes=True)
    tried = try_take(
        load(root), engine=engine, **asked, changes={"characters": ["char/old-thomas"]}
    )
    assert "Ira: a voice from outside" in tried["only_heard"]


def test_the_words_follow_a_new_cast(
    booth: dict[str, Any],
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
    thread: str,  # noqa: F811
) -> None:
    """In a new take and in the shot editor too, not only in the plan: "Old Thomas speaks." draws
    him, also when he is only heard."""
    empty = "Ticket booth, with nobody in it."
    out = set_shot_direction(load(root), SHOT, characters=[])
    assert out == {"characters": [], "description": empty}
    assert load(root).docs[SHOT].data["description"] == empty
    assert "description" not in set_shot_direction(load(root), SHOT, characters=[])
    set_shot_direction(load(root), SHOT, characters=None)  # the scene's again: he is back
    assert load(root).docs[SHOT].data["description"] == "Old Thomas speaks."

    cast.draw(load(root), engine=engine, entries=["char/old-thomas"], yes=True)
    render(load(root), SHOT, kind="keyframe", engine=engine, yes=True)
    asked = {"engine": engine, "shot": SHOT, "kind": "keyframe", "changes": {"characters": []}}
    tried = try_take(load(root), **asked)
    assert tried["changes"] == {"characters": [], "description": empty}
    assert tried["before"] == {"characters": None, "description": "Old Thomas speaks."}
    assert load(root).docs[SHOT].data["description"] == "Old Thomas speaks."  # nothing is written
    offer = try_take(load(root), **asked, propose=True, text="Nobody there.", thread=thread)
    done = confirm(load(root), thread, offer["id"], engine=engine, max_total=0)
    assert done["proposal"]["state"] == "ready", done
    data = load(root).docs[SHOT].data
    assert (data["characters"], data["description"]) == ([], empty)
    assert "Thomas" not in prompt(resolve(load(root), SHOT), "keyframe")

    mine = {"characters": ["char/old-thomas"], "description": "He counts coins."}
    tried = try_take(load(root), **(asked | {"changes": mine}))
    assert tried["changes"] == mine  # the words of the agent stay


def test_the_mouth_of_an_anime_show(root: Path, change: Change) -> None:  # noqa: F811
    """``kuchipaku-hold`` moves the mouth of the first person: a voice from outside has none."""
    change(
        look={"medium": "2D anime"},
        episode={"script": BOOTH + "\nThe lamp turns.\n\nIRA (V.O.)\nOh."},
    )
    p = load(root)
    first, second = (p.docs[f"e01/s01/sh0{n}0"].data for n in (1, 2))
    assert first["camera"]["template"] and first["characters"] == ["char/old-thomas"]
    assert "template" not in second["camera"] and second["dialogue"]
    change(shots={SHOT: []})
    assert "mouth moves" not in prompt(resolve(load(root), SHOT), "video", from_frame=True)


def test_the_names_below_a_film(
    booth: dict[str, Any],
    root: Path,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Subtitles, the e-conte and the mock render have her name, never ``char/ira``."""
    p, view = load(root), resolve(load(root), SHOT)
    clip = {"index": 0, "start": 0.0, "length": 5.5, "dialogue": view["dialogue"]}
    assert [text for _, _, text in cues({"clips": [clip]}, _first_names(p))] == [
        "Thomas: Next one is at six.",
        "Ira: I have a concert at eight.",
    ]
    seen: list[str] = []

    def burn(_: Path, to: Path, texts: list[tuple[float, float, str]], **__: Any) -> None:
        to.touch()
        seen.extend(text for *_, text in texts)

    def wrapped(text: str, *more: Any) -> list[str]:
        seen.append(text)
        return wrap(text, *more)

    wrap = letters.wrap
    monkeypatch.setattr("vinci_media.episode.burn_cues", burn)
    monkeypatch.setattr("vinci_media.camera.encode", lambda *_, **__: None)
    monkeypatch.setattr(letters, "wrap", wrapped)
    previs.write_mock(p, {SHOT: view}, {SHOT: {}}, tmp_path / "mock.mp4")
    assert seen == ["Thomas: Next one is at six.", "Ira: I have a concert at eight."]
    previs.write_sheet(p, "e01", {SHOT: view}, staging(p, {SHOT: view}), tmp_path)
    assert "THOMAS: Next one is at six.\nIRA: I have a concert at eight." in seen
    assert errors(root) == [one for one in errors(root) if NO_PICTURE in one]

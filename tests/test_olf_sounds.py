"""A director points at a sound: the citation in the threads, for the agent and in a .volf, and the
/olf/sounds route (vinci_olf.sounds, COREPRODUC-867)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from vinci_daemon.olf_agents import _note
from vinci_olf import OlfError, load
from vinci_olf.edit import set_cut, set_select
from vinci_olf.marks import place
from vinci_olf.package import pack, unpack
from vinci_olf.threads import threads

from test_olf_threads import (  # noqa: F401 - fixtures
    SHOT,
    Call,
    call,
    client,
    director,
    listed,
    path,
    show_files,
)

VOICE = f"{SHOT}/a1"


@pytest.fixture
def film(client: TestClient, path: str) -> str:  # noqa: F811
    """The sample with a dialogue take of ``SHOT``, on the second clip of the cut."""
    body = {"path": path, "shot": SHOT, "kind": "audio"}
    assert client.post("/olf/render", json=body).status_code == 200
    set_select(load(path), SHOT, audio="a1")
    clip = {"take": f"{SHOT}/v1", "in": 1.0, "out": 3.0, "audio": "separate"}
    set_cut(load(path), "e02", [{"take": f"{SHOT}/kf1"}, clip])
    return path


def cite(take: str = VOICE, time: float = 0.5, clip: int = 1, **sound: Any) -> dict[str, Any]:
    cut = {"episode": "e02", "clip": clip, "time": 4.5}
    return {"take": take, "time": time, "cut": cut, "sound": sound}


def test_a_note_points_at_a_sound(client: TestClient, call: Call, film: str) -> None:  # noqa: F811
    before = show_files(film)
    takes = call("status")["takes"]
    parts = ["Slower: ", {"cite": 1}]
    sent = director(client, film, parts=parts, cites=[cite(kind="voice", line=1)])
    assert "error" not in sent, sent
    (row,) = listed(client, film)
    (one,) = row["messages"][0]["cites"]
    assert (one["shot"], one["take"], one["kind"], one["time"]) == (SHOT, VOICE, "video", 0.5)
    sound = dict(one["sound"])
    assert 0 <= sound.pop("from") < sound.pop("to") <= one["duration"] + 0.05
    who = {"speaker": "char/mira", "name": "Mira", "words": "You kept the key?"}
    assert sound == {"kind": "voice", "line": 1} | who
    # A citation of a sound changes no take, no hash and no file of the show.
    assert show_files(film) == before and call("status")["takes"] == takes
    # The agent gets it in the tool, and in its turn with who speaks and the words.
    (seen,) = call("threads")["threads"][0]["messages"][0]["cites"]
    assert seen["sound"]["words"] == "You kept the key?"
    note = _note(row["messages"][0]).splitlines()[1]
    assert note.startswith(
        f'[1] SOUND of take {VOICE}, 0.5 s: Mira says "You kept the key?" (line 1, '
    )
    assert note.endswith(", heard in the cut of e02, at 4.5 s, clip 1")
    # A correction keeps the citation as it is, also when the take has another file now.
    key = row["messages"][0]["id"]
    again = director(client, film, parts=parts, cites=[one], thread=row["id"], replaces=key)
    assert again["message"]["cites"][0]["sound"] == one["sound"]


def test_each_kind_of_sound(client: TestClient, call: Call, film: str) -> None:  # noqa: F811
    cue, body = "e02/cue/slow-piano", {"path": film, "episode": "e02", "yes": True}
    body |= {"description": "Slow piano", "duration": 3, "start": 2}
    assert client.post("/olf/cue", json=body).status_code == 200
    cites = [
        cite(kind="voice"),
        cite(f"{cue}/a1", 0.5, kind="music"),
        cite(f"{SHOT}/v1", 1.2, kind="clip"),
        cite(f"{SHOT}/v1", 1.2, kind="missing", line=1),
        cite(f"{SHOT}/kf1", 0, 0, kind="missing", line=1),
    ]
    sent = director(client, film, text="", cites=cites)
    assert "error" not in sent, sent
    (row,) = listed(client, film)
    assert row["title"] == 'Mira says "You kept the key?"'
    lines = _note(row["messages"][0]).splitlines()[1:]
    assert 'music: "Slow piano"' in lines[1] and "the sound of the clip" in lines[2]
    said = 'no voice take in the film yet: Mira says "You kept the key?"'
    assert lines[3].startswith(f"[4] a line of {SHOT} with {said}") and said in lines[4]
    # The music belongs to no shot: the note stays with the shot that the director saw.
    assert row["messages"][0]["cites"][1]["shot"] == SHOT
    answer = client.get("/olf/sounds", params={"path": film, "episode": "e02"}).json()
    assert [r["kind"] for r in answer["sounds"]] == ["music", "voice"]
    assert answer["sounds"][0]["from"] == 2


@pytest.mark.parametrize(
    ("wrong", "why"),
    [
        (cite(kind="clip"), "has no such sound"),
        (cite(kind="song"), "has no such sound"),
        (cite(kind=["voice"]), "has no such sound"),
        (cite() | {"sound": "voice"}, "has no such sound"),
        (cite(kind="voice", line=2), "has 1 lines of dialogue, not 2"),
        (cite(kind="voice", line=True), "counts from 1"),
        (cite(f"{SHOT}/v1", kind="missing"), "has no such sound"),
        (cite(time=99, kind="voice"), "is not inside"),
        (cite(kind="voice") | {"sound": None}, "has no picture to cite"),
        (
            cite(kind="voice") | {"mark": {"kind": "point", "x": 0, "y": 0}},
            "no mark on the picture",
        ),
    ],
)
def test_a_wrong_sound_says_what_to_change(
    client: TestClient,  # noqa: F811
    film: str,
    wrong: dict[str, Any],
    why: str,
) -> None:
    assert why in director(client, film, text="x", cites=[wrong])["error"]


def test_a_sound_goes_with_the_show(client: TestClient, film: str, tmp_path: Path) -> None:  # noqa: F811
    director(client, film, text="Softer", cites=[cite(kind="voice", line=1)])
    pack(load(film), tmp_path / "show.volf")
    other = unpack(tmp_path / "show.volf", tmp_path / "other")
    assert threads(other) == threads(Path(film))
    # A file with a wrong sound is skipped, and it never stops the list.
    (file,) = (Path(film) / "threads").glob("th-*.yaml")
    text = file.read_text(encoding="utf-8")
    for old, new in (
        ("kind: voice", "kind: song"),
        ("line: 1", "line: x"),
        ("name: Mira", "name: 3"),
    ):
        assert old in text
        file.write_text(text.replace(old, new), encoding="utf-8")
        assert threads(Path(film)) == []


def test_the_view_shows_where_a_sound_plays(film: str) -> None:
    clip = load(film)
    assert place(clip, take=VOICE, time=0.5) == {"episode": "e02", "at": "cut", "time": 4.5}
    assert place(clip, take="a1", shot=SHOT) == {"episode": "e02", "at": "cut", "time": 4.0}
    with pytest.raises(OlfError, match="does not play its second 3: show e02/s03/sh014 in its"):
        place(clip, take=VOICE, time=3)
    set_cut(load(film), "e02", [{"take": f"{SHOT}/v1"}])
    with pytest.raises(OlfError, match="is a sound with no picture, and the cut of e02 does not"):
        place(load(film), take=VOICE, time=0.5)


def test_the_route_says_what_is_wrong(client: TestClient, film: str) -> None:  # noqa: F811
    one = client.get("/olf/sounds", params={"path": film, "take": VOICE}).json()
    assert [(row["take"], row["from"]) for row in one["sounds"]] == [
        (VOICE, one["sounds"][0]["time"])
    ]
    wrong = client.get("/olf/sounds", params={"path": film, "take": "nope"})
    assert wrong.status_code == 400 and "no such take" in wrong.json()["detail"]

"""Another film of an episode that an agent proposes, and that the director uses (vinci.olf_cut,
/olf/film, vinci_olf.film): COREPRODUC-1023."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import vinci_olf.film as olf_film
from fastapi.testclient import TestClient
from vinci_olf import OlfError, load
from vinci_olf.api import lamp_oil_path
from vinci_olf.cut import cut_view
from vinci_olf.edit import set_clip, set_cut, set_take
from vinci_olf.project import own_fields, read

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401
from test_olf_threads import JSON, client, director, listed  # noqa: F401

S1, S3 = "e01/s01", "e01/s03"
ALL = [{"clip": n} for n in range(10)]
PIANO = {"kind": "music", "description": "slow piano", "duration": 12, "start": 21}
HAND = """id: e01
title: Lamp Oil
# the whole film, by hand
cut:  # ten clips
  # the cold open
  - { take: e01/s01/sh010/v1, in: 1.0s }   # slow
  - { take: e01/s01/sh020/v2, grade: { warmth: 20 } }
  - { take: e01/s01/sh030/v2 }  # the gate
  # they talk
  - { take: e01/s01/sh040/v1, audio: separate }
  - { take: e01/s01/sh050/v2, audio: separate }

# what one hears
audio:
  - { take: e01/cue/waves/a1, start: 2.0s, volume: 0.5 }  # low
cues:
  waves: { kind: music, description: "Distant waves", duration: 8s }
synopsis: Mira brings the lamp oil.
"""


@pytest.fixture
def film(tmp_path: Path) -> str:
    """A copy of the Lamp Oil sample: ten clips, no music, and no media on this computer. A small
    file takes the place of each picture of the bible, so the shots resolve."""
    sample = lamp_oil_path()
    assert sample
    root = tmp_path / "lamp"
    shutil.copytree(sample, root)
    for name in json.loads((root / "media.json").read_text()):
        if name.startswith("bible/"):
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_bytes(b"picture")
    return str(root)


@pytest.fixture
def hand(film: str) -> str:
    """The same show with a film of five clips and one sound that somebody wrote by hand."""
    root = Path(film)
    (root / "episodes/e01/episode.yaml").write_text(HAND)
    (root / "takes/e01/cue/waves").mkdir(parents=True)
    (root / "takes/e01/cue/waves/a1.yaml").write_text(
        "id: e01/cue/waves/a1\nkind: audio\nstatus: draft\noutput: asset/00ff\nduration: 8s\n"
    )
    return film


Ask = Callable[..., dict[str, Any]]


@pytest.fixture
def ask(client: TestClient) -> Ask:  # noqa: F811
    """Call ``vinci.olf_cut``: its JSON, or the refusal as ``error``."""

    def run(path: str, **arguments: Any) -> dict[str, Any]:
        params = {"name": "vinci.olf_cut", "arguments": {"path": path} | arguments}
        rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params}
        result = client.post("/mcp", content=json.dumps(rpc), headers=JSON).json()["result"]
        text = result["content"][0]["text"]
        return {"error": text} if result.get("isError") else json.loads(text)  # type: ignore

    return run


@pytest.fixture
def propose(client: TestClient, ask: Ask) -> Ask:  # noqa: F811
    """The agent proposes a film in a new thread (or ``thread``): the tool's answer."""

    def run(path: str, **more: Any) -> dict[str, Any]:
        thread = more.pop("thread", "") or director(client, path, text="Change it")["thread"]
        out = ask(path, propose=True, text="Like this.", thread=thread, **more)
        assert "error" not in out, out
        return out

    return run


def post(client: TestClient, path: str, made: dict[str, Any], **more: Any) -> Any:  # noqa: F811
    """The director's press: the answer's JSON, or the refusal as ``(status, reason)``."""
    body = {"path": path, "thread": made["thread"], "message": made["id"]} | more
    answer = client.post("/olf/film", json=body)
    good = answer.status_code == 200
    return answer.json() if good else (answer.status_code, answer.json()["detail"])


def state(client: TestClient, path: str, n: int = 0) -> dict[str, Any]:  # noqa: F811
    """The n-th proposal of the show's newest thread, as the Studio reads it."""
    rows = [m["proposal"] for m in listed(client, path)[0]["messages"] if "proposal" in m]
    return rows[n]  # type: ignore[no-any-return]


def file_of(path: str) -> Path:
    return Path(path) / "episodes/e01/episode.yaml"


def takes(path: str) -> list[str]:
    return [row["take"] for row in load(path).docs["e01"].data["cut"]]


def everything(path: str) -> dict[Path, bytes]:
    """Every file of the show but its threads."""
    root = Path(path)
    return {f: f.read_bytes() for f in root.rglob("*") if f.is_file() and "threads" not in f.parts}


def test_look_gives_the_film_and_writes_nothing(ask: Ask, film: str) -> None:
    before = everything(film)
    seen = ask(film)
    assert (seen["episode"], seen["length"], len(seen["clips"])) == ("e01", 45.0, 10)
    first, talk = seen["clips"][0], seen["clips"][3]
    assert (first["clip"], first["name"], first["take"]) == (0, "Shot 01", f"{S1}/sh010/v1")
    assert (first["in"], first["out"], first["file_length"]) == (0.0, 5.0, 5.9)
    assert first["shows"].startswith("The cliff path") and first["transition"] == "cut"
    assert (talk["start"], talk["audio"], talk["recorded_voice"]) == (13.0, "separate", True)
    assert talk["says"] == [{"who": "Tomas", "words": "You brought the oil."}]
    assert seen["sounds"] == seen["more_takes"] == seen["more_sounds"] == []
    # A clip that goes out is then one of the takes that can come in again.
    p = load(film)
    set_cut(p, "e01", p.docs["e01"].data["cut"][1:])
    (more,) = ask(film)["more_takes"]
    assert (more["name"], more["take"]) == ("Shot 01", f"{S1}/sh010/v1")
    set_cut(load(film), "e01", [{"take": f"{S1}/sh010/v1"}, *p.docs["e01"].data["cut"]])
    assert everything(film) == before


def swap(rows: list[Any], a: int, b: int) -> list[Any]:
    rows = list(rows)
    rows[a], rows[b] = rows[b], rows[a]
    return rows


def one(n: int, **more: Any) -> list[Any]:
    """The film as it is, with something else for one clip."""
    return [*ALL[:n], {"clip": n} | more, *ALL[n + 1 :]]


@pytest.mark.parametrize(
    ("clips", "length", "changes"),
    [
        (one(2, out=2.8), 43.8, [f"{S1}/sh030 is 1.2 s shorter"]),
        (one(0, **{"in": 2, "out": 5}), 43.0, [f"{S1}/sh010 is 2 s shorter at its start"]),
        (
            one(0, **{"in": 2}),
            43.9,
            [f"{S1}/sh010 starts 2 s later in its take and is 1.1 s shorter"],
        ),
        (
            one(0, **{"in": 2, "out": 4.5}),
            42.5,
            [f"{S1}/sh010 is 2 s shorter at its start and 0.5 s at its end"],
        ),
        (one(0, **{"in": 0.5, "out": 5.5}), 45.0, [f"{S1}/sh010 plays another part of its take, "]),
        (one(1, out=5.9), 46.9, [f"{S1}/sh020 is 1.9 s longer"]),
        (ALL[:5] + ALL[6:], 42.0, [f"{S1}/sh060 goes out of the film"]),
        (swap(ALL, 3, 4), 45.0, [f"{S1}/sh050 plays before {S1}/sh040"]),
        ([ALL[8], *ALL[:8], ALL[9]], 45.0, [f"{S3}/sh050 plays before {S1}/sh010"]),
        ([*ALL[1:], ALL[0]], 45.0, [f"{S1}/sh010 plays at the end"]),
        (one(9, transition="fade"), 44.5, [f"A fade into {S3}/sh090"]),
        (one(3, audio="own"), 45.0, [f"{S1}/sh040 plays its own sound, not the recorded voice"]),
        ([*ALL, ALL[0]], 50.0, [f"{S1}/sh010 plays again at the end"]),
        ([{"take": f"{S1}/sh010/v1", "out": 4}, *ALL[1:]], 44.0, [f"{S1}/sh010 is 1 s shorter"]),
    ],
)
def test_each_change_of_the_clips(
    ask: Ask, film: str, clips: list[Any], length: float, changes: list[str]
) -> None:
    before = everything(film)
    out = ask(film, clips=clips)
    assert (out["problems"], out["length_now"], out["length"]) == ([], 45.0, length)
    assert len(out["changes"]) == len(changes)
    for said, want in zip(out["changes"], changes, strict=True):
        assert said.startswith(want), said
    assert "id" not in out and everything(film) == before


def test_what_is_wrong_is_said_and_never_proposed(
    client: TestClient,  # noqa: F811
    ask: Ask,
    film: str,
) -> None:
    root = Path(film)
    (root / "takes/e02/s01/sh010").mkdir(parents=True)
    other = (root / "takes/e01/s01/sh010/v1.yaml").read_text().replace("e01/s01", "e02/s01")
    (root / "takes/e02/s01/sh010/v1.yaml").write_text(other)
    draft = f"{S1}/sh010/kf2"
    set_take(load(film), draft, status="rejected")
    for entry, why in (
        ({"clip": 9, "out": 9}, f"{S3}/sh090: its trim (0 s to 9 s) does not fit v5 (8 s long)"),
        ({"clip": 9, "in": 5, "out": 5}, "its trim (5 s to 5 s) does not fit"),
        ({"clip": 9, "out": 0}, "leave the clip out of the list"),
        ({"clip": 9, "in": -1}, "in must be a time in seconds"),
        ({"clip": 10}, "no clip 10: the film has clips 0 to 9"),
        ({"clip": True}, "no clip True"),
        ({"clip": 9, "take": f"{S3}/sh090/v5"}, "one of the two"),
        ({"take": "e02/s01/sh010/v1"}, "a take of another episode: this is the film of e01"),
        ({"take": f"{S1}/sh010/v77"}, "no picture or video take"),
        ({"take": f"{S1}/sh040/a1"}, "no picture or video take"),
        ({"take": draft}, "is not approved"),
        ({"clip": 9, "grade": {"warmth": 9}}, "vinci.olf_grade changes the color"),
        ({"clip": 9, "transition": "wipe"}, "transition must be cut or fade"),
        ({"clip": 0, "audio": "separate"}, "has no recorded voice"),
        ("9", "name a clip of now"),
    ):
        out = ask(film, clips=[*ALL[:9], entry])
        (said,) = out["problems"]
        assert said.startswith("clips[9]: ") and why in said, said
    assert "nothing before it" in ask(film, clips=one(0, transition="fade"))["problems"][0]
    assert "the whole list" in ask(film, clips=[])["problems"][0]
    for sound, why in (
        (PIANO | {"duration": 61}, "duration must be 0.5 to 60, not 61"),
        (PIANO | {"kind": "sfx", "duration": 31}, "duration must be 0.5 to 30"),
        (PIANO | {"description": " "}, "a description of what it is"),
        ({k: v for k, v in PIANO.items() if k != "start"}, "give start"),
        (PIANO | {"volume": 5}, "volume must be 0 to 4"),
        (PIANO | {"duck": "yes"}, "duck must be true or false"),
        (PIANO | {"start": 46}, "after the end of the film (0:45)"),
        ({"sound": 0, "volume": 1}, "no sound 0: the film has 0 sounds"),
        ({"take": f"{S1}/sh040/a1", "start": 1}, "no music or effect"),
        ({"start": 1}, "or a kind for a new one"),
    ):
        (said,) = ask(film, audio=[sound])["problems"]
        assert why in said, said
    thread = director(client, film, text="Change it")["thread"]
    more = {"thread": thread, "text": "So.", "propose": True}
    for fields, why in (
        ({"clips": [*ALL, {"clip": 12}]}, "cannot be proposed yet. clips[10]: no clip 12"),
        ({"clips": ALL}, "the film as it is now"),
        ({}, "needs clips, audio or both"),
        ({"clips": ALL[1:], "text": ""}, "needs thread, and text"),
        ({"clips": ALL[1:], "episode": "e07"}, "give the episode: e01"),
    ):
        assert why in ask(film, **more | fields)["error"]
    assert len(listed(client, film)[0]["messages"]) == 1  # nothing was posted


@pytest.mark.parametrize(("key", "what"), [("cut", "clip"), ("audio", "sound")])
def test_words_in_a_list_of_the_film_stay(ask: Ask, hand: str, key: str, what: str) -> None:
    """A row that is no clip or sound is a note of a person: the tool names it, and leaves it."""
    file = file_of(hand)
    file.write_text(file.read_text().replace(f"\n{key}:", f"\n{key}:\n  - TODO the storm", 1))
    before = everything(hand)
    said = f"row 1 of the {key} in episodes/e01/episode.yaml is no {what}: 'TODO the storm'"
    for more in ({}, {"clips": [{"clip": 1}]}, {"audio": []}):
        assert said in ask(hand, **more).get("error", ""), more
    assert everything(hand) == before


def test_use_it_and_undo_give_the_same_file(
    client: TestClient,  # noqa: F811
    ask: Ask,
    propose: Ask,
    hand: str,
) -> None:
    """Each comment stays with its clip, the grade goes with its clip, and Undo is byte for byte."""
    before = everything(hand)
    clips = [{"clip": 3}, {"clip": 0, "in": 2}, {"clip": 1, "transition": "fade"}, {"clip": 4}]
    made = propose(hand, clips=clips, audio=[{"sound": 0, "start": 1, "duck": True}])
    assert everything(hand) == before
    assert made["changes"] == [
        f"{S1}/sh030 goes out of the film",
        f"{S1}/sh040 plays before {S1}/sh010",
        f"{S1}/sh010 is 1 s shorter at its start",
        f"A fade into {S1}/sh020",
        "Distant waves starts at 0:01, not at 0:02",
        "Distant waves gets quieter under the words",
    ]
    offer = state(client, hand)
    assert (offer["state"], offer["current"], offer["to_make"]) == ("open", True, 0)
    seen = {"revision": offer["at"]["revision"]}
    used = post(client, hand, made, **seen)["proposal"]
    assert used["state"] == "in_film" and used["at"]["revision"] != offer["revision"]
    text = file_of(hand).read_text()
    assert "\n".join(text.splitlines()[2:15]) == (
        "# the whole film, by hand\n"
        "cut:  # ten clips\n"
        "  # they talk\n"
        "  - { take: e01/s01/sh040/v1, audio: separate }\n"
        "  # the cold open\n"
        "  - { take: e01/s01/sh010/v1, in: 2s }   # slow\n"
        "  - { take: e01/s01/sh020/v2, transition: fade, grade: { warmth: 20 } }\n"
        "  - { take: e01/s01/sh050/v2, audio: separate }\n"
        "\n"
        "# what one hears\n"
        "audio:\n"
        "  - { take: e01/cue/waves/a1, start: 1s, volume: 0.5, duck_under_dialogue: true }  # low\n"
        "cues:"
    )
    assert post(client, hand, made)["proposal"]["state"] == "in_film"  # a second press
    assert file_of(hand).read_text() == text
    back = post(client, hand, made, undo=True, revision=used["at"]["revision"])["proposal"]
    assert back["state"] == "open" and everything(hand) == before
    assert post(client, hand, made, undo=True)["proposal"]["state"] == "open"
    assert everything(hand) == before
    assert post(client, hand, made)["proposal"]["state"] == "in_film"  # and use it again
    assert file_of(hand).read_text() == text


def test_a_film_in_one_line_keeps_the_words_around_it(
    client: TestClient,  # noqa: F811
    propose: Ask,
    hand: str,
) -> None:
    """``cut: [...]`` is written again with a clip on each line. The words above the next list stay."""
    file = file_of(hand)
    text = file.read_text()
    rows = ", ".join(f"{{ take: {take} }}" for take in takes(hand))
    rest = text[text.index("\n# what one hears") :]
    file.write_text(f"{text[: text.index('cut:')]}cut: [{rows}]\n{rest}")
    before = everything(hand)
    made = propose(hand, clips=ALL[1:5])
    assert post(client, hand, made)["proposal"]["state"] == "in_film"
    assert len(takes(hand)) == 4 and file.read_text().endswith(rest)
    post(client, hand, made, undo=True)
    assert everything(hand) == before


def test_undo_takes_a_first_sound_list_out_again(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    before = file_of(film).read_bytes()
    made = propose(film, clips=ALL[:-1], audio=[PIANO])
    assert post(client, film, made, max_total=0)["proposal"]["state"] == "in_film"
    assert post(client, film, made, undo=True)["proposal"]["state"] == "open"
    text = file_of(film).read_text()
    assert text.startswith(before.decode()) and "audio:\n" not in text
    assert "cues:" in text[len(before) :]  # the sound is made: it stays in the show, for nothing


def test_both_presses_refuse_when_the_film_changed(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    made = propose(film, clips=ALL[1:])
    seen = state(client, film)["at"]["revision"]
    set_clip(load(film), "e01", 4, out=1.5)
    assert state(client, film)["state"] == "stale"
    now = file_of(film).read_bytes()
    for more in ({}, {"revision": seen}, {"undo": True}):
        code, why = post(client, film, made, **more)
        assert code == 409 and "The film changed since then" in why
    ask_preview = {"path": film, "thread": made["thread"], "message": made["id"]}
    assert client.get("/olf/film", params=ask_preview).status_code == 409
    assert file_of(film).read_bytes() == now
    set_clip(load(film), "e01", 4, out=None)  # as it was: the card is good again
    assert state(client, film)["state"] == "open"
    code, why = post(client, film, made, revision="0" * 12)
    assert code == 409 and "changed after you opened it" in why
    assert post(client, film, made)["proposal"]["state"] == "in_film"
    set_clip(load(film), "e01", 0, transition="fade", out=2)
    code, why = post(client, film, made, undo=True)
    assert code == 409 and "Undo cannot bring the old one back" in why


def test_a_sound_counts_as_a_change_of_the_film(
    client: TestClient,  # noqa: F811
    propose: Ask,
    hand: str,
) -> None:
    propose(hand, clips=ALL[1:5])
    text = file_of(hand).read_text()
    file_of(hand).write_text(text.replace("volume: 0.5", "volume: 0.7"))
    assert state(client, hand)["state"] == "stale"


def test_two_people_who_press_at_once(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    """Two cards of two threads: one film is saved, and the other person hears why not."""
    cards = [propose(film, clips=ALL[1:]), propose(film, clips=ALL[:-1])]
    seen = state(client, film)["at"]["revision"]
    answers: list[Any] = [None, None]

    def press(n: int) -> None:
        answers[n] = post(client, film, cards[n], revision=seen)

    threads = [threading.Thread(target=press, args=(n,)) for n in (0, 1)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    good = [n for n, answer in enumerate(answers) if isinstance(answer, dict)]
    assert len(good) == 1, answers
    assert answers[1 - good[0]][0] == 409
    assert len(takes(film)) == 9
    assert takes(film)[0] == (f"{S1}/sh020/v2" if good == [0] else f"{S1}/sh010/v1")


def test_a_newer_proposal_takes_the_place_of_the_older_one(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    old = propose(film, clips=ALL[1:])
    new = propose(film, clips=ALL[:-1], thread=old["thread"])
    assert [state(client, film, n)["current"] for n in (0, 1)] == [False, True]
    assert "A newer change of the film" in post(client, film, old)[1]
    assert post(client, film, new)["proposal"]["state"] == "in_film"


def test_a_clip_that_plays_twice(
    client: TestClient,  # noqa: F811
    ask: Ask,
    propose: Ask,
    film: str,
) -> None:
    made = propose(film, clips=[*ALL, {"clip": 0, "out": 2}])
    post(client, film, made)
    assert takes(film)[0] == takes(film)[10] == f"{S1}/sh010/v1"
    seen = ask(film, clips=[*ALL, {"clip": 10, "out": 3}])
    assert seen["changes"] == [f"{S1}/sh010 is 1 s longer"] and seen["length"] == 48.0
    assert ask(film, clips=ALL)["changes"] == [f"{S1}/sh010 plays one time less"]


def test_another_take_of_a_shot_keeps_its_color(ask: Ask, propose: Ask, hand: str) -> None:
    still = f"{S1}/sh020/kf4"
    clips = [{"clip": 0}, {"take": still}, *ALL[2:5]]
    offer = propose(hand, clips=clips)["proposal"]
    assert offer["cut"][1] == {"take": still, "grade": {"warmth": 20}}
    assert offer["changes"][0]["text"] == f"{S1}/sh020 plays its take kf4, not v2"


def test_a_shorter_film_says_which_sound_is_under_another_picture(ask: Ask, hand: str) -> None:
    text = file_of(hand).read_text().replace("start: 2.0s", "start: 9s")
    file_of(hand).write_text(text)
    (said,) = ask(hand, clips=ALL[1:5])["notes"]
    assert said.startswith("Distant waves still starts at 0:09") and "give audio too" in said
    assert ask(hand, clips=ALL[1:5], audio=[{"sound": 0, "start": 4}])["notes"] == []
    (said,) = ask(hand, clips=ALL[3:5])["problems"]
    assert "'Distant waves' starts at 0:09, after the end of the film (0:04)" in said


def test_a_trim_that_cuts_words_says_so(ask: Ask, film: str) -> None:
    from vinci_olf.cut import dialogue_take

    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg reads the sound")
    voice = dialogue_take(load(film), f"{S1}/sh040")
    assert voice
    target = Path(film) / voice["file"]
    target.parent.mkdir(parents=True, exist_ok=True)
    tone = ["-f", "lavfi", "-i", "sine=duration=1.4", "-f", "wav", str(target)]
    subprocess.run(["ffmpeg", "-v", "error", "-y", *tone], check=True)
    seen = ask(film)["clips"][3]["says"]
    assert (seen[0]["words"], seen[0]["to"]) == ("You brought the oil.", 1.4)
    (said,) = ask(film, clips=one(3, out=1))["notes"]
    assert "ends before its voice: 'You brought the oil.' lasts until 1.4 s" in said
    assert ask(film, clips=one(3, out=1.5))["notes"] == []


def test_the_preview_is_the_film_that_an_export_gives(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    made = propose(film, clips=one(4, out=1.5), audio=[PIANO | {"start": 30}])
    before = everything(film)
    ask_it = {"path": film, "thread": made["thread"], "message": made["id"]}
    seen = client.get("/olf/film", params=ask_it).json()
    assert everything(film) == before
    assert (seen["duration"], seen["marks"], seen["from"]) == (44.5, [16.5, 30], 15.5)
    (piano,) = [row for row in seen["sounds"] if row["kind"] == "music"]
    assert (piano["words"], piano["from"], piano["to"]) == ("slow piano", 30, 42)
    assert (seen["audio"][0]["missing"], seen["audio"][0]["label"]) == (True, "slow piano")
    assert "You brought the oil." in [words for _, _, words in seen["captions"]]
    post(client, film, made, max_total=0)
    real = cut_view(load(film), "e01")
    for key in ("clips", "duration"):
        assert json.loads(json.dumps(real[key])) == seen[key]


def costs(monkeypatch: pytest.MonkeyPatch, price: float, unpriced: tuple[str, ...] = ()) -> None:
    """Each new sound costs ``price`` from now on. The fake provider makes it for nothing."""
    real = getattr(olf_film.run_one, "real", olf_film.run_one)

    def run(*args: Any, **more: Any) -> Any:
        if more.get("dry_run"):
            return real(*args, **more) | {"total": price, "unpriced": list(unpriced)}
        return real(*args, **more)

    run.real = real  # type: ignore[attr-defined]
    monkeypatch.setattr(olf_film, "run_one", run)


def runs(client: TestClient) -> int:  # noqa: F811
    return len(client.app.state.engine.store.list_runs())  # type: ignore[attr-defined]


def test_new_music_has_a_price_and_is_paid_once(
    client: TestClient,  # noqa: F811
    ask: Ask,
    propose: Ask,
    film: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    costs(monkeypatch, 0.12)
    tried = ask(film, audio=[PIANO])
    assert tried["changes"] == ["Slow piano from 0:21, quieter under the words"]
    assert tried["price"]["total"] == 0.12
    made = propose(
        film, audio=[PIANO, PIANO | {"kind": "sfx", "description": "A gull", "start": 2}]
    )
    before, count = everything(film), runs(client)
    dry = post(client, film, made, dry_run=True)
    assert dry["total"] == 0.24 and [row["sound"] for row in dry["sounds"]] == [0, 1]
    assert dry["proposal"]["to_make"] == 2
    for more, why in (({}, "send max_total"), ({"max_total": 0.2}, "the price changed")):
        assert why in post(client, film, made, **more)[1]
    costs(monkeypatch, 0, ("mock:music:v1",))
    assert "no flat price" in post(client, film, made, max_total=1)[1]
    costs(monkeypatch, 0.12)
    assert everything(film) == before and runs(client) == count
    assert state(client, film)["state"] == "open"  # a refused price leaves the card as it was

    answers: list[Any] = []

    def press() -> None:
        answers.append(post(client, film, made, max_total=0.24))

    threads = [threading.Thread(target=press) for _ in range(3)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert {a["proposal"]["state"] for a in answers} <= {"in_film", "rendering"}
    assert runs(client) == count + 2  # one for each sound
    offer = state(client, film)
    assert (offer["state"], offer["to_make"]) == ("in_film", 0)
    assert load(film).docs["e01"].data["audio"] == [
        {
            "take": "e01/cue/slow-piano/a1",
            "start": "21s",
            "volume": 0.6,
            "duck_under_dialogue": True,
        },
        {"take": "e01/cue/a-gull/a1", "start": "2s", "volume": 1, "duck_under_dialogue": False},
    ]
    post(client, film, made, undo=True)
    again = post(client, film, made, dry_run=True)
    assert (again["total"], again["sounds"]) == (0, [])  # it is made: nobody pays again
    assert [row["label"] for row in ask(film)["more_sounds"]] == ["A gull", "slow piano"]
    assert post(client, film, made)["proposal"]["state"] == "in_film"
    assert runs(client) == count + 2


def test_a_sound_that_fails_keeps_the_card(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from vinci_provider_sdk.mock import MockProvider

    made = propose(film, clips=ALL[1:], audio=[PIANO])
    before = everything(film)
    real = MockProvider.submit

    def down(*args: Any, **more: Any) -> Any:
        raise RuntimeError("the music model is down")

    monkeypatch.setattr(MockProvider, "submit", down)
    offer = post(client, film, made, max_total=0)["proposal"]
    assert offer["state"] == "failed" and "the music model is down" in offer["why"]
    assert everything(film) == before
    monkeypatch.setattr(MockProvider, "submit", real)
    assert post(client, film, made, max_total=0)["proposal"]["state"] == "in_film"
    assert takes(film)[0] == f"{S1}/sh020/v2"


def test_a_second_press_during_the_render_only_says_so(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The sound is asked for once, and the show gets it once."""
    made = propose(film, audio=[PIANO])
    real, asked = olf_film.run_one, []
    began, go = threading.Event(), threading.Event()

    def slow(*args: Any, **more: Any) -> Any:
        if not more.get("dry_run"):
            asked.append(args[0])
            began.set()
            assert go.wait(10)
        return real(*args, **more)

    monkeypatch.setattr(olf_film, "run_one", slow)
    first = threading.Thread(target=post, args=(client, film, made), kwargs={"max_total": 0})
    first.start()
    assert began.wait(10)
    again = post(client, film, made, max_total=0)
    go.set()
    first.join()
    assert again["proposal"]["state"] == "rendering" and asked == ["music"]
    assert state(client, film)["state"] == "in_film"
    assert [key for key in load(film).docs if "/cue/" in key] == ["e01/cue/slow-piano/a1"]


@pytest.mark.parametrize("verdict", ["rejected", "draft"])
def test_a_take_that_is_not_approved_any_more_stays_out(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
    monkeypatch: pytest.MonkeyPatch,
    verdict: str,
) -> None:
    """Bug fixed before release (first occurrence, found in a review): it went into the film."""
    still = f"{S1}/sh020/kf4"
    made = propose(film, clips=[ALL[0], {"take": still}, *ALL[2:]], audio=[PIANO])
    set_take(load(film), still, status=verdict)
    before, count = everything(film), runs(client)
    for more in ({"dry_run": True}, {"max_total": 0}):
        code, why = post(client, film, made, **more)
        assert code == 409 and why.startswith(f"{still} is not an approved take now")
    assert everything(film) == before and runs(client) == count  # and nothing is paid
    # It says no while the sound is made.
    set_take(load(film), still, status="approved")
    real = olf_film.record_cue

    def slow(*args: Any, **more: Any) -> Any:
        set_take(load(film), still, status=verdict)
        return real(*args, **more)

    monkeypatch.setattr(olf_film, "record_cue", slow)
    code, why = post(client, film, made, max_total=0)
    assert code == 409 and "The new sound is made and stays in the show" in why
    assert still not in takes(film)
    set_take(load(film), still, status="approved")
    assert post(client, film, made)["proposal"]["state"] == "in_film" and takes(film)[1] == still
    # Undo gives the film from before, also when the person says no to the new take.
    set_take(load(film), still, status=verdict)
    assert post(client, film, made, undo=True)["proposal"]["state"] == "open"
    assert still not in takes(film) and post(client, film, made)[0] == 409


def test_a_film_that_changes_during_the_render_stays(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = propose(film, audio=[PIANO])
    real = olf_film.record_cue

    def slow(*args: Any, **more: Any) -> Any:
        set_clip(load(film), "e01", 0, out=2)
        return real(*args, **more)

    monkeypatch.setattr(olf_film, "record_cue", slow)
    code, why = post(client, film, made, max_total=0)
    assert code == 409 and "The new sound is made and stays in the show" in why
    data = load(film).docs["e01"].data
    assert data["cut"][0]["out"] == "2s" and "audio" not in data
    take = load(film).docs["e01/cue/slow-piano/a1"].data
    assert own_fields(take) == {"proposal": made["id"], "sound": 0}


def test_an_older_app_shows_the_thread_without_the_card(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    """Versions 0.5.1 and 0.5.2 skip a thread whose ``proposal`` they do not know, so the file has a
    film in ``offer``. ``OLF_OLD_ENGINE`` names the packages folder of such a version, to ask it."""
    made = propose(film, clips=ALL[1:])
    file = Path(film) / "threads" / f"{made['thread']}.yaml"
    row = read(file)["messages"][1]
    assert "proposal" not in row and row["offer"]["kind"] == "film"
    if old := os.environ.get("OLF_OLD_ENGINE"):
        code = (
            "import sys; sys.path.insert(0, sys.argv[1]); from vinci_olf import threads; "
            "assert sys.argv[1] in threads.__file__; rows = threads.threads(sys.argv[2]); "
            "print(len(rows), [m['text'] for m in rows[0]['messages']])"
        )
        asked = [sys.executable, "-c", code, old, film]
        said = subprocess.run(asked, capture_output=True, text=True, check=True).stdout
        assert said.strip() == "1 ['Change it', 'Like this.']"
    good = file.read_text()
    for text, new in (("e01/s01/sh020/v2", "../../x"), ("episode: e01", "episode: ../e01")):
        assert text in good
        file.write_text(good.replace(text, new))
        assert listed(client, film) == [], new


def test_a_damaged_card_writes_nothing(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    """A thread file can come from somebody else: Undo puts back only the film that it names."""
    made = propose(film, clips=ALL[1:])
    post(client, film, made)
    file = Path(film) / "threads" / f"{made['thread']}.yaml"
    file.write_text(file.read_text().replace("sh030/v2 }", "sh030/v1 }"))
    now = file_of(film).read_bytes()
    code, why = post(client, film, made, undo=True)
    assert code == 400 and "nothing was saved" in why and file_of(film).read_bytes() == now


def test_the_thread_agent_proposes_a_film(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
) -> None:
    http, root, home = show
    shot = "e02/s03/sh014"
    set_cut(load(root), "e02", [{"take": f"{shot}/kf1"}, {"take": f"{shot}/kf1", "out": 1}])
    asked = {"tool": "cut", "clips": [{"clip": 0}], "propose": True, "text": "Shorter."}
    thread = note("!" + json.dumps(asked))
    messages, turn = wait(show, thread)
    assert turn is None and [m["text"] for m in messages[1:]] == ["Shorter."]
    assert messages[1]["proposal"]["state"] == "open"
    (first,) = prompts(home, thread)["s1"]
    assert "use vinci.olf_cut" in first and "changes only when the director uses" in first
    body = {"path": root, "thread": thread, "message": messages[1]["id"]}
    assert http.post("/olf/film", json=body).json()["proposal"]["state"] == "in_film"
    (home / "agents/work/cursor_agent" / thread / "fake-sessions.json").unlink()
    note("Good", thread)
    wait(show, thread)
    (again,) = prompts(home, thread)["s1"]
    assert f'Proposed film for e02: ["{shot} plays one time less"], in_film' in again


def test_the_activity_panel_shows_a_film_that_waits(
    client: TestClient,  # noqa: F811
    propose: Ask,
    film: str,
) -> None:
    from vinci_olf.activity import proposal, summaries

    made = propose(film, clips=ALL[1:])
    done, _ = summaries([Path(film)])
    ((_, rows),) = done.items()
    row = rows[made["thread"]]
    assert row["shots"] == [] and proposal(film, row) == "waits"
    post(client, film, made)
    assert proposal(film, row) == ""


def test_the_line_editor_refuses_what_it_cannot_write(film: str) -> None:
    from vinci_olf.edit import set_lists

    before = file_of(film).read_bytes()
    with pytest.raises(OlfError, match="nothing was saved"):
        set_lists(load(film), "e01", {"cut": [{"take": "a: b }"}]}, lambda _: True)
    assert file_of(film).read_bytes() == before

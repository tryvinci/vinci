"""The next keyframe, video or voice of a shot that an agent proposes with no clip, and a new length
or new words for a shot in the film (vinci.olf_retake, vinci_olf.edit.keep): COREPRODUC-1012."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import vinci_olf.edit as olf_edit
import vinci_olf.render as olf_render
from fastapi.testclient import TestClient
from vinci_olf import activity, load, stale
from vinci_olf.cut import cut_view
from vinci_olf.edit import kept, set_select, set_take
from vinci_olf.project import read
from vinci_olf.sounds import sound_view
from vinci_provider_sdk.mock import MockProvider

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401
from test_olf_grade_proposal import cut, proposals
from test_olf_retake import confirm, files, film, runs  # noqa: F401
from test_olf_threads import SHOT, Call, call, client, director, listed, path  # noqa: F401

EMPTY = "e02/s03/sh015"  # a shot with no take
KF1, V1, V2, V3 = (f"{SHOT}/{name}" for name in ("kf1", "v1", "v2", "v3"))
WORDS = [{"speaker": "char/mira", "line": "Where is the other one?"}]
OLD = "You kept the key?"


@pytest.fixture
def ask(client: TestClient, call: Call, film: str) -> Callable[..., dict[str, Any]]:  # noqa: F811
    """The agent proposes in a new thread (or ``thread``): the tool's answer."""

    def run(**given: Any) -> dict[str, Any]:
        thread = given.pop("thread", "") or director(client, film, text="Go on")["thread"]
        return call("retake", propose=True, thread=thread, text="The next one.", **given)

    return run


def lines(path: str, index: int = 0) -> list[str]:  # noqa: F811
    """The subtitles of a clip of e02."""
    return [row["line"] for row in cut_view(load(path), "e02")["clips"][index]["dialogue"]]


def lengths(path: str) -> list[float]:  # noqa: F811
    return [clip["length"] for clip in cut_view(load(path), "e02")["clips"]]


def test_the_first_picture_as_the_shot_is_written(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    was, before = files(film), runs(client)
    seen = call("retake", shot=EMPTY, kind="keyframe")
    assert (seen["take"], seen["kind"], seen["starts_from"]) == (None, "keyframe", None)
    assert "clip" not in seen and "price" not in seen
    assert "framing" in seen["directions"] and "duration" not in seen["directions"]
    priced = call("retake", shot=EMPTY, kind="keyframe", changes={})
    assert [row["node"] for row in priced["price"]["plan"]] == ["keyframe"]
    made = ask(shot=EMPTY, kind="keyframe")
    stored = {"episode": "e02", "shot": EMPTY, "makes": "keyframe", "last": None, "kind": "take"}
    assert made["proposal"] == stored | {"changes": {}, "before": {}}
    assert files(film) == was and runs(client) == before
    (offer,) = proposals(client, film)
    assert (offer["state"], offer["current"], offer["at"]) == ("open", True, None)

    assert confirm(client, film, made, dry_run=True)["total"] == 0 and files(film) == was
    done = confirm(client, film, made, max_total=0)["proposal"]
    assert (done["state"], done["new_take"]) == ("ready", f"{EMPTY}/kf1")
    p = load(film)
    assert p.docs[f"{EMPTY}/kf1"].data["status"] == "draft" and "select" not in p.docs[EMPTY].data
    kept_files = {name: data for name, data in files(film).items() if name in was}
    changed = {name for name in was if kept_files[name] != was[name]}
    assert changed == {"assets/lock.yaml"}  # a take adds its file there; the shot stays
    again = confirm(client, film, made, max_total=0)["proposal"]
    assert again["state"] == "ready" and runs(client) == before + 1  # a second press starts none

    # The director decides about the take, and then nothing waits.
    (row,) = listed(client, film)
    data = {"proposals": [m for m in row["messages"] if "proposal" in m]}
    assert activity.proposal(film, data) == "waits"
    for status in ("approved", "rejected"):
        set_take(load(film), f"{EMPTY}/kf1", status=status)
        assert proposals(client, film)[0]["state"] == status
        assert activity.proposal(film, data) == ""
        assert confirm(client, film, made, max_total=0)["proposal"]["state"] == status
    assert runs(client) == before + 1


def test_a_shot_goes_from_no_picture_to_a_video_and_a_voice(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    first = ask(shot=EMPTY, kind="keyframe", changes={"framing": "wide"})
    assert first["proposal"]["before"] == {
        "framing": load(film).docs[EMPTY].data["camera"]["framing"]
    }
    thread = first["thread"]
    assert confirm(client, film, first, max_total=0)["proposal"]["state"] == "ready"
    assert load(film).docs[EMPTY].data["camera"]["framing"] == "wide"
    assert stale(load(film), f"{EMPTY}/kf1") is False
    # A video with no chosen picture draws one: the agent sees it before it proposes.
    seen = call("retake", shot=EMPTY, kind="video", changes={})
    assert seen["starts_from"] is None
    assert [row["node"] for row in seen["price"]["plan"]] == ["keyframe", "video"]
    set_take(load(film), f"{EMPTY}/kf1", status="approved")
    set_select(load(film), EMPTY, keyframe="kf1")
    video = ask(shot=EMPTY, kind="video", changes={"duration": 4}, thread=thread)
    assert (video["starts_from"], video["proposal"]["changes"]) == ("kf1", {"duration": "4s"})
    assert [m["current"] for m in proposals(client, film)] == [True, True]  # of two kinds
    done = confirm(client, film, video, max_total=0)["proposal"]
    p = load(film)
    assert done["new_take"] == f"{EMPTY}/v1" and p.docs[EMPTY].data["duration"] == "4s"
    assert p.docs[f"{EMPTY}/v1"].data["inputs"]["first_frame"] == f"{EMPTY}/kf1"
    # A voice: only the words can change, and a shot with none has nothing to speak.
    error = call("retake", shot=EMPTY, kind="voice", changes={})["error"]
    assert "has no dialogue to speak" in error
    voice = ask(shot=EMPTY, kind="voice", changes={"dialogue": WORDS}, thread=thread)
    assert set(voice["directions"]) == {"dialogue"} and voice["new_keyframe"] is False
    done = confirm(client, film, voice, max_total=0)["proposal"]
    p = load(film)
    assert done["new_take"] == f"{EMPTY}/a1" and p.docs[EMPTY].data["dialogue"] == WORDS
    assert stale(p, f"{EMPTY}/a1") is False


def test_a_take_or_a_change_of_the_director_makes_it_stale(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    made = ask(shot=EMPTY, kind="keyframe")
    before = runs(client)
    body = {"path": film, "shot": EMPTY, "kind": "keyframe"}
    assert client.post("/olf/render", json=body).status_code == 200
    assert proposals(client, film)[0]["state"] == "stale"
    status, why = confirm(client, film, made, max_total=0)
    assert status == 409 and "The takes or the directions" in why["detail"]
    assert runs(client) == before + 1
    # The next one follows that draft. A shot that is deleted has nothing to render.
    new = ask(shot=EMPTY, kind="keyframe", thread=made["thread"])
    assert new["take"] == new["proposal"]["last"] == f"{EMPTY}/kf1"
    assert [(m["state"], m["current"]) for m in proposals(client, film)] == [
        ("stale", False),
        ("open", True),
    ]
    assert client.post("/olf/delete", json={"path": film, "target": EMPTY}).status_code == 200
    assert proposals(client, film)[1]["state"] == "stale"


def test_a_take_since_does_not_end_a_proposal_that_changes_the_shot(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    """An agent proposes a new look for Mira and, with it, other words for one shot. The new look
    draws the shot again, and the second proposal is as good as before (COREPRODUC-1042)."""
    body = {"path": film, "shot": EMPTY, "kind": "keyframe"}
    assert client.post("/olf/render", json=body).status_code == 200
    changes = {"description": "Fox ears, a grey raincoat."}
    look = call(
        "recast",
        entry="char/mira",
        changes=changes,
        propose=True,
        thread=director(client, film, text="A raincoat, and rain")["thread"],
        text="First the coat.",
    )
    rain = {"description": "Rain runs down the glass."}
    shot = ask(shot=EMPTY, kind="keyframe", changes=rain, thread=look["thread"])
    assert shot["proposal"]["last"] == f"{EMPTY}/kf1"

    ours = {"path": film, "thread": look["thread"], "message": look["id"]}
    plan = client.post("/olf/recast", json=ours | {"dry_run": True}).json()
    paid = {"shots": [EMPTY], "attempt": plan["attempt"], "max_total": plan["total"]}
    done = client.post("/olf/recast", json=ours | paid).json()["proposal"]
    assert [row["new_take"] for row in done["renders"]] == [f"{EMPTY}/kf2"]

    assert proposals(client, film)[-1]["state"] == "open"
    assert confirm(client, film, shot, dry_run=True)["stale"] == [f"{EMPTY}/kf2"]
    made = confirm(client, film, shot, max_total=0)["proposal"]
    p = load(film)
    assert (made["state"], made["new_take"]) == ("ready", f"{EMPTY}/kf3")
    assert p.docs[EMPTY].data["description"] == rain["description"]
    assert p.docs["char/mira"].data["description"] == changes["description"]
    assert stale(p, f"{EMPTY}/kf3") is False


def test_a_failed_render_of_a_first_take_leaves_the_show_as_it_was(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, was = ask(shot=EMPTY, kind="keyframe", changes={"framing": "wide"}), files(film)
    status, why = confirm(client, film, made)
    assert status == 400 and "send max_total" in why["detail"] and files(film) == was

    def broken(*_: Any, **__: Any) -> Any:
        raise RuntimeError("the provider is down")

    real = MockProvider.submit
    monkeypatch.setattr(MockProvider, "submit", broken)
    failed = confirm(client, film, made, max_total=0)["proposal"]
    assert failed["state"] == "failed" and failed["why"] and files(film) == was
    monkeypatch.setattr(MockProvider, "submit", real)
    done = confirm(client, film, made, max_total=0)["proposal"]
    assert (done["state"], done["new_take"]) == ("ready", f"{EMPTY}/kf1")


def test_the_model_of_the_last_take_of_that_kind_makes_the_next_one(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked, real = [], olf_render.plan_render

    def plan(*args: Any, **kwargs: Any) -> Any:
        asked.append((kwargs["kind"], kwargs["model"]))
        return real(*args, **kwargs)

    monkeypatch.setattr(olf_render, "plan_render", plan)
    for shot, kind, model in (
        (EMPTY, "keyframe", None),
        (SHOT, "keyframe", "mock:png:v1"),
        (SHOT, "video", "mock:mp4:v1"),
    ):
        made = ask(shot=shot, kind=kind)
        confirm(client, film, made, dry_run=True)
        assert asked[-1] == (kind, model)
        confirm(client, film, made, dry_run=True, model="mock:png:v1")
        assert asked[-1 if kind == "keyframe" else -2] == (kind, "mock:png:v1")


def test_a_character_with_no_voice(
    call: Call,  # noqa: F811
    film: str,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def plan(*_: Any, **__: Any) -> Any:
        raise olf_render.OlfError(why)

    why = "char/mira has no ElevenLabs voice: pick one on its bible page"
    monkeypatch.setattr(olf_render, "plan_render", plan)
    assert call("retake", shot=SHOT, kind="voice", changes={})["error"] == why


@pytest.mark.parametrize("length", ["6s", "2s"])
def test_another_length_changes_the_film_only_with_the_new_take(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
    length: str,
) -> None:
    """Two plays of the take, one with its own trim, and a still: nothing moves until **Use in
    film**, which needs no trim, and its undo gives the same file."""
    episode = cut(film, {"take": V2}, {"take": V2, "in": 0.5, "out": 1.5}, {"take": KF1})
    was, revision = lengths(film), cut_view(load(film), "e02")["revision"]
    assert was == [pytest.approx(4, abs=0.1), 1, 4]
    made = ask(take=V2, episode="e02", clip=0, changes={"duration": length})
    assert made["proposal"]["before"] == {"duration": "4s"}
    done = confirm(client, film, made, max_total=0)["proposal"]
    p = load(film)
    assert done["state"] == "ready" and p.docs[SHOT].data["duration"] == length
    assert kept(p, V2) == kept(p, KF1) == {"duration": "4s"} and kept(p, V3) == {}
    assert lengths(film) == was and cut_view(p, "e02")["revision"] == revision
    assert (
        stale(p, V2) is True and stale(p, V3) is False and p.docs[V2].data["status"] == "approved"
    )

    text = episode.read_bytes()

    def use(take: str) -> Any:
        at = {"path": film, "episode": "e02", "clip": 0, "fields": {"take": take}}
        return client.patch("/olf/cut", json=at)

    assert use(V3).status_code == 200
    assert lengths(film) == [pytest.approx(float(length[:-1]), abs=0.1), 1, 4]
    assert proposals(client, film)[0]["state"] == "in_film"
    assert use(V2).status_code == 200 and episode.read_bytes() == text and lengths(film) == was
    # The next change: each take keeps the length that it had first.
    assert use(V3).status_code == 200
    both = {"duration": "3s", "dialogue": WORDS}
    more = ask(take=V3, changes=both, thread=made["thread"])
    assert confirm(client, film, more, max_total=0)["proposal"]["state"] == "ready"
    p = load(film)
    assert (kept(p, V2)["duration"], kept(p, V3)["duration"]) == ("4s", length)
    assert kept(p, V2)["dialogue"] == kept(p, V3)["dialogue"]
    assert lines(film) == [OLD]


def test_new_words_change_the_subtitles_only_with_the_new_take(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    body = {"path": film, "shot": SHOT, "kind": "audio"}
    assert client.post("/olf/render", json=body).json()["takes"] == [f"{SHOT}/a1"]
    set_take(load(film), f"{SHOT}/a1", status="approved")
    set_select(load(film), SHOT, audio="a1")
    cut(film, {"take": V2, "audio": "separate"}, {"take": V2})
    assert lines(film) == lines(film, 1) == [OLD]
    made = ask(shot=SHOT, kind="voice", changes={"dialogue": WORDS})
    new = confirm(client, film, made, max_total=0)["proposal"]["new_take"]
    assert new == f"{SHOT}/a2" and load(film).docs[SHOT].data["dialogue"] == WORDS
    assert lines(film) == lines(film, 1) == [OLD]  # the clip still plays a1
    heard = sound_view(load(film), episode="e02")["sounds"]
    assert {row["words"] for row in heard if row["kind"] in ("voice", "missing")} == {OLD}
    out = client.post("/olf/export", json={"path": film, "episode": "e02"}).json()
    (srt,) = [name for name in out["files"] if name.endswith(".srt")]
    assert (Path(film) / srt).read_text().count(OLD) == 2
    # The approved voice is the one of the film: its clip has its words, the other clip its own.
    set_take(load(film), new, status="approved")
    set_select(load(film), SHOT, audio="a2")
    assert lines(film) == [WORDS[0]["line"]] and lines(film, 1) == [OLD]


def test_a_new_voice_leaves_the_video_as_it_is(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    """COREPRODUC-1052: a video that starts from a picture gets only whose mouth moves."""

    def voice(*said: dict[str, str]) -> list[str]:
        """The director confirms new lines: the takes that the price step calls stale."""
        made = ask(shot=SHOT, kind="voice", changes={"dialogue": list(said)})
        told: list[str] = confirm(client, film, made, dry_run=True)["stale"]
        fresh = {take for take in (V1, V2) if stale(load(film), take) is False}
        assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"
        now = {take for take in (V1, V2) if stale(load(film), take) is False}
        assert fresh - now == {take for take in told if "/v" in take}  # what it said is true
        return told

    mira = {"speaker": "char/mira"}
    made_with = load(film).docs[V2].data["inputs_hash"]
    whisper = mira | {"line": OLD, "delivery": "slow, close to a whisper"}
    old = Path(film) / "takes" / f"{V1}.yaml"  # v1 is of older directions: no voice renews it
    old.write_text(re.sub(r"(inputs_hash: sha256:)\w+", rf"\g<1>{'0' * 64}", old.read_text()))
    assert stale(load(film), V1) is True
    assert voice(whisper) == []
    p = load(film)
    assert p.docs[SHOT].data["dialogue"] == [whisper] and p.docs[V2].data["status"] == "approved"
    assert stale(p, V2) is False and p.docs[V2].data["kept_from"] == made_with
    assert stale(p, V1) is True and "kept_from" not in p.docs[V1].data
    # Other words: the first voice is old, and her mouth still moves for one short line.
    assert voice(WORDS[0]) == [f"{SHOT}/a1"]
    # A second line, and a line of somebody else: other mouths move, so this is another video.
    assert voice(WORDS[0], mira | {"line": "Here."}) == [V2, f"{SHOT}/a2"]
    # A new video with new words is a decision for that video: the old one is old then.
    made = ask(shot=SHOT, kind="video", changes={"dialogue": WORDS})
    confirm(client, film, made, max_total=0)
    made = ask(shot=SHOT, kind="video", changes={"dialogue": [whisper]})
    assert V3 in confirm(client, film, made, dry_run=True)["stale"]


def test_a_picture_that_goes_away_during_the_render_keeps_no_words_out(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The voice is paid, so its words are in the shot. Nobody can compare the video then."""
    place = Path(film) / "bible/locations/lighthouse/establishing.png"
    picture, real = place.read_bytes(), MockProvider.submit

    def meanwhile(self: Any, req: Any) -> Any:
        place.unlink(missing_ok=True)
        return real(self, req)

    made = ask(shot=SHOT, kind="voice", changes={"dialogue": WORDS})
    monkeypatch.setattr(MockProvider, "submit", meanwhile)
    assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"
    place.write_bytes(picture)
    p = load(film)
    assert p.docs[SHOT].data["dialogue"] == WORDS and stale(p, f"{SHOT}/a1") is False
    assert stale(p, V2) is True


def test_a_video_made_from_words_has_the_lines_in_its_prompt(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    file = Path(film) / "episodes/e02/scenes/s03.yaml"
    file.write_text(file.read_text().replace("first_frame: keyframe", "first_frame: null"))
    body = {"path": film, "shot": SHOT, "kind": "video"}
    (made,) = client.post("/olf/render", json=body).json()["takes"]
    assert OLD in load(film).docs[made].data["provenance"]["prompt"]
    voice = ask(shot=SHOT, kind="voice", changes={"dialogue": WORDS})
    assert confirm(client, film, voice, dry_run=True)["stale"] == [made]
    confirm(client, film, voice, max_total=0)
    assert stale(load(film), made) is True


def test_a_video_says_the_words_that_it_was_made_for(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    """With no voice take, the sounds show the lines that are still missing."""

    def missing(take: str) -> list[str]:
        rows = sound_view(load(film), take=take)["sounds"]
        return [row["words"] for row in rows if row["kind"] == "missing"]

    cut(film, {"take": V2})
    made = ask(take=V2, changes={"dialogue": WORDS})
    assert made["proposal"]["before"]["dialogue"][0]["line"] == OLD
    assert confirm(client, film, made, max_total=0)["proposal"]["new_take"] == V3
    assert lines(film) == missing(V2) == [OLD] and missing(V3) == [WORDS[0]["line"]]
    cite = {"take": V2, "time": 0, "sound": {"kind": "missing", "line": 1}}
    said = director(client, film, parts=[{"cite": 1}], cites=[cite])["message"]
    assert said["cites"][0]["sound"]["words"] == OLD


def test_a_stop_between_the_two_writes_changes_no_clip(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cut(film, {"take": V2})
    set_take(load(film), V2, notes='A "note": keep it')
    made, was = ask(take=V2, changes={"duration": "6s"}), lengths(film)
    real = olf_edit._save

    def stop(path: Path, *args: Any) -> None:  # noqa: F811
        if "scenes" in path.parts or path.stem == "s03":
            raise OSError("the disk is full")
        real(path, *args)

    monkeypatch.setattr("vinci_olf.retake._save", stop)
    assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"
    assert load(film).docs[SHOT].data["duration"] == "4s" and lengths(film) == was
    monkeypatch.setattr("vinci_olf.retake._save", real)
    assert client.get("/olf/project", params={"path": film}).status_code == 200  # it records it
    p = load(film)
    assert proposals(client, film)[0]["state"] == "ready" and p.docs[SHOT].data["duration"] == "6s"
    assert lengths(film) == was and p.docs[V2].data["notes"] == 'A "note": keep it'
    assert kept(p, V3) == {}  # a second record knows its own take


@pytest.mark.parametrize(
    "broken",
    [
        {"x-vinci": {"dialogue": 5, "duration": "soon", "run": "r1"}},
        {"x-vinci": {"dialogue": ["a line"], "duration": [4], "run": "r1"}},
        {"x-vinci": "a note"},
        {"x-vinci": [1]},
    ],
)
def test_a_take_file_that_a_person_broke(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
    broken: dict[str, Any],
) -> None:
    """The cut and its sounds still open, and a new length does not change the film."""
    cut(film, {"take": V2})
    file, was = Path(film) / "takes" / f"{V2}.yaml", lengths(film)
    text = re.sub(r"(?m)^extensions:.*\n(?: .*\n)*", "", file.read_text())
    file.write_text(f"{text}extensions: {json.dumps(broken)}\n")
    assert kept(load(film), V2) == {} and lengths(film) == was and lines(film) == [OLD]
    at = {"path": film, "episode": "e02"}
    for route in ("/olf/cut", "/olf/sounds"):
        assert client.get(route, params=at).status_code == 200
    made = ask(take=V2, changes={"duration": "6s", "dialogue": WORDS})
    assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"
    p = load(film)
    assert p.docs[SHOT].data["duration"] == "6s" and kept(p, V2)["duration"] == "4s"
    assert lengths(film) == was and lines(film) == [OLD]
    run = broken["x-vinci"].get("run") if isinstance(broken["x-vinci"], dict) else None
    assert p.docs[V2].data["extensions"]["x-vinci"].get("run") == run  # the rest stays


def test_an_older_app_still_shows_the_thread(
    client: TestClient,  # noqa: F811
    film: str,  # noqa: F811
    ask: Callable[..., dict[str, Any]],
) -> None:
    """Version 0.5.1 hides a thread whose ``proposal`` it does not know: so the file has these in
    another field, that it does not read."""
    thread = director(client, film, text="Longer, and draw the next one")["thread"]
    ask(thread=thread, take=V2, changes={"duration": "6s"})
    ask(thread=thread, shot=EMPTY, kind="keyframe")
    ask(thread=thread, take=V2, changes={"move": "pan"})
    file = Path(film) / "threads" / f"{thread}.yaml"
    rows = read(file)["messages"][1:]
    assert ["proposal" in row for row in rows] == [False, False, True]
    assert [row["offer"].get("shot") for row in rows[:2]] == [None, EMPTY]
    assert [row.get("state") for row in proposals(client, film)] == ["open"] * 3
    client.patch("/olf/threads", json={"path": film, "thread": thread, "settled": True})
    assert read(file)["messages"][1:] == rows  # another write keeps them there
    good = file.read_text()
    for old, new in (("makes: keyframe", "makes: other"), (f"shot: {EMPTY}", "shot: ../../x")):
        assert old in good, old
        file.write_text(good.replace(old, new, 1))
        assert listed(client, film) == [], new


def test_an_agent_proposes_the_first_picture_by_itself(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
) -> None:
    http, root, home = show
    asked = {"tool": "retake", "shot": EMPTY, "kind": "keyframe", "propose": True}
    words = "!" + json.dumps(asked | {"text": "Ready."})
    thread = note(words, shot=EMPTY)
    messages, turn = wait(show, thread)
    assert turn is None and [m["text"] for m in messages[1:]] == ["Ready."]
    offer = messages[1]["proposal"]
    assert (offer["shot"], offer["makes"]) == (EMPTY, "keyframe")
    (first,) = prompts(home, thread)["s1"]
    assert "For its first picture, use vinci.olf_make with this shot." in first
    # It costs nothing here, so it started by itself (COREPRODUC-1069).
    for _ in range(200):
        if wait(show, thread)[0][1]["proposal"]["state"] == "ready":
            break
        time.sleep(0.05)
    (home / "agents/work/cursor_agent" / thread / "fake-sessions.json").unlink()
    note("Good", thread)
    wait(show, thread)
    (again,) = prompts(home, thread)["s1"]
    assert f"Proposed take for {EMPTY} (a new keyframe): {{}}, ready, new take {EMPTY}/kf1" in again

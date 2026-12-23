"""A color grade that an agent tries and proposes in a review thread (vinci.olf_grade,
vinci_olf.proposal): COREPRODUC-906."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from vinci_olf import load
from vinci_olf.cut import cut_view
from vinci_olf.edit import set_cut
from vinci_olf.grade import matrix

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401
from test_olf_threads import SHOT, Call, call, client, director, listed, path  # noqa: F401

V1, KF1 = f"{SHOT}/v1", f"{SHOT}/kf1"
WARM = {"warmth": 40, "brightness": 10}


def cut(path: str, *rows: dict[str, Any]) -> Path:  # noqa: F811
    """Write the cut of e02: the episode's file."""
    p = load(path)
    set_cut(p, "e02", list(rows))
    return p.docs["e02"].path


def proposals(client: TestClient, path: str) -> list[dict[str, Any]]:  # noqa: F811
    """The proposals of the one thread as the Studio reads them."""
    (row,) = listed(client, path)
    return [m["proposal"] for m in row["messages"] if "proposal" in m]


def test_look_shows_the_grade_and_writes_nothing(call: Call, path: str) -> None:  # noqa: F811
    episode = cut(path, {"take": KF1}, {"take": V1, "in": 0.5, "grade": {"warmth": 5}})
    before = {f: f.read_bytes() for f in Path(path).rglob("*") if f.is_file()}
    plain = call("grade", take=V1, time=1, grade={})
    warm = call("grade", take=V1, time=1, grade=WARM)
    assert (warm["episode"], warm["clip"], warm["take"]) == ("e02", 1, V1)
    assert warm["now"] == {"warmth": 5} and warm["grade"] == WARM and plain["grade"] is None
    middle = (plain["picture"].width // 2, plain["picture"].height // 2)
    rgb = plain["picture"].getpixel(middle)
    rows = matrix(WARM) or []
    want = [
        min(max(sum(m * v for m, v in zip(rows[i : i + 4], (*rgb, 255), strict=True)), 0), 255)
        for i in (0, 4, 8)
    ]
    # JPEG and rounding: at most 4 of 255.
    assert warm["picture"].getpixel(middle) == pytest.approx(want, abs=4)
    # Without grade: the clip as it is in the film, from its first frame.
    own = call("grade", episode="e02", clip=1)
    assert own["grade"] == own["now"] == {"warmth": 5} and own["time"] == pytest.approx(
        0.5, abs=0.05
    )
    assert call("grade", take=KF1, grade=WARM)["kind"] == "keyframe"
    assert before == {f: f.read_bytes() for f in Path(path).rglob("*") if f.is_file()}
    assert episode in before


def test_propose_then_accept_and_undo(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    """The state comes from the cut, and ``at`` is all that ``PATCH /olf/cut`` needs."""
    episode = cut(path, {"take": KF1}, {"take": V1})
    thread = director(client, path, text="Warmer")["thread"]
    was = episode.read_bytes()
    say = {"thread": thread, "propose": True, "agent": "Claude"}
    made = call("grade", take=V1, time=1, grade=WARM, text="A warmer lamp.", **say)
    assert "picture" in made and made["thread"] == thread
    assert episode.read_bytes() == was  # the agent changes no cut
    (row,) = listed(client, path)
    message = row["messages"][1]
    assert message["id"] == made["id"] and message["text"] == "A warmer lamp."
    assert message["by"] == {"role": "agent", "name": "Claude"} and row["waiting"] is False
    revision = cut_view(load(path), "e02")["revision"]
    output = load(path).docs[V1].data["output"]
    clip = {"index": 1, "take": V1, "output": output, "nth": 1, "of": 1, "in": 0.0, "out": 0.0}
    stored = {"episode": "e02", "clip": clip, "revision": revision, "grade": WARM, "before": None}
    assert made["proposal"] == stored
    at = {"clip": 1, "revision": revision}
    assert message["proposal"] == stored | {"state": "open", "current": True, "at": at}
    kept = (Path(path) / "threads" / f"{thread}.yaml").read_text()
    assert "proposal:" in kept and "state:" not in kept and "current:" not in kept

    def patch(grade: Any) -> None:
        now = proposals(client, path)[0]["at"]
        body = {"path": path, "episode": "e02", "fields": {"grade": grade}} | now
        assert client.patch("/olf/cut", json=body).status_code == 200

    patch(WARM)
    assert proposals(client, path)[0]["state"] == "in_film"
    assert "not the clip's own" in call("grade", take=V1, grade=WARM, text="Again", **say)["error"]
    patch(None)
    assert proposals(client, path)[0]["state"] == "open"
    patch({"warmth": 7})  # the director's own grade: this proposal was made for another look
    assert proposals(client, path)[0] == stored | {"state": "stale", "current": True, "at": None}

    # A newer one for the same clip is the current one; one for another clip changes nothing.
    call("grade", take=KF1, grade=WARM, text="The still too", **say)
    call("grade", take=V1, grade={}, text="Better with none", **say)
    first, still, newest = call("threads", thread=thread)["threads"][0]["messages"][1:]
    assert [m["proposal"]["current"] for m in (first, still, newest)] == [False, True, True]
    assert newest["proposal"]["grade"] is None and newest["proposal"]["before"] == {"warmth": 7}


def test_a_take_that_plays_twice(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    one, two = {"take": V1, "out": 1}, {"take": V1, "in": 2, "out": 3}
    cut(path, one, {"take": KF1}, two)
    refused = call("grade", take=V1, grade=WARM)["error"]
    assert "more than once" in refused and "clip 0 (0 to 1 s), clip 2 (2 to 3 s)" in refused
    assert call("grade", take=V1, time=2.5, grade=WARM)["clip"] == 2  # only that one shows it
    assert "plays e02" in call("grade", take=V1, episode="e02", clip=1)["error"]
    thread = director(client, path, text="Warmer")["thread"]
    say = {"thread": thread, "propose": True, "text": "Warmer", "grade": WARM}
    done = call("grade", episode="e02", clip=2, **say)["proposal"]["clip"]
    assert (done["index"], done["nth"], done["of"], done["in"]) == (2, 2, 2, 2.0)

    def state() -> tuple[str, int | None]:
        (row,) = proposals(client, path)
        return row["state"], (row["at"] or {}).get("clip")

    assert state() == ("open", 2)
    cut(path, one, two | {"grade": WARM})  # the clip moved up, and has the grade
    assert state() == ("in_film", 1)
    cut(path, one | {"grade": WARM}, two)  # the same grade on the other play is not this clip
    assert state() == ("open", 1)
    for rows in ([two, one], [two], [one, one, two], [one, two | {"in": 2.5}], []):
        cut(path, *rows)
        assert state() == ("stale", None), rows


def test_a_changed_or_removed_take_is_stale(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    cut(path, {"take": V1})
    thread = director(client, path, text="Warmer")["thread"]
    call("grade", take=V1, grade=WARM, propose=True, text="Warmer", thread=thread)
    cut(path, {"take": V1, "in": 1})  # one play: a new trim does not change which clip it is
    assert proposals(client, path)[0]["state"] == "open"
    take = Path(path) / "takes" / f"{V1}.yaml"
    was = take.read_text()
    output = load(path).docs[V1].data["output"]
    take.write_text(was.replace(output, "asset/" + "0" * 64))
    assert proposals(client, path)[0]["state"] == "stale"
    take.write_text(was)
    assert proposals(client, path)[0]["state"] == "open"
    take.unlink()
    assert proposals(client, path)[0]["state"] == "stale"
    take.write_text(was)
    cut(path, {"take": KF1})  # the shot plays another take now
    assert proposals(client, path)[0]["state"] == "stale"
    (Path(path) / "episodes/e02/episode.yaml").write_text("{")  # damaged: the list still opens
    assert proposals(client, path)[0]["state"] == "stale"


@pytest.mark.parametrize(
    ("arguments", "reason"),
    [
        ({"grade": {"warmth": 101}}, "whole number from -100 to 100"),
        ({"grade": {"warmth": 1.5}}, "whole number from -100 to 100"),
        ({"grade": {"hue": 5}}, "no field 'hue'"),
        ({"grade": "warm"}, "grade must hold"),
        ({"take": f"{SHOT}/v9"}, "not in the cut of e02"),
        ({"take": "", "episode": "e09"}, "give episode and clip"),
        ({"take": "", "episode": "../e02"}, "give episode and clip"),
        ({"take": "", "episode": "e02", "clip": 9}, "has 1 clips"),
        ({"take": "", "episode": "e02", "clip": True}, "has 1 clips"),
        ({"time": 99}, "after the end"),
        ({"grade": None}, "not the clip's own"),
        ({"grade": {"warmth": 0}}, "not the clip's own"),
        ({"text": " "}, "needs thread, and text"),
        ({"thread": ""}, "needs thread, and text"),
        ({"thread": "th-000000000000"}, "no thread"),
        ({"text": "x" * 4001}, "at most 4000"),
        ({"agent": "Director"}, "your own name"),
    ],
)
def test_a_wrong_call_says_why_and_writes_nothing(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    path: str,  # noqa: F811
    arguments: dict[str, Any],
    reason: str,
) -> None:
    cut(path, {"take": V1})
    thread = director(client, path, text="Warmer")["thread"]
    good = {"take": V1, "grade": WARM, "propose": True, "text": "Warmer", "thread": thread}
    assert reason in call("grade", **good | arguments)["error"]
    assert proposals(client, path) == []


def test_a_proposal_in_a_thread_file(client: TestClient, call: Call, path: str) -> None:  # noqa: F811
    """A file without the field still reads. A wrong value in one is refused, as for other fields."""
    cut(path, {"take": V1})
    thread = director(client, path, text="Warmer")["thread"]
    file = Path(path) / "threads" / f"{thread}.yaml"
    assert "proposal" not in file.read_text() and proposals(client, path) == []
    call("grade", take=V1, grade={"warmth": 40}, propose=True, text="Warmer", thread=thread)
    good = file.read_text()
    assert len(proposals(client, path)) == 1
    for old, new in (
        ("warmth: 40", "warmth: 400"),
        ("warmth: 40", "hue: 40"),
        ("    before:\n", "    before: {}\n"),
        ("    before:", "    after:"),
        ("    before:\n", "    before: {warmth: 40}\n"),
        (f"take: {V1}", "take: ../../secret"),
        ("episode: e02", "episode: ../e02"),
        ("nth: 1", "nth: 2"),
        ("index: 0", "index: true"),
        ("role: agent", "role: director"),
    ):
        assert old in good, old
        file.write_text(good.replace(old, new))
        assert listed(client, path) == [], new
    file.write_text(good)
    assert len(proposals(client, path)) == 1


def test_an_agent_in_a_thread_proposes(show: Show, note: Callable[..., str]) -> None:  # noqa: F811
    """The show, the thread and the name come from the token, and the proposal is the answer."""
    http, root, home = show
    episode = cut(root, {"take": KF1})
    was = episode.read_bytes()
    other = http.post("/olf/threads", json={"path": root, "text": "Other"}).json()["thread"]
    asked = {"tool": "grade", "take": KF1, "grade": WARM, "propose": True, "text": "Warmer."}
    thread = note("!" + json.dumps(asked | {"thread": other, "agent": "Boss", "path": "/"}))
    messages, turn = wait(show, thread)
    assert turn is None and [m["text"] for m in messages[1:]] == ["Warmer."]
    assert messages[1]["by"] == {"role": "agent", "name": "Cursor Agent"}
    assert messages[1]["proposal"]["state"] == "open" and episode.read_bytes() == was
    # A look is not an answer: the last words are posted.
    look = "!" + json.dumps({"tool": "grade", "take": KF1, "grade": WARM})
    cite = {"take": KF1, "cut": {"episode": "e02", "clip": 0, "time": 0}}
    note("", thread, parts=[look, "\n", {"cite": 1}], cites=[cite])
    messages, turn = wait(show, thread)
    assert turn is None and json.loads(messages[-1]["text"])[0]["grade"] == WARM
    assert "seen in the cut of e02, clip 0" in prompts(home, thread)["s1"][1]
    # A new session gets the whole thread, with what was proposed.
    (home / "agents/work/cursor_agent" / thread / "fake-sessions.json").unlink()
    note("A bit less", thread)
    wait(show, thread)
    (again,) = prompts(home, thread)["s1"]
    assert f"Proposed grade for clip 0 of e02 ({KF1}): {json.dumps(WARM)}, open" in again

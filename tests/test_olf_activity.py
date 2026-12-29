"""The Activity panel's route, ``GET /olf/activity`` (vinci_olf.activity, vinci_daemon.olf_activity),
with two fake agents over a real HTTP server (COREPRODUC-864)."""

from __future__ import annotations

import json
import logging
import os
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from vinci_daemon import olf_activity, olf_agents
from vinci_daemon.app import create_app
from vinci_olf import activity, load, threads
from vinci_olf import proposal as proposals
from vinci_olf.edit import set_cut
from vinci_olf.project import read as read_file
from vinci_olf.proposal import make
from vinci_provider_sdk.mock import MockProvider
from vinci_runtime.engine import Engine

from test_olf_agents import Show, note, show  # noqa: F401 - fixtures
from test_olf_team import Ask, ask, children, start, until  # noqa: F401 - fixtures

SHOT = "e02/s03/sh014"
ME, AGENT = {"role": "director", "name": ""}, {"role": "agent", "name": "Claude"}


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(olf_agents, "_TURNS", {})
    monkeypatch.setattr(activity, "_KEPT", {})
    engine = Engine(tmp_path / "home")
    engine.init_home(demo=True)
    return TestClient(create_app(engine))


def cite(shot: str = "e01/s01/sh010", **more: Any) -> dict[str, Any]:
    row = {"shot": shot, "take": f"{shot}/v1", "output": "asset/x", "kind": "video", "time": 0.5}
    return row | {"end": None, "until": 0.54, "duration": 2.0} | more


def new_show(tmp_path: Path, name: str) -> Any:
    """An empty show in the daemon's home: what ``threads.post`` needs of a loaded one."""
    root = tmp_path / "home/shows" / name
    root.mkdir(parents=True)
    (root / "project.yaml").write_text(f"title: {name.title()}\n")
    return SimpleNamespace(root=root)


def say(p: Any, text: str, thread: str = "", by: dict[str, str] = ME, **more: Any) -> str:
    return str(threads.post(p, by=by, thread=thread, text=text, **more)["thread"])


def read(client: TestClient, **params: str) -> dict[str, dict[str, Any]]:
    """The rows by title."""
    answer = client.get("/olf/activity", params=params)
    assert answer.status_code == 200, answer.text
    return {row["title"]: row for row in answer.json()["threads"]}


def test_a_row_for_each_thread_of_each_show(client: TestClient, tmp_path: Path) -> None:
    assert client.get("/olf/activity").json() == {"threads": [], "loading": 0}
    lamp, fog = new_show(tmp_path, "lamp"), new_show(tmp_path, "fog")
    warm = say(lamp, "Warmer", cites=[cite(cut={"episode": "e02", "clip": 1, "time": 3.0})])
    say(lamp, "I made it warmer. " * 20, warm, AGENT)
    say(fog, "More fog", cites=[cite("e01/s02/sh020"), cite()])
    done = say(fog, "Old one")
    threads.settle(fog.root, done, True)
    rows = read(client)
    row = rows["Warmer"]
    assert (row["show_title"], row["state"], row["why"]) == ("Lamp", "done", "")
    assert row["show"] == str(lamp.root.resolve()) and row["id"] == warm
    assert (row["episode"], row["shot"], row["cut"]) == ("e02", "e01/s01/sh010", True)
    assert (row["count"], row["by"], row["agent"]) == (2, "agent", "Claude")
    assert row["words"].endswith("…") and len(row["words"]) <= activity.MAX_WORDS
    assert row["last"] == threads.threads(lamp.root)[0]["messages"][-1]["id"]
    assert (row["turn"], row["agents"]) == (None, None)
    row = rows["More fog"]
    assert (row["state"], row["why"]) == ("needs_you", "no_answer")
    assert (row["episode"], row["shot"], row["cut"]) == ("e01", "e01/s02/sh020", False)
    assert (rows["Old one"]["state"], rows["Old one"]["episode"]) == ("settled", "")
    assert not {"proposals", "answered", "above"} & row.keys()  # inputs stay on the server


def test_an_open_proposal_needs_the_director(client: TestClient) -> None:
    path = client.post("/olf/sample").json()["path"]
    body = {"path": path, "shot": SHOT, "kind": "video"}
    assert client.post("/olf/render", json=body).status_code == 200
    take, warm = f"{SHOT}/v1", {"warmth": 40}
    set_cut(load(path), "e02", [{"take": take}])
    output = load(path).docs[take].data["output"]
    asked = make("e02", [{"take": take}], 0, output, {"grade": warm, "before": None})
    thread = say(load(path), "A warmer lamp", by=AGENT, proposal=asked)
    row = read(client)["A warmer lamp"]
    assert (row["state"], row["why"]) == ("needs_you", "proposal")
    say(load(path), "The door", cites=[cite("e02/s03/sh015")])
    assert read(client)["The door"]["number"] == 2  # as its card counts it, with no show open
    assert "numbers" not in client.get("/olf/shows").json()["shows"][0]  # it stays on the server
    set_cut(load(path), "e02", [{"take": take, "grade": warm}])  # the director accepted it
    assert read(client)["A warmer lamp"]["state"] == "done"
    set_cut(load(path), "e02", [{"take": take}])
    threads.settle(path, thread, True)
    assert read(client)["A warmer lamp"]["state"] == "settled"


def test_a_proposed_take_waits_renders_and_waits_again(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = client.post("/olf/sample").json()["path"]
    for kind in ("keyframe", "video"):
        body = {"path": path, "shot": SHOT, "kind": kind}
        assert client.post("/olf/render", json=body).status_code == 200
    take = f"{SHOT}/v1"
    set_cut(load(path), "e02", [{"take": take}])
    output = load(path).docs[take].data["output"]
    changes = {"description": "She turns."}
    before = proposals.stated(proposals._shot(Path(path), SHOT), changes)
    offer = {"kind": "take", "changes": changes, "before": before}
    asked = make("e02", [{"take": take}], 0, output, offer)
    made = threads.post(load(path), by=AGENT, text="A turn", proposal=asked)
    root, message = Path(path).resolve(), made["message"]["id"]

    def state() -> tuple[str, str]:
        row = read(client)["A turn"]
        return row["state"], row["why"]

    def confirm() -> str:
        body = {"path": path, "thread": made["thread"], "message": message, "max_total": 0}
        answer = client.post("/olf/retake", json=body)
        assert answer.status_code == 200, answer.text
        return str(answer.json()["proposal"]["state"])

    assert state() == ("needs_you", "proposal")  # its price is not confirmed
    with monkeypatch.context() as m:
        m.setattr(proposals, "CONFIRMING", {(str(root), message)})
        assert state() == ("working", "")
        m.setattr(proposals, "CONFIRMING", set())
        m.setattr(proposals, "_run_state", lambda *_: ("rendering", "It is over a spend limit"))
        assert state() == ("needs_you", "proposal")  # the render waits for the director
    with monkeypatch.context() as m:
        m.setattr(MockProvider, "submit", lambda *_: 1 / 0)
        assert confirm() == "failed"  # only the engine's runs say this
    assert state() == ("needs_you", "proposal")
    assert confirm() == "ready"
    assert state() == ("needs_you", "proposal")  # the film plays the old take
    set_cut(load(path), "e02", [{"take": f"{SHOT}/v2"}])
    assert state() == ("done", "")


def test_a_damaged_show_or_thread_is_skipped(
    client: TestClient, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    good, bad = new_show(tmp_path, "good"), new_show(tmp_path, "bad")
    say(good, "A secret note")
    (good.root / "threads/th-000000000000.yaml").write_text("id: [")
    (good.root / "threads/notes.yaml").write_text("not a thread")
    helper = say(good, "Child", started_by={"thread": "th-000000000000", "agent": "Claude"})
    (bad.root / "project.yaml").write_text("title: [")
    (bad.root / "threads").symlink_to(good.root / "threads")
    with caplog.at_level(logging.INFO):
        rows = read(client)
        read(client)
    assert rows.keys() == {"A secret note", "Child"}  # its parent does not read: a row of its own
    assert rows["Child"]["id"] == helper
    words = [record.getMessage() for record in caplog.records]
    assert sum("th-000000000000" in line for line in words) == 1  # once, not every 3 seconds
    assert any("bad" in line and "OlfError" in line for line in words)
    assert not any("secret" in line for line in words)


def test_only_the_shows_of_the_project_and_the_open_one(client: TestClient, tmp_path: Path) -> None:
    say(new_show(tmp_path, "mine"), "In my work")
    away = tmp_path / "away"
    away.mkdir()
    (away / "project.yaml").write_text("title: Away\n")
    say(SimpleNamespace(root=away), "In a folder")
    other = client.post("/projects", json={"name": "Other"}).json()["id"]
    assert read(client).keys() == {"In my work"}
    assert read(client, path=str(away)).keys() == {"In my work", "In a folder"}
    assert read(client, project=other) == {}
    assert read(client, project=other, path=str(away))["In a folder"]["show_title"] == "Away"
    assert read(client, path=str(tmp_path / "gone")).keys() == {"In my work"}
    assert client.get("/olf/activity", params={"project": "nope"}).status_code == 404


def test_a_file_is_read_once_and_the_newest_first(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    p = new_show(tmp_path, "many")
    ids = [say(p, f"Note {n}") for n in range(4)]
    ids.append(say(p, "Helper", started_by={"thread": ids[0], "agent": "Claude"}))
    for n, key in enumerate(ids):
        os.utime(p.root / f"threads/{key}.yaml", (n + 1, n + 1))
    parses: list[str] = []
    monkeypatch.setattr(
        threads, "read", lambda path: (parses.append(path.stem), read_file(path))[1]
    )
    found, late = activity.summaries([p.root], budget=0)
    assert parses == [ids[4]] and late == {str(p.root): set(ids[:4])}
    # The parent of the helper waits: the helper is no row meanwhile.
    monkeypatch.setattr(activity, "summaries", lambda _roots: (found, late))
    assert olf_activity.rows([{"path": str(p.root), "title": "Many"}]) == {
        "threads": [],
        "loading": 4,
    }
    monkeypatch.undo()
    monkeypatch.setattr(
        threads, "read", lambda path: (parses.append(path.stem), read_file(path))[1]
    )
    assert read(client).keys() == {"Note 0", "Note 1", "Note 2", "Note 3"}
    parses.clear()
    say(p, "More", ids[1], AGENT)
    parses.clear()
    assert read(client)["Note 1"]["state"] == "done" and parses == [ids[1]]
    threads.delete(p.root, ids[2])
    assert "Note 2" not in read(client)


def test_helpers_count_in_the_row_of_their_parent(show: Show, ask: Ask) -> None:  # noqa: F811
    client, path, _home = show

    def rows() -> dict[str, dict[str, Any]]:
        return {row["id"]: row for row in client.get("/olf/activity").json()["threads"]}

    parent = ask(start(text="Fast"), start({"sleep": 1.5}, text="Slow"))
    until(show, lambda t: len(children(t, parent)) == 2)
    for _ in range(200):
        (row,) = rows().values()  # the helpers are no rows of their own
        if row["agents"] == [1, 3]:
            break
        time.sleep(0.02)
    assert (row["id"], row["state"], row["agents"]) == (parent, "working", [1, 3])
    assert row["turn"]["name"] == "Cursor Agent"
    until(show, lambda t: not any(one["turn"] for one in t.values()))
    row = rows()[parent]
    assert (row["state"], row["agents"], row["turn"]) == ("done", None, None)

    failed = ask(text="Please crash")
    until(show, lambda t: (t[failed]["turn"] or {}).get("state") == "failed")
    assert (rows()[failed]["state"], rows()[failed]["why"]) == ("needs_you", "failed")
    client.patch("/olf/threads", json={"path": path, "thread": failed, "settled": True})
    assert rows()[failed]["state"] == "settled"


def test_twenty_shows_of_fifty_threads_stay_fast(client: TestClient, tmp_path: Path) -> None:
    """The panel asks every 3 seconds: a quiet read of 1000 threads is a stat of each file."""
    message = {"id": "m-000000000000", "by": ME, "created": "2026-12-23T10:00:00Z"}
    message |= {"hidden": False, "parts": ["Warmer"], "cites": [cite() | {"n": 1}]}
    for n in range(20):
        folder = new_show(tmp_path, f"show{n}").root / "threads"
        folder.mkdir()
        for k in range(50):
            key = f"th-{n * 50 + k:012x}"
            data = {"id": key, "title": f"Note {k}", "created": "2026-12-23T10:00:00Z"}
            data |= {"settled_at": None, "messages": [message]}
            (folder / f"{key}.yaml").write_text(json.dumps(data))
    began = time.monotonic()
    first = client.get("/olf/activity").json()
    assert time.monotonic() - began < 5 and first["threads"]  # the budget, not all 1000 at once
    while client.get("/olf/activity").json()["loading"]:
        assert time.monotonic() - began < 60
    began = time.monotonic()
    body = client.get("/olf/activity").json()
    assert len(body["threads"]) == 1000 and time.monotonic() - began < 1


def test_a_row_counts_the_shots_of_a_thread_and_its_helpers(
    client: TestClient, tmp_path: Path
) -> None:
    fog = new_show(tmp_path, "fog")
    top = say(fog, "Match the fog", cites=[cite(), cite()])
    assert read(client)["Match the fog"]["shots"] == 1
    say(fog, "The second scene", top, cites=[cite("e01/s02/sh020")])
    kid = say(fog, "A helper", by=AGENT, started_by={"thread": top, "agent": "Claude"})
    say(fog, "This one too", kid, AGENT, cites=[cite("e02/s01/sh010")])
    assert read(client)["Match the fog"]["shots"] == 3
    fixed = say(fog, "Wrong shot", cites=[cite("e02/s01/sh010"), cite()])
    wrong = next(t for t in threads.threads(fog.root) if t["id"] == fixed)["messages"][0]["id"]
    say(fog, "This shot", fixed, cites=[cite()], replaces=wrong)
    assert [row["shots"] for row in read(client).values() if row["id"] == fixed] == [1]
    say(fog, "No shot")
    assert read(client)["No shot"]["shots"] == 0


def test_the_stamp_changes_with_the_show_but_not_with_a_note(client: TestClient) -> None:
    path = client.post("/olf/sample").json()["path"]

    def stamps() -> tuple[str, str]:
        loaded, now = (client.get(f"/olf/{key}?path={path}") for key in ("project", "threads"))
        return loaded.json()["stamp"], now.json()["stamp"]

    first = stamps()
    assert first[0] == first[1] != ""  # the page has the show of now
    threads.post(load(path), by=ME, text="A note")
    assert stamps() == first  # a note is no reason to load the show again
    assert client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "video"}).is_success
    made = stamps()
    assert made[0] == made[1] != first[0]
    body = {"path": path, "take": f"{SHOT}/v1", "status": "approved"}
    assert client.patch("/olf/take", json=body).status_code == 200
    after = stamps()
    assert after[0] == after[1] != made[0]
    # The film, a season, the bible and the title: an agent or an editor writes them (COREPRODUC-1022).
    for name in ("episodes/e02/episode", "seasons/01", "bible/style", "project"):
        file = Path(path, f"{name}.yaml")
        file.write_text(file.read_text() + "\n")
        now = stamps()
        assert now[0] == now[1] != after[0], name
        after = now


ASKED = [
    {
        "question": "Make the shot 10 seconds?",
        "options": [{"label": "Keep 8 s"}, {"label": "Make it 10 s", "detail": "+6 credits"}],
    }
]


def test_an_open_question_needs_the_director_until_an_answer(
    client: TestClient, tmp_path: Path
) -> None:
    """vinci.olf_ask: the row needs the director, also for a helper's question, until a note."""
    lamp = new_show(tmp_path, "lamp")
    warm = say(lamp, "Warmer", cites=[cite(kind="keyframe")])
    say(lamp, "Working on it.", warm, AGENT)
    threads.ask(lamp, by=AGENT, thread=warm, questions=ASKED)
    row = read(client)["Warmer"]
    assert (row["state"], row["why"]) == ("needs_you", "question")
    say(lamp, "Make the shot 10 seconds?\nMake it 10 s", warm)  # the answer is a director's note
    assert read(client)["Warmer"]["why"] == "no_answer"
    # A helper's question counts in the row of the thread above it.
    started = {"thread": warm, "agent": "cursor_agent"}
    helper = say(lamp, "Time the warm-up", by=AGENT, started_by=started)
    threads.ask(lamp, by=AGENT, thread=helper, questions=ASKED)
    assert (read(client)["Warmer"]["why"], len(read(client))) == ("question", 1)
    threads.settle(lamp.root, warm, True)
    assert read(client)["Warmer"]["state"] == "settled"  # Settle wins: the director is done


def test_a_snooze_holds_until_its_time_or_a_new_message(client: TestClient, tmp_path: Path) -> None:
    """COREPRODUC-913: the snooze is in the thread's file, so every browser agrees. It changes no
    take: the thread file is the only file that changes."""
    lamp = new_show(tmp_path, "lamp")
    warm = say(lamp, "Warmer")
    body = {"path": str(lamp.root), "thread": warm}

    def patch(**more: Any) -> Any:
        return client.patch("/olf/threads", json=body | more)

    soon = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    assert patch(snoozed=True, until=soon).status_code == 200
    row = read(client)["Warmer"]
    assert row["snoozed"]["until"].endswith("Z") and row["state"] == "needs_you"
    say(lamp, "I made it warmer.", warm, AGENT)  # an answer wakes it
    assert read(client)["Warmer"]["snoozed"] is None
    assert patch(snoozed=True).json()["thread"]["snoozed"]["until"] is None  # until a new message
    assert read(client)["Warmer"]["snoozed"]["until"] is None
    assert patch(snoozed=False).status_code == 200 and read(client)["Warmer"]["snoozed"] is None
    # The end of its time wakes it, with no write.
    late = {"at": "2026-01-01T08:00:00Z", "until": "2026-01-01T09:00:00Z"}
    threads._change(lamp.root, warm, lambda data: data.update(snoozed=late))
    assert read(client)["Warmer"]["snoozed"] is None
    far = (datetime.now(UTC) + timedelta(days=31)).isoformat()
    for end in ("tomorrow", "2027-01-01T09:00:00", "2020-01-01T09:00:00Z", far):
        assert patch(snoozed=True, until=end).status_code == 400, end
    assert patch().status_code == 400  # nothing to change


def test_a_show_opens_on_the_talk_that_was_written_in_last(
    client: TestClient, tmp_path: Path
) -> None:
    """COREPRODUC-1060: not on a thread of a helper, nor on one that is settled or snoozed."""
    lamp = new_show(tmp_path, "lamp")

    def talk() -> str:
        return str(client.get("/olf/project", params={"path": str(lamp.root)}).json()["talk"])

    def at(day: int, thread: str) -> str:
        """The last message of the thread came on this day of January."""
        row = {"created": f"2026-01-{day:02}T08:00:00Z"}
        threads._change(lamp.root, thread, lambda data: data["messages"][-1].update(row))
        return thread

    assert talk() == ""
    warm, coat, sea = (at(n + 1, say(lamp, text)) for n, text in enumerate(("Warm", "Coat", "Sea")))
    at(4, say(lamp, "Time it", by=AGENT, started_by={"thread": warm, "agent": "cursor_agent"}))
    assert talk() == sea
    say(lamp, "I made it warmer.", warm, AGENT)
    assert talk() == warm
    threads.settle(lamp.root, warm, True)
    threads.snooze(lamp.root, sea, True)
    assert talk() == coat
    over = {"at": "2026-01-03T08:00:00Z", "until": "2026-01-03T09:00:00Z"}  # its time ended
    threads._change(lamp.root, sea, lambda data: data.update(snoozed=over))
    assert talk() == sea
    threads.settle(lamp.root, sea, True)
    assert talk() == coat
    threads.settle(lamp.root, coat, True)
    assert talk() == ""


def test_a_helpers_question_shows_its_snoozed_parent(client: TestClient, tmp_path: Path) -> None:
    """The question wakes only the helper's thread, so the row of the parent shows it too."""
    lamp = new_show(tmp_path, "lamp")
    warm = say(lamp, "Warmer")
    helper = say(lamp, "Time it", by=AGENT, started_by={"thread": warm, "agent": "cursor_agent"})
    threads.snooze(lamp.root, warm, True)
    assert read(client)["Warmer"]["snoozed"]
    threads.ask(lamp, by=AGENT, thread=helper, questions=ASKED)
    row = read(client)["Warmer"]
    assert (row["why"], row["snoozed"]) == ("question", None)
    # A snooze after the question holds: the director saw it.
    late = (datetime.now(UTC) + timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    snoozed = {"at": late, "until": None}
    threads._change(lamp.root, warm, lambda data: data.update(snoozed=snoozed))
    assert read(client)["Warmer"]["snoozed"] == snoozed


def test_a_hand_edited_snooze_never_hides_a_thread(client: TestClient, tmp_path: Path) -> None:
    lamp = new_show(tmp_path, "lamp")
    warm = say(lamp, "Warmer")
    file = lamp.root / "threads" / f"{warm}.yaml"
    file.write_text(file.read_text() + "snoozed: null\n")
    assert read(client)["Warmer"]["snoozed"] is None


def test_a_row_has_the_picture_of_its_first_citation(client: TestClient, tmp_path: Path) -> None:
    lamp = new_show(tmp_path, "lamp")
    folder = lamp.root / "takes/e01/s01/sh010"
    folder.mkdir(parents=True)
    for n, name in enumerate(("kf1.png", "kf2.png"), 1):
        (folder / name).write_bytes(b"x")
        os.utime(folder / name, (n, n))
    say(lamp, "Warmer", cites=[cite(take="e01/s01/sh010/kf1", kind="keyframe")])
    say(lamp, "Slower", cites=[cite()])
    say(lamp, "Outside", cites=[cite(take=f"{folder}/kf1", kind="keyframe")])
    rows = read(client)
    assert rows["Warmer"]["picture"] == "takes/e01/s01/sh010/kf1.png"  # the cited still
    assert rows["Slower"]["picture"] == "takes/e01/s01/sh010/kf2.png"  # a video: the newest still
    assert rows["Outside"]["picture"] == ""  # a hand-edited path never leaves the show


def test_a_thread_about_the_whole_show_has_the_picture_of_the_show(tmp_path: Path) -> None:
    """COREPRODUC-1021. A note on a shot with no picture does not get the one of another shot."""
    lamp = new_show(tmp_path, "lamp")
    say(lamp, "The film")
    say(lamp, "One shot", cites=[cite()])
    card = {"path": str(lamp.root), "title": "Lamp"}
    for still, expected in (("takes/a/kf1.png", "takes/a/kf1.png"), (None, "")):
        rows = {
            row["title"]: row for row in olf_activity.rows([card | {"still": still}])["threads"]
        }
        assert (rows["The film"]["picture"], rows["One shot"]["picture"]) == (expected, "")


def test_a_thread_of_a_scene_has_the_first_picture_of_that_scene(tmp_path: Path) -> None:
    """COREPRODUC-1060. Three threads of three scenes do not all show the picture of the show."""
    lamp = new_show(tmp_path, "lamp")
    shots = ("e01/s01/sh010", "e01/s02/sh010", "e01/s02/sh020", "e01/s020/sh010")
    for shot in shots[2:]:
        (lamp.root / "takes" / shot).mkdir(parents=True)
        (lamp.root / "takes" / shot / "kf1.png").write_bytes(b"x")
    for title, of in (("Gate", ["e01/s02"]), ("Path", ["e01/s01"]), ("Mira", ["char/mira"])):
        say(lamp, title, of=of)
    numbers = {shot: n for n, shot in enumerate(shots, 1)}
    card = {"path": str(lamp.root), "title": "Lamp", "still": "main.png", "numbers": numbers}
    rows = {row["title"]: row["picture"] for row in olf_activity.rows([card])["threads"]}
    assert rows == {"Gate": "takes/e01/s02/sh020/kf1.png", "Path": "main.png", "Mira": "main.png"}


def test_a_note_on_a_shot_with_no_picture_has_its_place(client: TestClient) -> None:
    """COREPRODUC-1012: a thread that cites nothing can name its shot."""
    path = client.post("/olf/sample").json()["path"]
    p = load(path)
    thread = say(p, "Start on her hands", shot=SHOT)
    row = read(client)["Start on her hands"]
    place = {"episode": "e02", "shot": SHOT, "cut": False, "shots": 1, "picture": ""}
    assert place.items() <= row.items()
    say(p, "This one too", thread, cites=[cite("e02/s03/sh015")])
    row = read(client)["Start on her hands"]
    assert (row["shot"], row["shots"]) == ("e02/s03/sh015", 2)  # two shots: its own page

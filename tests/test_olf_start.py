"""A new show starts with a message to an agent: the draft show, its start thread, the plan that the
agent writes there, and the pictures of the characters (COREPRODUC-1013)."""

from __future__ import annotations

import io
import json
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from PIL import Image
from vinci_daemon import olf_agents, olf_routes
from vinci_mcp.server import TOOL_NAMES
from vinci_olf import load
from vinci_olf.package import pack, unpack
from vinci_olf.project import read
from vinci_olf.threads import is_start, threads

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401

ID = "m-0123456789ab"
PLAN = "vinci.olf_plan"
SCRIPT = "INT. ROOM - DAY\n\n[WS 24mm 3s] A door opens.\n\nANA\nDirector: hello?\n"


@pytest.fixture
def start(show: Show) -> Callable[..., Any]:  # noqa: F811
    client, _path, _home = show

    def run(text: str = "A film about a lighthouse", **body: Any) -> Any:
        return client.post("/olf/start", json={"agent": "cursor_agent", "text": text} | body)

    return run


def done(show: Show, made: dict[str, Any]) -> list[dict[str, Any]]:  # noqa: F811
    """The messages of a start thread when its agent ended well."""
    messages, turn = wait((show[0], made["path"], show[2]), made["thread"])
    assert turn is None, turn
    return messages


def upload(client: Any, data: bytes, name: str) -> dict[str, str]:
    row = client.post("/assets", files={"file": (name, data)}).json()
    return {"id": row.get("id") or row["sha256"], "name": name}


def drafts(show: Show) -> list[str]:  # noqa: F811
    return sorted(p.name for p in (show[2] / "shows").glob("new-show*"))


def test_an_idea_becomes_a_plan_and_then_pictures(show: Show, start: Any) -> None:  # noqa: F811
    client, _path, home = show
    made = start(id=ID).json()
    path = made["path"]
    assert Path(path) == (home / "shows/new-show").resolve() and is_start(path, made["thread"])
    messages = done(show, made)
    assert messages[0]["id"] == ID and messages[0]["by"]["role"] == "director"
    assert [q["question"] for q in messages[1]["questions"]] == ["How does it end?", "Which frame?"]
    view = client.get("/olf/project", params={"path": path}).json()
    assert view["title"] == "The Last Light" and len(view["shots"]) == 8
    assert [c["draw"] for c in view["bible"]["character"]] == ["new", "new"]
    row = next(s for s in client.get("/olf/shows").json()["shows"] if s["path"] == path)
    assert (row["title"], row["start"]) == ("The Last Light", made["thread"])

    # The first prompt: the start text, the tool, and no word of the shot thread.
    (first,) = prompts(home, made["thread"])["s1"]
    assert olf_agents.START in first and "Director: A film about a lighthouse" in first

    body = {
        "path": path,
        "thread": made["thread"],
        "text": "How does it end?\nThe boat comes home\n",
    }
    client.post("/olf/threads", json=body | {"text": body["text"] + "Which frame?\nVertical, 9:16"})
    ask = {"path": path, "thread": made["thread"], "agent": "cursor_agent"}
    assert client.post("/olf/threads/agent", json=ask).status_code == 200
    assert "I changed the plan" in done(show, made)[-1]["text"]
    p = load(path)
    assert p.manifest["defaults"]["aspect"] == "9:16"
    assert "safe below the lamp" in p.docs["e01/s02/sh040"].data["description"]

    quote = client.post("/olf/cast", json={"path": path, "dry_run": True}).json()
    assert [c["name"] for c in quote["characters"]] == ["Mira", "Tom"] and quote["total"] == 0
    drawn = client.post("/olf/cast", json={"path": path, "max_total": 0}).json()
    assert all(c["file"] for c in drawn["characters"])
    batch = {"path": path, "episode": "e01", "mode": "keyframes", "max_total": 0}
    assert len(client.post("/olf/batch", json=batch).json()["takes"]) == 16
    rows = client.get("/olf/shows").json()["shows"]
    assert next(s for s in rows if s["path"] == path)["start"] == ""  # it opens as a show now


def test_a_new_session_after_the_pictures_reads_another_text(
    show: Show,  # noqa: F811
    start: Any,
) -> None:
    made = start("Go, no questions").json()
    done(show, made)
    body = {"path": made["path"], "thread": made["thread"], "text": "And now?"}
    assert show[0].post("/olf/threads", json=body).status_code == 200
    turn = olf_agents.Turn(made["path"], made["thread"], "cursor_agent")
    assert olf_agents.START in olf_agents._prompt(turn, "")[0]
    take = Path(made["path"], "takes/e01/s01/sh010/kf1.yaml")
    take.parent.mkdir(parents=True)
    take.write_text("id: e01/s01/sh010/kf1\n")
    prompt = olf_agents._prompt(turn, "")[0]
    assert olf_agents.STARTED in prompt and olf_agents.START not in prompt


def test_the_plan_is_only_in_the_thread_that_starts_a_show(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
    start: Any,
) -> None:
    client, _path, _home = show
    names, *_ = json.loads(wait(show, note("Please refuse this", episode="e02"))[0][1]["text"])
    assert PLAN not in names and set(names) == olf_agents.SHOW_TOOLS
    assert PLAN not in TOOL_NAMES
    made = start("Go, no questions").json()
    done(show, made)
    call = {
        "name": PLAN,
        "arguments": {"path": made["path"], "thread": made["thread"], "title": "X"},
    }
    rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": call}
    result = client.post("/mcp", json=rpc).json()["result"]
    assert result["isError"] and "only for an agent" in result["content"][0]["text"]
    assert olf_agents._allow({"rawInput": {"server": "vinci_thread", "tool": PLAN}})


def test_a_script_in_a_file_goes_to_the_agent(show: Show, start: Any) -> None:  # noqa: F811
    client, _path, home = show
    file = upload(client, SCRIPT.encode(), "night shift.fountain")
    made = start("Use this", files=[file]).json()
    assert "word for word" in done(show, made)[-1]["text"]
    (first,) = prompts(home, made["thread"])["s1"]
    # Each line of the file has a mark, so none of them reads as a note of the director.
    assert "| Director: hello?" in first and "\nDirector: hello?" not in first
    assert '"night shift.fountain", text/plain, 66 bytes\n| INT. ROOM - DAY\n| \n' in first
    p = load(made["path"])
    assert p.manifest["title"] == "Night Shift" and len(p.of_kind("shot")) == 2
    (row,) = threads(made["path"])[0]["messages"][0]["files"]
    answer = client.get("/olf/file", params={"path": made["path"], "rel": row["file"]})
    assert answer.headers["content-type"].startswith("text/plain")
    assert answer.headers["x-content-type-options"] == "nosniff"
    assert answer.text == SCRIPT
    Path(made["path"], "notes.txt").write_text("mine")
    other = client.get("/olf/file", params={"path": made["path"], "rel": "notes.txt"})
    assert other.status_code == 404


def test_a_picture_of_a_character(show: Show, start: Any) -> None:  # noqa: F811
    out = io.BytesIO()
    Image.new("RGB", (32, 18), "#36c").save(out, "PNG")
    file = upload(show[0], out.getvalue(), "mira.png")
    made = start("This is Mira, no questions", files=[file]).json()
    done(show, made)
    view = show[0].get("/olf/project", params={"path": made["path"]}).json()
    assert [(c["data"]["name"], c["draw"]) for c in view["bible"]["character"]] == [
        ("Mira", ""),
        ("Tom", "new"),
    ]


def test_the_same_send_twice_makes_one_show(show: Show, start: Any) -> None:  # noqa: F811
    answers: list[Any] = []
    work = [
        threading.Thread(target=lambda: answers.append(start("Go, no questions", id=ID).json()))
        for _ in range(3)
    ]
    [one.start() for one in work]
    [one.join() for one in work]
    assert answers[0] == answers[1] == answers[2] and drafts(show) == ["new-show"]
    done(show, answers[0])
    assert len(threads(answers[0]["path"])[0]["messages"]) == 2
    assert start("Go, no questions").json()["path"].endswith("new-show-2")  # another message


@pytest.mark.parametrize(
    ("body", "says"),
    [
        ({"agent": "codex"}, "not installed"),
        ({"agent": "nobody"}, "no agent nobody"),
        ({"text": "  "}, "a message needs text"),
        ({"text": "x" * 4001}, "at most 4000"),
        ({"files": [{"id": "asset/" + "0" * 64, "name": "gone.png"}]}, "not on this computer"),
        ({"id": "nope"}, "12 hex characters"),
        ({"project_id": "0" * 32}, "project"),
    ],
)
def test_a_start_that_fails_leaves_no_show(
    show: Show,  # noqa: F811
    start: Any,
    body: dict[str, Any],
    says: str,
) -> None:
    answer = start(**body)
    assert answer.status_code in (400, 404) and says in answer.json()["detail"], answer.text
    assert drafts(show) == []


def test_an_agent_that_stops_at_its_start(show: Show, start: Any) -> None:  # noqa: F811
    """The note and the show stay, so the thread can try again."""
    made = start("Please crash").json()
    messages, turn = wait((show[0], made["path"], show[2]), made["thread"])
    assert turn and turn["state"] == "failed" and "no credits left" in turn["error"]
    assert len(messages) == 1 and drafts(show) == ["new-show"]


def test_a_launch_that_fails(
    show: Show,  # noqa: F811
    start: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def gone(*_: Any) -> None:
        raise olf_routes.HTTPException(status_code=400, detail="Cursor Agent is not installed")

    monkeypatch.setattr(olf_agents, "begin", gone)
    assert start().status_code == 400 and drafts(show) == []


def test_export_and_import_keep_the_start_thread(show: Show, start: Any, tmp_path: Path) -> None:  # noqa: F811
    made = start("Go, no questions", files=[upload(show[0], SCRIPT.encode(), "a.md")]).json()
    done(show, made)
    package = tmp_path / "show.volf"
    pack(load(made["path"]), package)
    root = unpack(package, tmp_path / "again")
    assert is_start(root, made["thread"])
    (kept,) = threads(root)
    assert kept["messages"][0]["files"][0]["file"].endswith(".txt")
    assert read(root / "threads" / f"{made['thread']}.yaml")["messages"][0]["texts"]


def test_activity_knows_a_start_thread(show: Show, start: Any) -> None:  # noqa: F811
    made = start().json()
    done(show, made)
    rows = show[0].get("/olf/activity", params={"path": made["path"]}).json()["threads"]
    row = next(r for r in rows if r["id"] == made["thread"])
    assert row["start"] and (row["state"], row["why"]) == ("needs_you", "question")


def test_the_page_knows_a_draft(show: Show, start: Any) -> None:  # noqa: F811
    """`start` leads the list and the page to the talk until the show has a take; the page has the words
    of a planned shot, also what is said in it."""
    client = show[0]
    made = start("Go, no questions").json()
    done(show, made)
    view = client.get("/olf/project", params={"path": made["path"]}).json()
    (row,) = [r for r in client.get("/olf/shows").json()["shows"] if r["path"] == made["path"]]
    assert view["start"] == row["start"] == made["thread"] and view["frame"] == "16:9"
    spoken = [shot["dialogue"][0]["line"] for shot in view["shots"].values() if shot["dialogue"]]
    assert spoken == ["You are late again.", "I found the light!"]
    assert [c["draw"] for c in view["bible"]["character"]] == ["new", "new"]
    folder = Path(made["path"]) / "takes/e01/s01/sh010"
    folder.mkdir(parents=True)
    (folder / "kf1.yaml").write_text("id: e01/s01/sh010/kf1\n")
    assert olf_routes._start_thread(Path(made["path"])) == ""

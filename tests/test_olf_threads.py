"""Review threads and agent marks (vinci_olf.threads, vinci_olf.marks): the MCP tools and the
/olf/threads routes (COREPRODUC-886, 888, 889)."""

from __future__ import annotations

import base64
import io
import json
import random
import shutil
import subprocess
import threading
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from vinci_daemon.app import create_app
from vinci_media.ops import FFMPEG
from vinci_olf import load, stale
from vinci_olf import marks as engine_marks
from vinci_olf import threads as engine_threads
from vinci_olf.package import pack, unpack
from vinci_runtime.engine import Engine

SHOT = "e02/s03/sh014"
BOX = {"kind": "box", "x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5, "label": "The lamp is off"}
ARROW = {"kind": "arrow", "x": 0.1, "y": 0.9, "x2": 0.6, "y2": 0.5, "label": "Two left hands"}
Call = Callable[..., dict[str, Any]]
JSON = {"content-type": "application/json"}  # a body as text: httpx cannot send half an emoji


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("VINCI_ALLOW_LIVE_SPEND", raising=False)
    engine = Engine(tmp_path / "home")
    engine.init_home(demo=True)
    return TestClient(create_app(engine))


@pytest.fixture
def path(client: TestClient, with_takes: Path) -> str:
    """The sample show with one keyframe and one video take of ``SHOT``."""
    show = Path(client.post("/olf/sample").json()["path"])
    if with_takes.exists():
        shutil.rmtree(show)
        shutil.copytree(with_takes, show)
        return str(show)
    for kind in ("keyframe", "video"):
        body = {"path": str(show), "shot": SHOT, "kind": kind}
        assert client.post("/olf/render", json=body).status_code == 200
    shutil.copytree(show, with_takes)
    return str(show)


@pytest.fixture
def call(client: TestClient, path: str) -> Call:
    """Call a tool over ``POST /mcp``: its JSON (with ``picture`` when it sent one), or an error."""

    def run(name: str, /, **arguments: Any) -> dict[str, Any]:
        params = {"name": f"vinci.olf_{name}", "arguments": {"path": path} | arguments}
        rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params}
        result = client.post("/mcp", content=json.dumps(rpc), headers=JSON).json()["result"]
        first, *others = result["content"]
        if result.get("isError"):
            return {"error": first["text"]}
        out: dict[str, Any] = json.loads(first["text"])
        assert "image" not in out  # the bytes are a block of their own, never text in the JSON
        for block in others:
            assert (block["type"], block["mimeType"]) == ("image", "image/jpeg")
            out["picture"] = Image.open(io.BytesIO(base64.b64decode(block["data"])))
        return out

    return run


def listed(client: TestClient, path: str, **params: Any) -> list[dict[str, Any]]:
    """The threads as the Studio reads them."""
    answer = client.get("/olf/threads", params={"path": path} | params)
    assert answer.status_code == 200, answer.text
    return answer.json()["threads"]  # type: ignore[no-any-return]


def director(client: TestClient, path: str, **body: Any) -> dict[str, Any]:
    """Post a director's message over HTTP, as the Studio does: the answer, or the refusal."""
    answer = client.post("/olf/threads", json={"path": path} | body)
    return answer.json() if answer.status_code == 200 else {"error": answer.json()["detail"]}


def show_files(path: str) -> dict[Path, bytes]:
    """Every file of the show except its threads."""
    root = Path(path)
    return {f: f.read_bytes() for f in root.rglob("*") if f.is_file() and "threads" not in f.parts}


def test_an_agent_looks_marks_and_the_studio_reads_it(
    client: TestClient, call: Call, path: str
) -> None:
    before = show_files(path)
    stale_before = call("status")["takes"]
    seen = call("frame", shot=SHOT, time=0.5)
    assert (seen["take"], seen["kind"], seen["marks"]) == (f"{SHOT}/v1", "video", [])
    assert max(seen["picture"].size) <= 1280

    note = call("annotate", shot=SHOT, time=0.5, marks=[BOX, ARROW], text="Look", agent="Claude")
    assert [m["n"] for m in note["marks"]] == [1, 2] and note["by"] == "Claude"
    assert note["thread"].startswith("th-") and note["id"].startswith("m-")
    grey = note["picture"].convert("L")
    top = (round(0.5 * grey.width), round(0.25 * grey.height))
    assert grey.getpixel(top) > 200  # the white line of the box, on its place

    (row,) = listed(client, path)
    assert (row["id"], row["title"], row["waiting"], row["settled_at"]) == (
        note["thread"],
        "Look",
        False,
        None,
    )
    (message,) = row["messages"]
    assert message["id"] == note["id"] and message["by"] == {"role": "agent", "name": "Claude"}
    assert [c["n"] for c in message["cites"]] == [1, 2]
    assert message["cites"][0]["output"].startswith("asset/") and message["text"] == "Look"
    assert (Path(path) / "threads" / f"{note['thread']}.yaml").is_file()
    assert [m["n"] for m in call("frame", shot=SHOT, time=0.5)["marks"]] == [1, 2]
    assert call("frame", shot=SHOT, time=1.5)["marks"] == []  # another frame
    # A thread is review talk: no other show file changed, so no hash, state or price did.
    assert show_files(path) == before and call("status")["takes"] == stale_before


def test_numbers_go_on_per_thread_and_a_message_can_be_corrected(call: Call) -> None:
    first = call("annotate", shot=SHOT, marks=[BOX])
    other = call("annotate", shot=SHOT, marks=[BOX])  # no thread: a new thread, its own numbers
    assert other["thread"] != first["thread"] and other["marks"][0]["n"] == 1
    second = call("annotate", take="kf1", shot=SHOT, marks=[ARROW], thread=first["thread"])
    assert (first["marks"][0]["n"], second["marks"][0]["n"]) == (1, 2)
    assert (second["kind"], second["time"], second["duration"]) == ("keyframe", 0, None)
    fixed = call("annotate", take=f"{SHOT}/kf1", marks=[BOX], replaces=second["id"])
    assert fixed["thread"] == first["thread"]
    assert fixed["marks"][0]["n"] == 3  # "[2]" in an older message never means another place
    assert [m["message"] for m in call("frame", take=f"{SHOT}/kf1")["marks"]] == [fixed["id"]]
    assert "no message" in call("annotate", shot=SHOT, marks=[BOX], replaces="gone")["error"]
    again = call("annotate", shot=SHOT, marks=[BOX], replaces=second["id"])
    assert "to correct" in again["error"]  # a corrected message is corrected once
    wrong = call("annotate", shot=SHOT, marks=[BOX], thread=other["thread"], replaces=fixed["id"])
    assert "to correct" in wrong["error"]  # a message of another thread


def test_hide_keeps_the_message(client: TestClient, call: Call, path: str) -> None:
    note = call("annotate", shot=SHOT, marks=[BOX])
    body = {"path": path, "thread": note["thread"], "message": note["id"], "hidden": True}
    done = client.patch("/olf/threads", json=body).json()["thread"]
    assert done["messages"][0]["hidden"] is True
    assert listed(client, path)[0]["messages"][0]["hidden"] is True
    assert call("frame", shot=SHOT)["marks"] == []
    missing = client.patch("/olf/threads", json=body | {"message": "gone"})
    assert missing.status_code == 400 and "no message gone" in missing.json()["detail"]
    assert (
        client.patch("/olf/threads", json={"path": path, "thread": note["thread"]}).status_code
        == 400
    )
    other = Path(path).parent / "other"
    other.mkdir()
    assert client.get("/olf/threads", params={"path": str(other)}).status_code == 400  # no show


def test_a_director_note_and_an_agent_reply_in_one_thread(
    client: TestClient, call: Call, path: str
) -> None:
    v1 = f"{SHOT}/v1"
    cite = {"take": v1, "time": 1.0, "until": 1.0417, "mark": {"kind": "point", "x": 0.4, "y": 0.6}}
    parts = ["Make the lamp ", {"cite": 1}, " warmer.\nAnd slower."]
    note = director(client, path, parts=parts, cites=[cite], episode="e02")
    thread, message = note["thread"], note["message"]
    assert message["text"] == "Make the lamp [1] warmer.\nAnd slower."  # line breaks stay
    assert message["by"] == {"role": "director", "name": ""}
    assert message["cites"][0] | {"mark": None} == {
        "n": 1,
        "shot": SHOT,
        "take": v1,
        "output": message["cites"][0]["output"],
        "kind": "video",
        "time": 1.0,
        "end": None,
        "until": 1.0417,
        "duration": message["cites"][0]["duration"],
        "mark": None,
    }
    (open_row,) = call("threads")["threads"]
    assert open_row["waiting"] is True and open_row["episode"] == "e02"
    assert open_row["title"] == "Make the lamp [1] warmer. And slower."
    assert open_row["messages"][0]["cites"][0] | {"gone": 0, "changed": 0} == message["cites"][
        0
    ] | {"gone": 0, "changed": 0}
    reply = call("reply", thread=thread, text="Warmer in v2.", agent="Claude")
    assert reply["thread"] == thread and reply["message"]["by"]["name"] == "Claude"
    marked = call("annotate", shot=SHOT, time=1, marks=[BOX], thread=thread, text="Here [2]")
    assert marked["thread"] == thread and marked["marks"][0]["n"] == 2  # after the director's [1]
    (row,) = listed(client, path)
    assert [m["by"]["role"] for m in row["messages"]] == ["director", "agent", "agent"]
    assert row["waiting"] is False
    later = director(client, path, thread=thread, text="Better.")
    assert later["thread"] == thread and listed(client, path)[0]["waiting"] is True
    assert "give thread" in call("reply", thread="", text="x")["error"]
    assert "not a thread ID" in call("reply", thread="th-0", text="x")["error"]
    assert "no thread" in call("reply", thread="th-000000000000", text="x")["error"]


def test_settle_and_reopen(client: TestClient, call: Call, path: str) -> None:
    thread = director(client, path, text="Too dark.")["thread"]
    body = {"path": path, "thread": thread, "settled": True}
    done = client.patch("/olf/threads", json=body).json()["thread"]
    assert done["settled_at"].endswith("Z")
    assert call("threads")["threads"] == [] and len(call("threads", open=False)["threads"]) == 1
    assert listed(client, path, open=1) == [] and len(listed(client, path)) == 1
    assert (
        client.patch("/olf/threads", json=body | {"settled": False}).json()["thread"]["settled_at"]
        is None
    )
    client.patch("/olf/threads", json=body)
    call("reply", thread=thread, text="Brighter now.")  # a new message opens it again
    assert listed(client, path)[0]["settled_at"] is None


def test_an_agent_asks_and_old_readers_see_words(client: TestClient, call: Call, path: str) -> None:
    """vinci.olf_ask: questions with options in the file, and the same words as text."""
    before = show_files(path)
    thread = director(client, path, text="Make the lamp warmer.")["thread"]
    keep, longer = {"label": "Keep 8 s", "detail": " 45 credits "}, {"label": "Make it 10 s"}
    asked = [{"question": " Make the shot  10\x07 seconds? ", "options": [keep, longer]}]
    message = call("ask", thread=thread, questions=asked, agent="Claude")["message"]
    clean = [{"label": "Keep 8 s", "detail": "45 credits"}, {"label": "Make it 10 s", "detail": ""}]
    assert message["questions"] == [{"question": "Make the shot 10 seconds?", "options": clean}]
    assert message["text"] == "Make the shot 10 seconds?\n- Keep 8 s: 45 credits\n- Make it 10 s"
    assert message["by"] == {"role": "agent", "name": "Claude"}
    assert listed(client, path)[0]["messages"][-1]["questions"] == message["questions"]
    assert show_files(path) == before  # no take, approval or hash changes
    two = [{"label": "A"}, {"label": "B"}]
    for bad, words in (
        ([], "1 to 3 questions"),
        ([{"question": "Which?", "options": two}] * 4, "1 to 3 questions"),
        ([{"question": "Which?", "options": two[:1]}], "2 to 4 options"),
        ([{"question": " ", "options": two}], "the question is empty"),
        ([{"question": "Which?", "options": [{"label": "A"}, {"label": "a"}]}], "same label"),
        ([{"question": "Which?", "options": [{"label": "A", "detail": "x" * 121}, *two]}], "120"),
    ):
        assert words in call("ask", thread=thread, questions=bad)["error"], words
    with pytest.raises(engine_threads.OlfError, match="give thread"):
        engine_threads.ask(
            load(path), by={"role": "agent", "name": "C"}, thread="", questions=asked
        )
    with pytest.raises(engine_threads.OlfError, match="only an agent"):
        engine_threads.post(
            load(path), by={"role": "director", "name": ""}, text="x", questions=asked
        )


def test_a_cut_citation_names_its_take(client: TestClient, call: Call, path: str) -> None:
    v1 = f"{SHOT}/v1"
    cut = {"episode": "e02", "clip": 0, "time": 0.5}
    note = director(
        client,
        path,
        text="[1]",
        parts=[{"cite": 1}],
        cites=[{"take": v1, "time": 1.5, "until": 1.55, "cut": cut}],
    )
    assert note["message"]["cites"][0]["take"] == v1 and note["message"]["cites"][0]["cut"] == cut
    over = {"take": v1, "time": 99, "until": 100}
    assert "not inside" in director(client, path, text="x", cites=[over])["error"]
    ranged = {"take": v1, "time": 1, "until": 1.04, "end": 0.5}
    assert "not inside" in director(client, path, text="x", cites=[ranged])["error"]
    assert (
        "until must be after"
        in director(client, path, text="x", cites=[{"take": v1, "time": 1, "until": 1}])["error"]
    )
    assert (
        "cut needs"
        in director(client, path, text="x", cites=[{"take": v1, "cut": {"clip": -1}}])["error"]
    )
    still = director(client, path, text="x", cites=[{"take": f"{SHOT}/kf1", "time": 4}])
    assert still["message"]["cites"][0]["time"] == 0.0  # a still has one picture
    stale_output = {"take": v1, "output": "asset/" + "0" * 64}
    assert "another file" in director(client, path, text="x", cites=[stale_output])["error"]
    assert "no such take" in director(client, path, text="x", cites=[{"take": "../v1"}])["error"]
    assert len(listed(client, path)) == 2  # the refused ones wrote nothing


def test_a_removed_or_changed_take_keeps_its_message(
    client: TestClient, call: Call, path: str
) -> None:
    """A citation keeps its take and file: the thread says gone or changed, never another take."""
    kf = f"{SHOT}/kf1"
    note = director(
        client,
        path,
        text="[1] and [2]",
        parts=[{"cite": 1}, " and ", {"cite": 2}],
        cites=[{"take": f"{SHOT}/v1", "time": 0.5}, {"take": kf}],
    )
    take = next(Path(path).rglob("v1.yaml"))
    keyframe = take.parent / "kf1.yaml"
    output = next(line for line in keyframe.read_text().splitlines() if line.startswith("output"))
    lines = take.read_text().splitlines()
    take.write_text("\n".join(output if line.startswith("output") else line for line in lines))
    keyframe.unlink()
    (row,) = call("threads")["threads"]
    (message,) = row["messages"]
    assert message["id"] == note["message"]["id"] and message["text"] == "[1] and [2]"
    assert [(c["gone"], c["changed"]) for c in message["cites"]] == [(False, True), (True, False)]
    assert call("frame", take=f"{SHOT}/v1").get("marks") == []


def test_concurrent_posts_lose_nothing(client: TestClient, path: str) -> None:
    """The daemon routes and MCP calls write in threads of one process: one lock keeps each post."""
    thread = director(client, path, text="Start")["thread"]
    p = load(path)
    by = {"role": "agent", "name": "Claude"}
    v1 = engine_threads.check_cite(p, {"take": f"{SHOT}/v1", "time": 0.5}, 1)
    errors: list[Exception] = []

    def run(n: int) -> None:
        try:
            engine_threads.post(p, by=by, thread=thread, text=f"Reply {n}", cites=[v1, v1])
        except Exception as exc:  # noqa: BLE001 - the test lists them
            errors.append(exc)

    workers = [threading.Thread(target=run, args=(n,)) for n in range(8)]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join()
    assert errors == []
    (row,) = listed(client, path)
    assert sorted(m["text"] for m in row["messages"][1:]) == sorted(f"Reply {n}" for n in range(8))
    numbers = [c["n"] for m in row["messages"] for c in m["cites"]]
    assert sorted(numbers) == list(range(1, 17))  # each number once


def change(client: TestClient, path: str, method: str, **body: Any) -> dict[str, Any]:
    """PATCH or DELETE ``/olf/threads`` as the Studio does: the answer, or the refusal."""
    answer = client.request(method, "/olf/threads", json={"path": path} | body)
    return answer.json() if answer.status_code == 200 else {"error": answer.json()["detail"]}


def test_the_director_corrects_only_own_words(client: TestClient, call: Call, path: str) -> None:
    """COREPRODUC-897: a director's message can be corrected; each role corrects only its own."""
    cite = {"take": f"{SHOT}/v1", "time": 0.5}
    note = director(client, path, parts=["Warm ", {"cite": 1}], cites=[cite])
    thread, first = note["thread"], note["message"]["id"]
    answer = call("reply", thread=thread, text="Done.", agent="Claude")
    fixed = director(client, path, parts=["Warmer ", {"cite": 1}], cites=[cite], replaces=first)
    assert fixed["thread"] == thread and fixed["message"]["text"] == "Warmer [2]"  # a new number
    (row,) = listed(client, path)
    assert row["title"] == "Warmer [2]"  # the first words follow their correction
    assert [m.get("replaced_by") for m in row["messages"]] == [fixed["message"]["id"], None, None]
    again = director(client, path, text="x", replaces=first)
    assert "no director message" in again["error"]  # a corrected message is corrected once
    agents = director(client, path, text="x", replaces=answer["message"]["id"])
    assert "no director message" in agents["error"]  # never an agent's words
    mine = call("annotate", shot=SHOT, marks=[BOX], replaces=fixed["message"]["id"])
    assert "no agent message" in mine["error"]  # and an agent never the director's
    change(client, path, "PATCH", thread=thread, title="Lamp")
    director(client, path, text="Warmest", replaces=fixed["message"]["id"])
    assert listed(client, path)[0]["title"] == "Lamp"  # a title of the director's stays


def test_a_correction_keeps_the_citation_of_a_changed_take(client: TestClient, path: str) -> None:
    """The take has another file now, or is gone: the words can still be corrected, and only the
    citation as it was is accepted."""
    cite = {"take": f"{SHOT}/v1", "time": 0.5, "end": 0.6, "until": 0.65}
    note = director(client, path, parts=["Warm ", {"cite": 1}], cites=[cite])
    old = {
        k: v for k, v in note["message"]["cites"][0].items() if k not in ("n", "shot", "duration")
    }
    take = next(Path(path).rglob("v1.yaml"))
    text = take.read_text()
    output = next(line for line in text.splitlines() if line.startswith("output"))
    take.write_text(text.replace(output, "output: https://example.com/new.mp4"))
    refused = director(client, path, text="[1]", parts=[{"cite": 1}], cites=[old])
    assert "another file now" in refused["error"]  # a new note must cite what is there
    fixed = director(
        client, path, parts=["Warmer ", {"cite": 1}], cites=[old], replaces=note["message"]["id"]
    )
    assert fixed["message"]["cites"] == [note["message"]["cites"][0] | {"n": 2}]
    moved = director(
        client, path, text="x", cites=[old | {"time": 0.1}], replaces=fixed["message"]["id"]
    )
    assert "another file now" in moved["error"]
    take.unlink()
    assert "error" not in director(
        client, path, text="x", cites=[old], replaces=fixed["message"]["id"]
    )


def test_a_delete_takes_no_unseen_answer(client: TestClient, call: Call, path: str) -> None:
    note = director(client, path, text="Too cold")
    seen = {"thread": note["thread"], "last": note["message"]["id"]}
    answer = call("reply", thread=note["thread"], text="Fixed.")
    assert "A new message came" in change(client, path, "DELETE", **seen)["error"]
    assert len(listed(client, path)[0]["messages"]) == 2
    seen["last"] = answer["message"]["id"]
    assert change(client, path, "DELETE", **seen) == {"thread": None}


def test_a_loop_of_corrections_is_skipped(client: TestClient, path: str) -> None:
    """It held the lock for ever, so every later write to threads waited."""
    note = director(client, path, text="One")
    thread, first = note["thread"], note["message"]["id"]
    second = director(client, path, text="Two", replaces=first)["message"]["id"]
    file = Path(path) / "threads" / f"{thread}.yaml"
    good = file.read_text()
    assert good.count(f"replaced_by: {second}") == 1
    file.write_text(good.replace(f"replaced_by: {second}", f"replaced_by: {first}"))  # itself
    assert listed(client, path) == []
    assert "no thread" in change(client, path, "PATCH", thread=thread, title="")["error"]
    row = f"- id: {second}"
    assert good.count(row) == 1
    file.write_text(good.replace(row, f"{row}\n  replaced_by: {first}"))  # each other
    assert listed(client, path) == []


def test_delete_a_message_or_a_thread(client: TestClient, call: Call, path: str) -> None:
    """COREPRODUC-897: Delete takes a message (and its older versions) or the whole thread out of
    the file for good. A citation number is never used again."""
    cite = {"take": f"{SHOT}/v1", "time": 0.5}
    note = director(client, path, parts=["One ", {"cite": 1}], cites=[cite])
    thread, first = note["thread"], note["message"]["id"]
    second = director(client, path, thread=thread, parts=["Two ", {"cite": 1}], cites=[cite])
    fixed = director(client, path, text="Two!", cites=[cite], replaces=second["message"]["id"])
    answer = call("reply", thread=thread, text="Seen.")
    assert listed(client, path)[0]["next_cite"] == 4
    done = change(client, path, "DELETE", thread=thread, message=fixed["message"]["id"])
    assert [m["id"] for m in done["thread"]["messages"]] == [first, answer["message"]["id"]]
    (row,) = listed(client, path)  # both versions of the second message are gone
    assert [m["text"] for m in row["messages"]] == ["One [1]", "Seen."]
    assert row["next_cite"] == 4 and row["title"] == "One [1]"
    assert (
        director(client, path, thread=thread, text="[1]", parts=[{"cite": 1}], cites=[cite])[
            "message"
        ]["text"]
        == "[4]"
    )
    refused = change(client, path, "DELETE", thread=thread, message=answer["message"]["id"])
    assert "no director message" in refused["error"]  # an answer goes only with its thread
    assert (
        "no director message gone"
        in change(client, path, "DELETE", thread=thread, message="gone")["error"]
    )
    change(client, path, "DELETE", thread=thread, message=first)
    assert listed(client, path)[0]["title"] == "Seen."  # the first words of the first one left
    assert change(client, path, "DELETE", thread=thread) == {"thread": None}  # with the answer
    assert listed(client, path) == [] and not (Path(path) / "threads" / f"{thread}.yaml").exists()
    assert "no thread" in change(client, path, "DELETE", thread=thread)["error"]
    lone = director(client, path, text="Alone")
    assert change(client, path, "DELETE", thread=lone["thread"], message=lone["message"]["id"]) == {
        "thread": None
    }  # no message left: the file goes too
    assert listed(client, path) == []


def test_an_old_thread_file_without_last_cite(client: TestClient, path: str) -> None:
    cite = {"take": f"{SHOT}/v1", "time": 0.5}
    thread = director(client, path, text="[1]", parts=[{"cite": 1}], cites=[cite])["thread"]
    file = Path(path) / "threads" / f"{thread}.yaml"
    file.write_text("\n".join(x for x in file.read_text().splitlines() if "last_cite" not in x))
    assert "last_cite" not in file.read_text() and listed(client, path)[0]["next_cite"] == 2
    assert (
        director(client, path, thread=thread, text="x", cites=[cite])["message"]["cites"][0]["n"]
        == 2
    )


def test_rename_a_thread(client: TestClient, path: str) -> None:
    thread = director(client, path, text="The lamp is too cold")["thread"]
    done = change(client, path, "PATCH", thread=thread, title="  Lamp\n colour ")
    assert (
        done["thread"]["title"] == "Lamp colour"
        and listed(client, path)[0]["title"] == "Lamp colour"
    )
    assert "at most 60" in change(client, path, "PATCH", thread=thread, title="x" * 61)["error"]
    assert change(client, path, "PATCH", thread=thread, title="")["thread"]["title"] == (
        "The lamp is too cold"
    )  # empty: its first words again
    assert "not a thread ID" in change(client, path, "PATCH", thread="../x", title="x")["error"]


def test_changes_while_an_agent_writes(client: TestClient, path: str) -> None:
    """Rename and Delete run while an agent posts to the same thread: one lock keeps each write."""
    note = director(client, path, text="Start")
    thread = note["thread"]
    mine = [
        director(client, path, thread=thread, text=f"Mine {n}")["message"]["id"] for n in range(6)
    ]
    p = load(path)
    v1 = engine_threads.check_cite(p, {"take": f"{SHOT}/v1", "time": 0.5}, 1)
    errors: list[Exception] = []

    def run(job: Callable[[], Any]) -> None:
        try:
            job()
        except Exception as exc:  # noqa: BLE001 - the test lists them
            errors.append(exc)

    by = {"role": "agent", "name": "Claude"}
    jobs: list[Callable[[], Any]] = [
        lambda n=n: engine_threads.post(p, by=by, thread=thread, text=f"Reply {n}", cites=[v1])
        for n in range(8)
    ]
    jobs += [lambda m=m: engine_threads.delete(path, thread, m) for m in mine]
    jobs += [lambda n=n: engine_threads.rename(path, thread, f"Title {n}") for n in range(4)]
    random.Random(2).shuffle(jobs)
    workers = [threading.Thread(target=run, args=(job,)) for job in jobs]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join()
    assert errors == []
    (row,) = listed(client, path)
    texts = sorted(m["text"] for m in row["messages"])
    assert texts == sorted(["Start", *(f"Reply {n}" for n in range(8))])
    assert row["title"].startswith("Title ") and row["next_cite"] == 9


def test_frame_draws_director_marks(client: TestClient, call: Call, path: str) -> None:
    plain = call("frame", shot=SHOT, time=0.5, marks=True)["picture"].convert("L")
    point = {"kind": "point", "x": 0.5, "y": 0.5}
    box = {"kind": "box", "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2, "label": ""}
    cites = [{"take": f"{SHOT}/v1", "time": 0.5, "until": 0.55, "mark": point}]
    cites += [{"take": f"{SHOT}/v1", "time": 0.5, "until": 0.55, "mark": box}]
    director(client, path, text="Here and here", cites=cites)
    seen = call("frame", shot=SHOT, time=0.5, marks=True)
    assert [(m["kind"], m["n"]) for m in seen["marks"]] == [("point", 1), ("box", 2)]
    drawn = seen["picture"].convert("L")
    edge = (round(0.1 * drawn.width), round(0.2 * drawn.height))
    assert drawn.getpixel(edge) > 200 and drawn.getpixel(edge) != plain.getpixel(edge)
    x, y = round(drawn.width / 2), round(drawn.height / 2)
    assert drawn.getpixel((x - 8, y - 8)) > 200  # the white number square on the point
    assert drawn.getpixel((x + 20, y)) > 200  # the ring round it
    assert (
        "kind must be box or arrow or point"
        in director(client, path, text="x", cites=[cites[0] | {"mark": {"kind": "line"}}])["error"]
    )


def test_threads_survive_pack_and_unpack(
    client: TestClient, call: Call, path: str, tmp_path: Path
) -> None:
    note = call("annotate", shot=SHOT, marks=[BOX], text="Check")
    package = tmp_path / "show.volf"
    pack(load(path), package)
    assert f"tidewatch/threads/{note['thread']}.yaml" in zipfile.ZipFile(package).namelist()
    root = unpack(package, tmp_path / "copy")
    assert listed(client, str(root)) == listed(client, path)
    assert call("frame", shot=SHOT)["marks"][0]["message"] == note["id"]


def test_threads_change_no_hash_or_stale(client: TestClient, call: Call, path: str) -> None:
    p = load(path)
    hashes = {t: d.data.get("inputs_hash") for t, d in p.of_kind("take").items()}
    stale_before = {t: stale(p, t, {}) for t in hashes}
    docs = sorted(p.docs)
    call("annotate", shot=SHOT, marks=[BOX])
    thread = director(client, path, text="A note")["thread"]
    client.patch("/olf/threads", json={"path": path, "thread": thread, "settled": True})
    after = load(path)
    assert sorted(after.docs) == docs  # load never reads threads/
    assert {t: d.data.get("inputs_hash") for t, d in after.of_kind("take").items()} == hashes
    assert {t: stale(after, t, {}) for t in hashes} == stale_before
    assert call("validate")["errors"] == 0


@pytest.mark.parametrize(
    "thread", ["../x", "th-../../../etc", "TH-000000000000", "th-000000000000/../a", 7, ""]
)
def test_a_bad_thread_id_never_reaches_a_path(client: TestClient, path: str, thread: Any) -> None:
    for body in ({"settled": True}, {"message": "m-000000000000", "hidden": True}):
        answer = client.patch("/olf/threads", json={"path": path, "thread": thread} | body)
        assert answer.status_code in (400, 422)
    if thread:
        assert "error" in director(client, path, thread=thread, text="x")
    assert not (Path(path) / "threads").exists()  # nothing was written anywhere
    assert not list(Path(path).parent.glob("*.yaml"))


def test_a_broken_thread_file_is_skipped(
    client: TestClient, call: Call, path: str, caplog: pytest.LogCaptureFixture
) -> None:
    good = director(client, path, text="A good one", cites=[{"take": f"{SHOT}/v1", "time": 0.5}])[
        "thread"
    ]
    here = Path(path) / "threads"
    broken = {
        "th-000000000001": "{",
        "th-000000000002": "[]",
        "th-000000000003": "id: th-000000000003\nmessages: abc\n",
        "th-000000000004": "id: th-999999999999\ntitle: x\ncreated: x\nsettled_at: null\nmessages: []\n",
        "th-000000000005": "a: &a [*a, *a]\n",
        "th-000000000006": "[" * 1_000,
    }
    text = (here / f"{good}.yaml").read_text()
    for name, body in broken.items():
        (here / f"{name}.yaml").write_text(body)
    # A message that the Studio cannot draw: a NaN time, a role it does not know, a bad part.
    for n, (old, new) in enumerate(
        [("time: 0.5", "time: .nan"), ("role: director", "role: boss"), ("A good one", "")], 7
    ):
        (here / f"th-00000000000{n}.yaml").write_text(
            text.replace(good, f"th-00000000000{n}").replace(old, new)
        )
    outside = Path(path).parent / "secret.yaml"
    outside.write_text(text.replace(good, "th-0000000000aa"))
    (here / "th-0000000000aa.yaml").symlink_to(outside)  # a link out of the show
    (here / "notes.yaml").write_text("not a thread")
    with caplog.at_level("WARNING"):
        assert [row["id"] for row in listed(client, path)] == [good]
        assert [row["id"] for row in call("threads")["threads"]] == [good]
    assert "skipped" in caplog.text and "A good one" not in caplog.text  # no note text in logs
    assert "no thread" in director(client, path, thread="th-000000000003", text="x")["error"]
    assert (here / "th-000000000003.yaml").read_text() == broken["th-000000000003"]
    assert "no thread" in director(client, path, thread="th-0000000000aa", text="x")["error"]
    patch = {"path": path, "thread": "th-0000000000aa", "settled": True}
    assert client.patch("/olf/threads", json=patch).status_code == 400
    assert outside.read_text() == text.replace(good, "th-0000000000aa")
    (here / "th-0000000000aa.yaml").unlink()
    here.rename(Path(path) / "threads-real")
    (Path(path) / "threads").symlink_to(Path(path) / "threads-real")
    assert client.get("/olf/threads", params={"path": path}).status_code == 400
    assert "a link" in director(client, path, text="x")["error"]


def test_a_later_message_cites_too(client: TestClient, path: str) -> None:
    """The numbers go on in a thread. The whole thread was gone after its second citation."""
    cite = {"take": f"{SHOT}/v1", "time": 0.5}
    parts = ["see ", {"cite": 1}, " ", {"cite": 2}]
    thread = director(client, path, parts=parts, cites=[cite, cite])["thread"]
    director(client, path, thread=thread, parts=parts, cites=[cite, cite])
    (row,) = listed(client, path)
    assert [m["text"] for m in row["messages"]] == ["see [1] [2]", "see [3] [4]"]


def test_the_same_send_twice_is_one_message(client: TestClient, path: str) -> None:
    """A page sends again when the answer was lost: the message's own ID stops a second copy."""
    note = {
        "text": "Warmer",
        "cites": [{"take": f"{SHOT}/v1", "time": 0.5}],
        "id": "m-0123456789ab",
    }
    first = director(client, path, **note)
    assert first["message"]["id"] == note["id"] and director(client, path, **note) == first
    reply = {"thread": first["thread"], "text": "And here", "id": "m-0123456789ac"}
    assert director(client, path, **reply) == director(client, path, **reply)
    (row,) = listed(client, path)
    assert [m["text"] for m in row["messages"]] == ["Warmer", "And here"]
    assert "12 hex" in director(client, path, text="x", id="../x")["error"]


def test_any_text_is_read_back(client: TestClient, call: Call, path: str) -> None:
    """A message that YAML reads in another way must not take its thread out of the list."""
    rng = random.Random(1)
    signs = " :-?,[]{}#&*!|>'\"%@`~=\n\\ab1.é😀\u2028\ufeff\xa0"
    texts = [": x", "?", "a: b", "null", "1.0", "- a", "'", *("\n".join("ab"), "x\x85y")]
    texts += ["x" + "".join(rng.choices(signs, k=5)) + "x" for _ in range(20)]
    texts += [rng.choice(":?") + "".join(rng.choices(signs, k=4)) + "x" for _ in range(20)]
    # A long answer with paths of Windows: it was refused, and so it was lost.
    texts += [("x" * n + '- `C:\\film\\a.png` is "warm"\n' * 200)[:3990] for n in range(9, 60, 8)]
    note = call("annotate", shot=SHOT, marks=[BOX | {"label": ": x"}], text=": x", agent=":")
    for text in texts:
        assert "error" not in director(client, path, thread=note["thread"], text=text), text
    (row,) = listed(client, path)
    assert [m["text"] for m in row["messages"][1:]] == [t.replace("\x85", "") for t in texts]
    assert row["messages"][0]["cites"][0]["mark"]["label"] == ": x"


def test_an_agent_gets_the_newest_messages(client: TestClient, call: Call, path: str) -> None:
    thread = director(client, path, text="0")["thread"]
    for n in range(1, 22):
        director(client, path, thread=thread, text=str(n))
    (row,) = call("threads")["threads"]
    assert [row["messages"][0]["text"], len(row["messages"]), row["older_messages"]] == ["2", 20, 2]
    assert "parts" not in row["messages"][0]
    (row,) = call("threads", thread=thread)["threads"]
    assert len(row["messages"]) == 22 and "older_messages" not in row
    assert "no thread" in call("threads", thread="th-000000000000")["error"]
    for n in range(20):
        director(client, path, text=str(n))
    answer = call("threads")
    assert (len(answer["threads"]), answer["older_threads"]) == (20, 1)


def test_a_file_that_does_not_say_its_length(
    client: TestClient, call: Call, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine_marks, "_frames", lambda *_: ([0.0], 0.0, 0.0))
    assert call("annotate", shot=SHOT, marks=[BOX])["duration"] is None
    assert len(listed(client, path)) == 1


def test_limits(client: TestClient, call: Call, path: str, monkeypatch: pytest.MonkeyPatch) -> None:
    assert "at most 4000" in director(client, path, text="x" * 4001)["error"]
    assert "needs text, a citation or a file" in director(client, path, text=" \n ")["error"]
    cite = {"take": f"{SHOT}/v1", "time": 0.5}
    assert "at most 20" in director(client, path, text="x", cites=[cite] * 21)["error"]
    assert "each part" in director(client, path, parts=[{"cite": 2}], cites=[cite])["error"]
    assert "each part" in director(client, path, parts=[{"cite": True}], cites=[cite])["error"]
    assert "at most 100" in director(client, path, parts=["x"] * 101)["error"]
    assert (
        "at most 40" in call("reply", thread="th-000000000000", text="x", agent="x" * 41)["error"]
    )
    small = cite | {"size": [0.4, 0.4]}
    assert "in pixels" in director(client, path, text="x", cites=[small])["error"]
    thread = director(client, path, text="one")["thread"]
    assert "your own name" in call("reply", thread=thread, text="x", agent=" Director")["error"]
    before = (Path(path) / "threads" / f"{thread}.yaml").read_bytes()
    with monkeypatch.context() as patch:
        patch.setattr(engine_threads, "MAX_BYTES", 1000)
        assert "is full" in director(client, path, thread=thread, text="x" * 1000)["error"]
    assert [f.read_bytes() for f in (Path(path) / "threads").iterdir()] == [before]
    monkeypatch.setattr(engine_threads, "MAX_MESSAGES", 2)
    call("reply", thread=thread, text="two")
    assert "start a new thread" in call("reply", thread=thread, text="three")["error"]
    monkeypatch.setattr(engine_threads, "MAX_THREADS", 1)
    assert "answer in one of them" in director(client, path, text="another")["error"]
    assert "start a new thread" in director(client, path, thread=thread, text="x")["error"]


@pytest.mark.parametrize(
    ("arguments", "reason"),
    [
        ({"shot": "e09/s01/sh010"}, "no such shot"),
        ({}, "Give a shot"),
        ({"shot": SHOT, "take": "v9"}, "no such take"),
        ({"shot": SHOT, "time": 99}, "after the end"),
        ({"shot": SHOT, "time": -1}, "0 or more"),
        ({"shot": SHOT, "time": "1"}, "number of seconds"),
        ({"shot": SHOT, "time": 1, "end": 1}, "must be after time"),
        ({"shot": SHOT, "episode": "e02"}, "not both"),
        ({"shot": SHOT, "marks": []}, "at least one"),
        ({"shot": SHOT, "marks": [BOX] * 21}, "at most 20"),
        ({"shot": SHOT, "marks": ["box"]}, "kind must be box or arrow"),
        ({"shot": SHOT, "marks": [BOX | {"kind": "point"}]}, "kind must be box or arrow"),
        ({"shot": SHOT, "marks": [BOX | {"x": 320}]}, "not pixels"),
        ({"shot": SHOT, "marks": [BOX | {"w": True}]}, "not pixels"),
        ({"shot": SHOT, "marks": [BOX | {"w": 0.9}]}, "inside the picture"),
        ({"shot": SHOT, "marks": [BOX | {"label": " "}]}, "short label"),
        ({"shot": SHOT, "marks": [BOX | {"label": "x" * 61}]}, "at most 60"),
        ({"shot": SHOT, "marks": [ARROW | {"x2": 0.1, "y2": 0.9}]}, "have a length"),
        ({"shot": SHOT, "marks": [BOX | {"kind": ["box"]}]}, "kind must be box or arrow"),
        ({"shot": SHOT, "time": 10**400}, "number of seconds"),
        ({"shot": "e02/\ud83d"}, "no such shot"),
        ({"shot": SHOT, "replaces": "\ud83d"}, "no message"),
        ({"shot": SHOT, "thread": "../../x"}, "not a thread ID"),
        ({"shot": SHOT, "thread": "th-000000000000"}, "no thread"),
        ({"shot": SHOT, "text": "x" * 4001}, "at most 4000"),
    ],
)
def test_a_wrong_call_says_why_and_writes_nothing(
    client: TestClient, call: Call, path: str, arguments: dict[str, Any], reason: str
) -> None:
    assert reason in call("annotate", **{"marks": [BOX]} | arguments)["error"]
    assert listed(client, path) == []


def grey(path: Path, frames: int = 24, *more: str) -> Path:
    """A 24 fps clip in which each frame has its own grey, so a frame too early or late shows."""
    source = f"nullsrc=s=64x36:r=24:d={frames / 24},geq=lum='16+N*8':cb=128:cr=128"
    command = [FFMPEG, "-v", "error", "-f", "lavfi", "-i", source, *more, "-crf", "1", str(path)]
    subprocess.run(command, check=True)
    return path


def shown(clip: Path, second: float) -> int:
    """The number of the frame that an agent gets at ``second``, read from its grey."""
    starts, _, begin = engine_marks._frames(clip, "t")
    start = starts[engine_marks._on_screen(starts, second)] - begin
    at = {"take": "t", "kind": "video", "path": clip, "time": second, "seek": start}
    return round(engine_marks._picture(at).getpixel((32, 18))[0] / 255 * 219 / 8)


def test_the_frame_is_the_one_on_screen(tmp_path: Path) -> None:
    clip = grey(tmp_path / "even.mp4")
    assert [shown(clip, n / 24) for n in range(24)] == list(range(24))
    assert shown(clip, 0.999) == 23


def test_a_held_frame_and_sound_after_the_picture(tmp_path: Path) -> None:
    """A phone or screen recording holds frames, and sound can go on after the last picture."""
    late = ["-vf", "setpts='if(gte(N,12),PTS+1/TB,PTS)'", "-fps_mode", "vfr"]
    held = grey(tmp_path / "held.mp4", 24, *late)
    assert [shown(held, second) for second in (0.4, 0.5, 1.2, 1.49, 1.51)] == [9, 11, 11, 11, 12]
    sound = ["-f", "lavfi", "-i", "sine=d=4"]
    long = grey(tmp_path / "long.mp4", 24, *sound)
    starts, length, _ = engine_marks._frames(long, "t")
    assert len(starts) == 24 and length > 3.9
    assert shown(long, 3.8) == 23


def test_a_file_that_starts_late_keeps_its_times(tmp_path: Path) -> None:
    """A browser does not move a file with a late start to 0 (measured in Chromium): it shows the
    first frame until the second one starts, and the marks must be on the frame that it shows."""
    late = grey(tmp_path / "late.webm", 24, "-output_ts_offset", "0.5")
    starts, _, begin = engine_marks._frames(late, "t")
    assert begin == pytest.approx(0.5) and starts[1] == pytest.approx(0.542, abs=0.001)
    assert [shown(late, second) for second in (0, 0.4, 0.51, 0.55, 1)] == [0, 0, 0, 1, 12]


def test_a_frame_lists_its_newest_marks(call: Call) -> None:
    thread = call("annotate", shot=SHOT, marks=[BOX] * 20)["thread"]
    for _ in range(3):
        call("annotate", shot=SHOT, marks=[BOX] * 20, thread=thread)
    seen = call("frame", shot=SHOT)
    assert (len(seen["marks"]), seen["marks"][-1]["n"], seen["older_marks"]) == (60, 80, 20)


def test_a_note_on_a_shot_with_no_take(client: TestClient, call: Call, path: str) -> None:
    """COREPRODUC-1012: the thread names its shot, because there is no picture to cite."""
    empty = "e02/s03/sh015"
    note = director(client, path, text="Start on her hands", episode="e02", shot=empty)
    (row,) = listed(client, path)
    assert (row["shot"], row["episode"], row["waiting"]) == (empty, "e02", True)
    assert row["messages"][0]["cites"] == []
    (seen,) = call("threads")["threads"]
    assert seen["shot"] == empty  # what an agent outside the threads reads
    # The field is only for a new thread: an answer never moves it.
    director(client, path, thread=note["thread"], text="And slower", shot=SHOT)
    assert listed(client, path)[0]["shot"] == empty
    for wrong in ("e02/s03/sh999", "../../x", "x" * 300):
        assert "error" in director(client, path, text="Lost", shot=wrong)
    assert len(listed(client, path)) == 1
    # A thread with a citation has no such field, as before.
    cite = {"take": f"{SHOT}/v1", "time": 0.5}
    director(client, path, parts=["Look"], cites=[cite], episode="e02")
    assert all("shot" not in t for t in listed(client, path) if t["id"] != note["thread"])


def test_the_shot_of_a_thread_moves_with_the_show(
    client: TestClient, path: str, tmp_path: Path
) -> None:
    note = director(client, path, text="Start on her hands", shot=SHOT)
    package = tmp_path / "show.volf"
    pack(load(path), package)
    (row,) = listed(client, str(unpack(package, tmp_path / "copy")))
    assert (row["id"], row["shot"]) == (note["thread"], SHOT)
    file = Path(path) / "threads" / f"{note['thread']}.yaml"
    file.write_text(file.read_text().replace(f"shot: {SHOT}", "shot: 5"))
    assert listed(client, path) == []  # a wrong type skips the thread, as for each other field

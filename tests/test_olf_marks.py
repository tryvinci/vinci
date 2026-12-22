"""Agent marks on a frame of a take (vinci_olf.marks): the MCP tools and the /olf/marks routes."""

from __future__ import annotations

import base64
import io
import json
import math
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from vinci_daemon.app import create_app
from vinci_media.ops import FFMPEG
from vinci_olf import marks as engine_marks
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
def path(client: TestClient) -> str:
    """The sample show with one keyframe and one video take of ``SHOT``."""
    show = str(client.post("/olf/sample").json()["path"])
    for kind in ("keyframe", "video"):
        body = {"path": show, "shot": SHOT, "kind": kind}
        assert client.post("/olf/render", json=body).status_code == 200
    return show


@pytest.fixture
def call(client: TestClient, path: str) -> Call:
    """Call a tool over ``POST /mcp``: its JSON (with ``picture`` when it sent one), or an error."""

    def run(name: str, **arguments: Any) -> dict[str, Any]:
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


def test_an_agent_looks_marks_and_the_studio_reads_it(
    client: TestClient, call: Call, path: str
) -> None:
    before = {f: f.read_bytes() for f in Path(path).rglob("*") if f.is_file()}
    seen = call("frame", shot=SHOT, time=0.5)
    assert (seen["take"], seen["kind"], seen["marks"]) == (f"{SHOT}/v1", "video", [])
    assert max(seen["picture"].size) <= 1280

    note = call("annotate", shot=SHOT, time=0.5, marks=[BOX, ARROW], text="Look", agent="Claude")
    assert [m["n"] for m in note["marks"]] == [1, 2] and note["by"] == "Claude"
    grey = note["picture"].convert("L")
    top = (round(0.5 * grey.width), round(0.25 * grey.height))
    assert grey.getpixel(top) > 200  # the white line of the box, on its place

    rows = client.get("/olf/marks", params={"path": path}).json()["notes"]
    assert [row["id"] for row in rows] == [note["id"]] and rows[0]["output"].startswith("asset/")
    assert [m["n"] for m in call("frame", shot=SHOT, time=0.5)["marks"]] == [1, 2]
    assert call("frame", shot=SHOT, time=1.5)["marks"] == []  # another frame
    # The marks are review talk: no show file changed, so no hash, state or price did.
    assert {f: f.read_bytes() for f in Path(path).rglob("*") if f.is_file()} == before


def test_numbers_go_on_per_shot_and_a_note_can_be_corrected(call: Call) -> None:
    first = call("annotate", shot=SHOT, marks=[BOX])
    second = call("annotate", take="kf1", shot=SHOT, marks=[ARROW])
    assert (first["marks"][0]["n"], second["marks"][0]["n"]) == (1, 2)
    assert (second["kind"], second["time"], second["duration"]) == ("keyframe", 0, None)
    fixed = call("annotate", take=f"{SHOT}/kf1", marks=[BOX], replaces=second["id"])
    assert fixed["marks"][0]["n"] == 2
    assert [m["note"] for m in call("frame", take=f"{SHOT}/kf1")["marks"]] == [fixed["id"]]
    assert "no note" in call("annotate", shot=SHOT, marks=[BOX], replaces="gone")["error"]


def test_hide_keeps_the_note(client: TestClient, call: Call, path: str) -> None:
    note = call("annotate", shot=SHOT, marks=[BOX])
    body = {"path": path, "note": note["id"], "hidden": True}
    assert client.patch("/olf/marks", json=body).json()["hidden"] is True
    assert client.get("/olf/marks", params={"path": path}).json()["notes"][0]["hidden"] is True
    assert call("frame", shot=SHOT)["marks"] == []
    missing = client.patch("/olf/marks", json=body | {"note": "gone"})
    assert missing.status_code == 400 and "no note gone" in missing.json()["detail"]
    assert client.get("/olf/marks", params={"path": path + "-other"}).json() == {"notes": []}


def test_a_time_in_the_cut_names_its_take(client: TestClient, call: Call, path: str) -> None:
    assert "error" in call("frame", episode="e02", time=900)
    client.patch("/olf/take", json={"path": path, "take": f"{SHOT}/v1", "status": "approved"})
    cut = client.patch("/olf/cut", json={"path": path, "episode": "e02", "use_approved": True})
    assert cut.status_code == 200
    trim = {"path": path, "episode": "e02", "clip": 0, "fields": {"in": "1s", "out": "2s"}}
    assert client.patch("/olf/cut", json=trim).status_code == 200
    seen = call("frame", episode="e02", time=0.5)
    assert (seen["take"], seen["time"]) == (f"{SHOT}/v1", 1.5)  # the trim counts
    note = call("annotate", episode="e02", time=0.5, end=0.75, marks=[BOX])
    assert (note["time"], note["end"]) == (1.5, 1.75)
    over = call("annotate", episode="e02", time=0.5, end=1.5, marks=[BOX])
    assert "one note per shot" in over["error"]


def test_marks_leave_with_their_picture(call: Call, path: str) -> None:
    """A take ID can get a new file (a delete, then a render): the old marks do not move to it."""
    call("annotate", shot=SHOT, marks=[BOX])
    take = next(Path(path).rglob("v1.yaml"))
    rows = (take.parent / "kf1.yaml").read_text().splitlines()
    kf = next(line for line in rows if line.startswith("output"))
    lines = take.read_text().splitlines()
    take.write_text("\n".join(kf if line.startswith("output") else line for line in lines))
    assert call("frame", take=f"{SHOT}/v1").get("marks", []) == []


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
        ({"shot": SHOT, "marks": [BOX | {"x": 320}]}, "not pixels"),
        ({"shot": SHOT, "marks": [BOX | {"w": True}]}, "not pixels"),
        ({"shot": SHOT, "marks": [BOX | {"w": 0.9}]}, "inside the picture"),
        ({"shot": SHOT, "marks": [BOX | {"label": " "}]}, "short label"),
        ({"shot": SHOT, "marks": [BOX | {"label": "x" * 61}]}, "at most 60"),
        ({"shot": SHOT, "marks": [ARROW | {"x2": 0.1, "y2": 0.9}]}, "have a length"),
        ({"shot": SHOT, "marks": [BOX | {"kind": ["box"]}]}, "kind must be box or arrow"),
        ({"shot": SHOT, "time": 10**400}, "number of seconds"),
        ({"shot": "e02/\ud83d"}, "no such shot"),
        ({"shot": SHOT, "replaces": "\ud83d"}, "no note"),
    ],
)
def test_a_wrong_call_says_why_and_writes_nothing(
    client: TestClient, call: Call, path: str, arguments: dict[str, Any], reason: str
) -> None:
    assert reason in call("annotate", **{"marks": [BOX]} | arguments)["error"]
    assert client.get("/olf/marks", params={"path": path}).json() == {"notes": []}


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
    for _ in range(4):
        call("annotate", shot=SHOT, marks=[BOX] * 20)
    seen = call("frame", shot=SHOT)
    assert (len(seen["marks"]), seen["marks"][-1]["n"], seen["older_marks"]) == (60, 80, 20)


def test_a_damaged_store_does_not_stop_the_page(client: TestClient, call: Call, path: str) -> None:
    home = client.app.state.engine.config.home  # type: ignore[attr-defined]
    store = engine_marks._store(home, path)
    store.parent.mkdir()
    for text in ("{", "[]", '{"notes": [1, {}]}', '{"notes": "abc"}', "[" * 100_000):
        store.write_text(text)
        assert client.get("/olf/marks", params={"path": path}).json() == {"notes": []}
    store.unlink()
    note = call("annotate", shot=SHOT, marks=[BOX])
    good = json.loads(store.read_text())["notes"][0]
    gone = {key: value for key, value in good.items() if key != "size"}  # the Studio needs it
    mark = {key: value for key, value in good["marks"][0].items() if key != "n"}
    wrong = [
        {"marks": None},
        {"marks": [mark]},
        {"time": "1"},
        {"until": math.nan},
        {"by": "\ud83d"},
    ]
    # A length that is not a number took the whole Studio page down (review of #895).
    wrong += [{"duration": bad} for bad in ("abc", True, 0, -3)] + [{"kind": "audio"}]
    store.write_text(json.dumps({"notes": [gone, *(good | row for row in wrong), good]}))
    rows = client.get("/olf/marks", params={"path": path}).json()["notes"]
    assert [row["id"] for row in rows] == [note["id"]]
    store.unlink()
    assert call("frame", shot=SHOT)["marks"] == []
    assert client.get("/olf/marks", params={"path": "~nouser/x"}).status_code == 400
    # A store that does not open is an error with a reason, so a new note never replaces it.
    store.mkdir()
    assert client.get("/olf/marks", params={"path": path}).status_code == 400
    assert "cannot open the agent notes" in call("annotate", shot=SHOT, marks=[BOX])["error"]
    body = {"path": path, "note": "\ud83d", "hidden": True}
    data = json.dumps(body)  # half an emoji, as an escape
    assert client.patch("/olf/marks", content=data, headers=JSON).status_code == 400
    store.rmdir()
    assert client.patch("/olf/marks", content=data, headers=JSON).status_code == 400

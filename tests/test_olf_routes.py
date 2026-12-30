"""Daemon /olf routes for the Studio Shows page: open the sample, render, review, select, serve."""

from __future__ import annotations

import contextlib
import json
import re
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from vinci_daemon import olf_routes
from vinci_daemon.app import create_app
from vinci_olf import load
from vinci_olf.edit import set_cut
from vinci_protocol.models import ErrorCode, JobState, JobStatus, VinciError
from vinci_provider_sdk.mock import MockProvider
from vinci_runtime.engine import Engine

SHOT = "e02/s03/sh014"
SAMPLE = Path(__file__).resolve().parents[1] / "packages/olf/conformance/tidewatch"


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("VINCI_ALLOW_LIVE_SPEND", raising=False)
    engine = Engine(tmp_path / "home")
    engine.init_home(demo=True)
    return TestClient(create_app(engine))


def test_routes_are_listed_for_the_studio(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    for path in (
        "/olf/sample",
        "/olf/project",
        "/olf/shot",
        "/olf/render",
        "/olf/retake",
        "/olf/batch",
        "/olf/take",
        "/olf/threads",
        "/olf/activity",
        "/olf/select",
        "/olf/file",
        "/olf/camerawork",
        "/olf/previs",
        "/olf/shows",
        "/olf/import",
        "/olf/scene",
        "/olf/scene/build",
        "/olf/scene/paste",
        "/olf/scene/room",
        "/olf/scene/use",
        "/olf/view",
    ):
        assert path in paths  # the Studio feature-detects the Shows page with /olf/project


def test_the_open_screen_lists_the_shows(client: TestClient) -> None:
    """``GET /olf/shows``: each show in ``$VINCI_HOME/shows`` with its title, newest first."""
    assert client.get("/olf/shows").json() == {"shows": []}
    sample = client.post("/olf/sample").json()["path"]
    made = client.post("/olf/new", json={"title": "Night Ferry"}).json()["path"]
    rows = client.get("/olf/shows").json()["shows"]
    assert {(row["path"], row["title"]) for row in rows} == {
        (sample, "Tidewatch"),
        (made, "Night Ferry"),
    }
    assert [row["updated_at"] for row in rows] == sorted(
        (r["updated_at"] for r in rows), reverse=True
    )
    # The card facts of each show (one card at every level): counts, a still, a step per episode.
    tide = next(row for row in rows if row["path"] == sample)
    assert (tide["seasons"], tide["episodes"], tide["shots"]) == (1, 1, 3)
    assert tide["still"] is None and tide["steps"] == ["empty"]  # no picture yet
    blank = next(row for row in rows if row["path"] == made)
    assert (blank["episodes"], blank["shots"], blank["steps"]) == (0, 0, [])


def _small(path: str) -> None:
    """Small pictures from now on: a video renders much faster."""
    manifest = Path(path) / "project.yaml"
    manifest.write_text(manifest.read_text().replace("1920x1080", "640x360"))


def test_shows_flow(client: TestClient) -> None:
    if not shutil.which("ffmpeg"):
        pytest.skip("the mock video model runs ffmpeg")
    path = client.post("/olf/sample").json()["path"]
    assert client.post("/olf/sample").json()["path"] == path  # copied once
    _small(path)
    show = client.get("/olf/project", params={"path": path}).json()
    assert show["issues"] == [] and show["takes"] == {} and SHOT in show["shots"]
    detail = client.get("/olf/shot", params={"path": path, "shot": SHOT}).json()
    assert (
        detail["plans"]["video"]["total"] == 0
        and detail["references"][0]["file"] == "bible/characters/mira/sheet.png"
    )
    assert detail["plans"]["audio"]["plan"][0]["model"] == "mock:wav:v1"  # the dialogue price
    done = client.post("/olf/render", json={"path": path, "shot": SHOT}).json()
    assert done["takes"] == [f"{SHOT}/kf1", f"{SHOT}/v1"]
    why = client.get("/olf/stale", params={"path": path, "take": f"{SHOT}/kf1"}).json()
    assert (why["stale"], why["known"], why["changes"]) == (False, True, [])
    # The show's card reads the files again after a take and after an approval.
    assert client.get("/olf/shows").json()["shows"][0]["steps"] == ["unapproved"]
    body = {"path": path, "take": f"{SHOT}/kf1"}
    assert client.patch("/olf/take", json=body | {"status": "approved"}).status_code == 200
    assert client.get("/olf/shows").json()["shows"][0]["still"].startswith(f"takes/{SHOT}/kf1")
    assert client.patch("/olf/take", json=body | {"status": "rejected"}).status_code == 200
    assert client.get("/olf/shows").json()["shows"][0]["still"] is None
    assert client.patch("/olf/take", json=body | {"status": "draft"}).status_code == 200
    # With no approved picture the card has the newest one (COREPRODUC-1041).
    assert client.get("/olf/shows").json()["shows"][0]["still"].startswith(f"takes/{SHOT}/kf1")
    kept = client.post("/olf/keep", json={"path": path, "take": f"{SHOT}/kf1"}).json()
    assert kept["kept"] is False  # a fresh take has nothing to keep
    speech = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "audio"})
    assert speech.json()["takes"] == [f"{SHOT}/a1"]
    batch = {"path": path, "episode": "e02", "mode": "stale", "dry_run": True}
    assert client.post("/olf/batch", json=batch).json()["jobs"] == []  # every take is fresh
    review = {"path": path, "take": f"{SHOT}/v1", "status": "approved"}
    assert client.patch("/olf/take", json=review).json()["status"] == "approved"
    pick = {"path": path, "shot": SHOT, "choices": {"keyframe": "kf1", "video": "v1"}}
    assert client.patch("/olf/select", json=pick).json() == {
        "select": {"keyframe": "kf1", "video": "v1"}
    }
    show = client.get("/olf/project", params={"path": path}).json()
    assert show["shots"][SHOT]["select"] == {"keyframe": "kf1", "video": "v1"}
    assert {k: (v["status"], v["stale"]) for k, v in show["takes"].items()} == {
        f"{SHOT}/a1": ("draft", False),
        f"{SHOT}/kf1": ("draft", False),
        f"{SHOT}/v1": ("approved", False),
    }
    voice = client.get(
        "/olf/file", params={"path": path, "rel": show["takes"][f"{SHOT}/a1"]["file"]}
    )
    assert voice.status_code == 200 and voice.headers["content-type"] in (
        "audio/wav",
        "audio/x-wav",
    )
    media = client.get(
        "/olf/file", params={"path": path, "rel": show["takes"][f"{SHOT}/v1"]["file"]}
    )
    assert media.status_code == 200 and media.headers["content-type"] == "video/mp4"
    cut = client.patch(
        "/olf/cut", json={"path": path, "episode": "e02", "use_approved": True}
    ).json()
    assert [clip["take"] for clip in cut["clips"]] == [f"{SHOT}/v1"]  # the approved video
    faded = client.patch(
        "/olf/cut", json={"path": path, "episode": "e02", "clip": 0, "fields": {"out": 3}}
    )
    assert faded.json()["duration"] == 3.0
    # A color grade, and a second change made on the cut from before it (COREPRODUC-904).
    change = {"path": path, "episode": "e02", "clip": 0, "revision": faded.json()["revision"]}
    graded = client.patch("/olf/cut", json=change | {"fields": {"grade": {"warmth": 20}}}).json()
    assert graded["clips"][0]["grade"] == {"warmth": 20} and graded["notes"] == []
    late = client.patch("/olf/cut", json=change | {"fields": {"out": 2}})
    assert (
        late.status_code == 409 and "The cut changed after you opened it" in late.json()["detail"]
    )
    bad = client.patch(
        "/olf/cut", json=change | {"revision": None, "fields": {"grade": {"warmth": 1.5}}}
    )
    assert bad.status_code == 400 and "whole number" in bad.json()["detail"]
    assert (
        client.get("/olf/cut", params={"path": path, "episode": "e02"}).json()["clips"]
        == (graded["clips"])
    )
    done = client.post(
        "/olf/export", json={"path": path, "episode": "e02", "aspects": ["16:9"]}
    ).json()
    assert done["files"] == ["exports/e02/e02.srt", "exports/e02/e02-16x9.mp4"]
    wide = client.get("/olf/file", params={"path": path, "rel": done["files"][1]})
    assert wide.status_code == 200 and wide.headers["content-type"] == "video/mp4"
    assert wide.headers["cache-control"] == "no-cache"  # the next export has the same address
    words = client.get("/olf/file", params={"path": path, "rel": done["files"][0]})
    assert words.status_code == 200 and words.text.startswith("1\n00:00:")  # to save the subtitles
    (Path(path) / "notes.srt").write_text(words.text)
    away = client.get("/olf/file", params={"path": path, "rel": "notes.srt"})
    assert away.status_code == 404  # such a file is no media of the show

    # The cut lists the files of its last export, and Approve of the director puts a take in the cut
    # too (COREPRODUC-1022). A keyframe changes nothing here: the shot has an approved video.
    def cut_now() -> dict[str, Any]:
        view: dict[str, Any] = client.get(
            "/olf/cut", params={"path": path, "episode": "e02"}
        ).json()
        return view

    before = cut_now()
    assert [(row["file"], row["old"]) for row in before["exports"]] == [
        ("exports/e02/e02-16x9.mp4", False),
        ("exports/e02/e02.srt", False),
    ]
    approve = body | {"status": "approved", "cut": True}
    assert client.patch("/olf/take", json=approve).json()["cut"] == {"notes": [], "error": ""}
    assert cut_now()["revision"] == before["revision"]
    voice_ok = client.patch("/olf/take", json=approve | {"take": f"{SHOT}/a1"}).json()
    assert voice_ok["status"] == "approved" and voice_ok["cut"]["error"] == ""
    after = cut_now()
    assert after["clips"][0]["audio"] == "separate" and after["exports"][0]["old"] is True
    # A cut that cannot be written keeps the approval, and the answer says why.
    episode = Path(path) / "episodes/e02/episode.yaml"
    text = episode.read_text().replace(f"take: {SHOT}/v1", f"take: {SHOT}/v9")
    episode.write_text(text.replace(", audio: separate", ""))
    assert client.patch("/olf/take", json=approve | {"status": "draft"}).json().get("cut") is None
    other = client.patch("/olf/take", json=approve | {"take": f"{SHOT}/a1"}).json()
    assert other["status"] == "approved" and "v9 is missing" in other["cut"]["error"]
    # Words between the clips: the same, and they stay (it was HTTP 500 after the approval).
    episode.write_text(text.replace("cut:\n", "cut:\n  - TODO the storm\n"))
    voice = client.patch("/olf/take", json=approve | {"take": f"{SHOT}/a1"}).json()
    assert voice["status"] == "approved" and "is no clip: 'TODO the storm'" in voice["cut"]["error"]
    assert "TODO the storm" in episode.read_text()
    lost = client.get("/olf/cut", params={"path": path, "episode": "e02"})
    assert lost.status_code == 400 and "row 1 of the cut in" in lost.json()["detail"]
    assert client.get("/olf/project", params={"path": path}).status_code == 200
    assert client.get("/olf/threads", params={"path": path}).status_code == 200


def test_errors_are_plain(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    path = client.post("/olf/sample").json()["path"]
    assert client.get("/olf/project", params={"path": "/no/such/show"}).status_code == 404
    assert (
        client.get("/olf/file", params={"path": path, "rel": "../../escape.png"}).status_code == 400
    )
    assert client.get("/olf/file", params={"path": path, "rel": "project.yaml"}).status_code == 404
    # A picture outside a show stays private, and one inside loads without the rest of the show.
    plain = Path(path).parent / "plain"
    plain.mkdir()
    for home in (plain, Path(path)):
        (home / "still.png").write_bytes(b"png")
    assert client.get("/olf/file", params={"path": plain, "rel": "still.png"}).status_code == 404
    with monkeypatch.context() as patch:
        patch.setattr("vinci_daemon.olf_routes.load", None)
        assert client.get("/olf/file", params={"path": path, "rel": "still.png"}).content == b"png"
    bad = client.patch(
        "/olf/take", json={"path": path, "take": f"{SHOT}/kf9", "status": "approved"}
    )
    assert bad.status_code == 400 and "no such take" in bad.json()["detail"]
    music = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "music"})
    assert music.status_code == 400 and "kind must be keyframe, video" in music.json()["detail"]
    # A wrong shape in a show file is an issue on the page, never a 500 (PR-Agent on #517).
    episode = Path(path) / "episodes/e02/episode.yaml"
    episode.write_text(episode.read_text().replace("forms: { char/mira: winter }", "forms: winter"))
    broken = client.get("/olf/project", params={"path": path})
    assert broken.status_code == 200 and broken.json()["shots"][SHOT]["error"]
    client.app.state.engine._journal = object()  # durable mode: renders must not skip the journal
    blocked = client.post("/olf/render", json={"path": path, "shot": SHOT})
    assert blocked.status_code == 409 and "VINCI_DURABLE_JOURNAL=off" in blocked.json()["detail"]
    batch = {"path": path, "episode": "e02", "mode": "stale"}
    assert client.post("/olf/batch", json=batch).status_code == 409
    client.app.state.engine._journal = None
    wrong = client.post("/olf/batch", json=batch | {"mode": "all"})
    assert (
        wrong.status_code == 400 and "mode must be one of stale, animate" in wrong.json()["detail"]
    )


def test_a_replaced_picture_does_not_break_the_one_that_loads(client: TestClient) -> None:
    """COREPRODUC-917: a request that has the old sheet open gets the whole old sheet."""
    import base64
    import io

    from PIL import Image

    root = Path(client.post("/olf/sample").json()["path"])
    sheet = root / "bible/characters/mira/sheet.png"
    old, data = sheet.read_bytes(), io.BytesIO()
    Image.effect_noise((900, 900), 80).save(data, "PNG")  # larger than the old one
    body = {"path": str(root), "entry": "char/mira"}
    with sheet.open("rb") as loading:  # as GET /olf/file holds it while it sends
        head = loading.read(100)
        sent = client.post(
            "/olf/sheet", json=body | {"data": base64.b64encode(data.getvalue()).decode()}
        )
        assert sent.status_code == 200, sent.text
        assert head + loading.read() == old
    with Image.open(sheet) as now:
        assert now.size == (900, 900)
    before = sheet.read_bytes()
    from vinci_olf.project import swapped

    with pytest.raises(OSError), swapped(sheet) as draft:
        draft.write_bytes(b"half")
        raise OSError("disk full")
    assert sheet.read_bytes() == before
    assert not list(sheet.parent.glob(".*"))  # no draft stays


def test_mcp_olf_tools(client: TestClient) -> None:
    path = client.post("/olf/sample").json()["path"]

    def call(name: str, **arguments: Any) -> dict[str, Any]:
        params = {"name": name, "arguments": arguments}
        rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params}
        result = client.post("/mcp", json=rpc).json()["result"]
        text = result["content"][0]["text"]
        return {"message": text} if result.get("isError") else json.loads(text)

    listed = client.post("/mcp", json={"jsonrpc": "2.0", "id": 0, "method": "tools/list"}).json()
    names = {tool["name"] for tool in listed["result"]["tools"]}
    assert {
        "vinci.olf_validate",
        "vinci.olf_resolve",
        "vinci.olf_status",
        "vinci.olf_render",
    } <= names
    assert call("vinci.olf_validate", path=path)["ok"] is True
    assert call("vinci.olf_resolve", path=path, shot=SHOT)["hashes"]["audio"].startswith("sha256:")
    plan = call("vinci.olf_render", path=path, shot=SHOT, kind="audio", dry_run=True)
    assert plan["plan"][0]["model"] == "mock:wav:v1" and plan["takes"] == []
    done = call("vinci.olf_render", path=path, shot=SHOT, kind="keyframe", count=2)
    assert done["takes"] == [f"{SHOT}/kf1", f"{SHOT}/kf2"]  # $0 in demo mode: no max_cost needed
    status = call("vinci.olf_status", path=path, prefix=SHOT)
    assert status["count"] == 2 and {take["stale"] for take in status["takes"]} == {False}
    assert "no such shot" in call("vinci.olf_resolve", path=path, shot="e02/s03/sh999")["message"]


def test_mcp_olf_render_spends_only_within_max_cost(monkeypatch: pytest.MonkeyPatch) -> None:
    import vinci_olf.render
    from vinci_mcp import olf_tools
    from vinci_olf import OlfError

    runs: list[bool] = []
    bounds: list[Any] = []
    price = {"total": 0.42, "unpriced": []}

    def fake(p: Any, shot: str, *, dry_run: bool = False, yes: bool = False, **kw: Any) -> Any:
        if not dry_run:
            runs.append(yes)
            bounds.append(kw.get("max_total"))
        return price | {"plan": [], "takes": [] if dry_run else [f"{shot}/v1"]}

    monkeypatch.setattr(vinci_olf.render, "render", fake)
    engine, args = SimpleNamespace(_journal=None), {"path": str(SAMPLE), "shot": SHOT}
    with pytest.raises(OlfError, match=r"costs \$0.42: pass max_cost"):
        olf_tools.call(engine, "vinci.olf_render", args)
    with pytest.raises(OlfError, match="max_cost of at least"):
        olf_tools.call(engine, "vinci.olf_render", args | {"max_cost": 0.4})
    assert runs == []  # nothing ran over the limit
    done = olf_tools.call(engine, "vinci.olf_render", args | {"max_cost": 0.5})
    assert done["takes"] == [f"{SHOT}/v1"] and runs == [True]
    assert bounds == [0.5]  # the real render may not cost more than max_cost (PR-Agent on #523)
    price["unpriced"] = ["openai:img"]  # no flat price: max_cost cannot bound it
    with pytest.raises(OlfError, match="openai:img has no flat price"):
        olf_tools.call(engine, "vinci.olf_render", args | {"max_cost": 5})
    with pytest.raises(OlfError, match="VINCI_DURABLE_JOURNAL=off"):
        olf_tools.call(SimpleNamespace(_journal=object()), "vinci.olf_render", args)


def test_authoring_routes(client: TestClient) -> None:
    import base64
    import io

    from PIL import Image

    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)  # a fresh copy: other tests edit the same sample folder
    buf = io.BytesIO()
    Image.new("RGB", (40, 20), "teal").save(buf, "PNG")
    image = base64.b64encode(buf.getvalue()).decode()
    edit = client.patch("/olf/shot", json={"path": path, "shot": SHOT, "fields": {"lens": "35mm"}})
    assert edit.status_code == 200 and edit.json() == {
        "camera": {"framing": "close_up", "angle": "eye_level", "lens": "35mm", "move": "push_in"}
    }
    bad = client.patch(
        "/olf/shot", json={"path": path, "shot": SHOT, "fields": {"framing": "huge"}}
    )
    assert bad.status_code == 400 and "camera.framing must be one of" in bad.json()["detail"]
    shot = client.post(
        "/olf/shot", json={"path": path, "scene": "e02/s03", "description": "A gust."}
    )
    assert shot.json() == {"shot": "e02/s03/sh020"}
    episode = client.post(
        "/olf/episode", json={"path": path, "title": "Three", "season": "season/01"}
    )
    scene = client.post("/olf/scene", json={"path": path, "episode": "e03", "heading": "INT. HALL"})
    assert (episode.json(), scene.json()) == ({"episode": "e03"}, {"scene": "e03/s01"})
    cast = {"path": path, "scene": "e03/s01", "characters": ["char/mira"]}
    assert client.patch("/olf/scene", json=cast).json() == {"characters": ["char/mira"]}
    nobody = client.patch("/olf/scene", json=cast | {"characters": ["char/nobody"]})
    assert nobody.status_code == 400 and "no such character" in nobody.json()["detail"]
    sheet = client.post("/olf/sheet", json={"path": path, "entry": "char/mira", "data": image})
    assert sheet.json() == {"file": "bible/characters/mira/sheet.png"}
    form = {
        "path": path,
        "entry": "char/mira",
        "name": "storm",
        "description": "Grey.",
        "front": image,
    }
    assert client.post("/olf/form", json=form).json() == {"form": "storm"}
    body = {"path": path, "entry": "char/mira", "data": image, "add": True}
    assert client.post("/olf/sheet", json=body).json() == {"sheet": "sheet-2.png"}
    show = client.get("/olf/project", params={"path": path}).json()
    assert show["issues"] == []  # whole sheets: no crop can fall outside a smaller image
    assert client.patch("/olf/region", json=body).status_code in (404, 405)  # removed 2026-11-09
    assert "e03" in [e["id"] for e in show["episodes"]]
    assert show["hashes"]["bible/characters/mira/sheet.png"]  # a replaced image gets a new URL


def test_model_choices_and_share(client: TestClient) -> None:
    import io
    import zipfile

    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)
    (Path(path) / "exports" / "e02").mkdir(parents=True)
    (Path(path) / "exports" / "e02" / "e02-16x9.mp4").write_bytes(b"derived")
    detail = client.get("/olf/shot", params={"path": path, "shot": SHOT}).json()
    video = detail["plans"]["video"]
    assert video["plan"][-1]["capability"] == "i2v"  # the menu lists models for the last step
    assert [c["id"] for c in video["choices"]] == ["mock:mp4:v1"]  # demo mode: mock only
    assert detail["plans"]["audio"]["choices"][0]["id"] == "mock:wav:v1"
    shared = client.get("/olf/share", params={"path": path})
    assert shared.status_code == 200 and "tidewatch.volf" in shared.headers["content-disposition"]
    names = zipfile.ZipFile(io.BytesIO(shared.content)).namelist()
    assert (
        "tidewatch/project.yaml" in names and "tidewatch/bible/characters/mira/sheet.png" in names
    )
    assert not [n for n in names if "/exports/" in n]  # derived files stay out


def test_menu_prices_the_shot_length() -> None:
    """A video row costs the clip the engine asks, not its 5 s price (bug found 2026-11-20: the
    confirm said $1.10 for a 6 s Seedance reference shot that bills $1.32)."""
    from vinci_core.catalog import load_bundled_catalog
    from vinci_daemon.olf_routes import _choices

    rows = load_bundled_catalog("wavespeed").by_capability("r2v")
    engine = SimpleNamespace(
        routing_providers=lambda: {"wavespeed"},
        catalog=lambda: SimpleNamespace(by_capability=lambda capability: rows),
    )
    prices = {c["id"]: c["amount"] for c in _choices(engine, "r2v", 6)}
    assert prices["wavespeed:seedance-2.5-r2v:2026-11"] == 1.32
    assert {c["id"]: c["amount"] for c in _choices(engine, "r2v")}[
        "wavespeed:seedance-2.5-r2v:2026-11"
    ] == 1.1


def test_share_leaves_no_temp_file_when_zipping_fails(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A failed share removes its temp zip (PR-Agent on #525): no file left per failed try."""
    import tempfile
    import zipfile

    path = client.post("/olf/sample").json()["path"]
    temp = tmp_path / "temp"
    temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(temp))

    def full_disk(*args: Any, **kwargs: Any) -> None:
        raise OSError("No space left on device")

    monkeypatch.setattr(zipfile.ZipFile, "write", full_disk)
    failing = TestClient(client.app, raise_server_exceptions=False)
    assert failing.get("/olf/share", params={"path": path}).status_code == 500
    assert not list(temp.glob("olf-share-*"))  # any suffix: .volf since 2026-11-18


def test_import_a_volf_package(client: TestClient) -> None:
    """Export then Import (COREPRODUC-699): a new folder next to the show, never over it."""
    path = client.post("/olf/sample").json()["path"]
    package = client.get("/olf/share", params={"path": path}).content
    first = client.post("/olf/import", files={"file": ("tidewatch.volf", package)})
    assert first.status_code == 200, first.text
    assert first.json() == {"path": str(Path(path).parent / "tidewatch-2"), "title": "Tidewatch"}
    again = client.post("/olf/import", files={"file": ("tidewatch.volf", package)}).json()
    assert again["path"].endswith("tidewatch-3")
    opened = client.get("/olf/project", params={"path": first.json()["path"]}).json()
    assert opened["shots"] and not [i for i in opened["issues"] if i["level"] == "error"]
    rows = client.get("/olf/shows").json()["shows"]
    assert {Path(r["path"]).name for r in rows} >= {"tidewatch", "tidewatch-2", "tidewatch-3"}
    bad = client.post("/olf/import", files={"file": ("notes.volf", b"not a zip")})
    assert bad.status_code == 400 and "not a .volf package" in bad.json()["detail"]
    shows = Path(path).parent
    assert not [p for p in shows.iterdir() if p.name.startswith(".import-")]  # no staging left
    # A show whose manifest is project.json lists too (SPEC.md: the JSON form is valid).
    (shows / "jsonshow").mkdir()
    (shows / "jsonshow" / "project.json").write_text(
        '{"spec": "olf/0.1", "show": "j", "title": "J"}'
    )
    titles = {r["title"] for r in client.get("/olf/shows").json()["shows"]}
    assert "J" in titles
    # A very long show ID is cut to a folder name the disk accepts.
    long = shows / "longshow"
    shutil.copytree(path, long)
    manifest = long / "project.yaml"
    manifest.write_text(manifest.read_text().replace("show: tidewatch", "show: " + "a" * 300))
    pkg = client.get("/olf/share", params={"path": str(long)}).content
    named = client.post("/olf/import", files={"file": ("long.volf", pkg)})
    assert named.status_code == 200 and Path(named.json()["path"]).name == "a" * 64


def test_export_too_large_is_a_plain_400(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from functools import partial

    from vinci_daemon import olf_routes
    from vinci_olf.package import pack

    path = client.post("/olf/sample").json()["path"]
    monkeypatch.setattr(olf_routes, "pack", partial(pack, max_files=3))
    shared = client.get("/olf/share", params={"path": path})
    assert shared.status_code == 400 and "too large for one package" in shared.json()["detail"]


def test_voice_routes(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Design: Voice. Without ElevenLabs the list is empty (demo speech has one voice); with it,
    the account's voices. New show and the bible page set a character's voice."""
    import base64
    import io

    from PIL import Image

    assert client.get("/olf/voices").json() == {"provider": None, "voices": []}
    engine: Any = client.app.state.engine  # type: ignore[attr-defined]
    rows = [{"id": "EXAVITQu4vr4xnSDxMaL", "name": "Sarah", "category": "premade"}]
    monkeypatch.setattr(engine, "provider_available", lambda name: True)
    monkeypatch.setattr(engine.providers["elevenlabs"], "voices", lambda: rows)
    assert client.get("/olf/voices").json() == {"provider": "elevenlabs", "voices": rows}
    buf = io.BytesIO()
    Image.new("RGB", (40, 20), "teal").save(buf, "PNG")
    cast = {"name": "Mira Sol", "sheet": base64.b64encode(buf.getvalue()).decode()}
    cast |= {"voice_id": "EXAVITQu4vr4xnSDxMaL", "voice_name": "Sarah"}
    made = client.post("/olf/new", json={"title": "Voices", "character": cast}).json()
    voice = Path(made["path"], "bible/voices/mira/mira.yaml")
    assert "voice_id: EXAVITQu4vr4xnSDxMaL" in voice.read_text()
    body = {"path": made["path"], "character": "char/mira", "voice_id": "other_1", "name": "Rae"}
    assert client.post("/olf/voice", json=body).json() == {"voice": "voice/mira"}
    assert "voice_id: other_1" in voice.read_text()
    bad = client.post("/olf/voice", json=body | {"voice_id": "a b"})
    assert bad.status_code == 400 and "is not a voice ID" in bad.json()["detail"]


def test_voice_clone_route(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Design: Clone from sample (COREPRODUC-559). It needs consent and ElevenLabs; a refused
    clone gives ElevenLabs' reason and writes nothing."""
    import base64
    import io
    import urllib.error

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (40, 20), "teal").save(buf, "PNG")
    cast = {"name": "Mira Sol", "sheet": base64.b64encode(buf.getvalue()).decode()}
    path = client.post("/olf/new", json={"title": "Clones", "character": cast}).json()["path"]
    mp3 = base64.b64encode(b"ID3\x04\x00" + b"\x00" * 64).decode()
    body = {"path": path, "character": "char/mira", "name": "Mira", "sample": mp3}
    no_consent = client.post("/olf/voice/clone", json=body)
    assert no_consent.status_code == 400 and "consent" in no_consent.json()["detail"]
    body["consent"] = True
    offline = client.post("/olf/voice/clone", json=body)
    assert offline.status_code == 400 and "connect ElevenLabs" in offline.json()["detail"]
    engine: Any = client.app.state.engine  # type: ignore[attr-defined]
    monkeypatch.setattr(engine, "provider_available", lambda name: True)
    eleven = engine.providers["elevenlabs"]

    def refuse(name: str, samples: list[tuple[str, bytes]]) -> str:
        detail = io.BytesIO(b'{"detail": {"message": "The audio is too short."}}')
        raise urllib.error.HTTPError("https://api.elevenlabs.io", 422, "", {}, detail)  # type: ignore[arg-type]

    monkeypatch.setattr(eleven, "clone_voice", refuse)
    refused = client.post("/olf/voice/clone", json=body)
    assert refused.status_code == 400
    assert refused.json()["detail"].startswith("ElevenLabs refused the clone (HTTP 422)")
    assert not Path(path, "bible/voices").exists()
    # No network, a timeout, or no voice_id: a readable 400, not a bare HTTP 500 (review of #528).
    for error, why in (
        (urllib.error.URLError(TimeoutError("timed out")), "timed out"),
        (RuntimeError("ElevenLabs gave no voice_id for the clone"), "gave no voice_id"),
    ):

        def lose(name: str, samples: list[tuple[str, bytes]], error: Exception = error) -> str:
            raise error

        monkeypatch.setattr(eleven, "clone_voice", lose)
        lost = client.post("/olf/voice/clone", json=body)
        assert lost.status_code == 400 and why in lost.json()["detail"], lost.text
        assert lost.json()["detail"].startswith("ElevenLabs could not clone the voice: ")
    assert not Path(path, "bible/voices").exists()
    monkeypatch.setattr(eleven, "clone_voice", lambda name, samples: "clone_9")
    assert client.post("/olf/voice/clone", json=body).json() == {"voice": "voice/mira"}
    assert "voice_id: clone_9" in Path(path, "bible/voices/mira/mira.yaml").read_text()


def test_new_show_script_and_text_routes(client: TestClient) -> None:
    import base64
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (40, 20), "teal").save(buf, "PNG")
    sheet = base64.b64encode(buf.getvalue()).decode()
    script = "EXT. CLIFF PATH - DUSK\n\nMira climbs.\n\nMIRA\nAlmost there.\n"
    # The wizard's preview: no show yet, so its first character stands in for the bible.
    view = client.post(
        "/olf/script/preview",
        json={"script": script, "characters": {"char/mira": "Mira Sol"}, "refs": True},
    ).json()
    assert view["shots"] == 2 and view["characters"] == [
        {"name": "Mira Sol", "id": "char/mira", "new": False}
    ]
    assert view["keyframe"] == {"model": "mock:png:v1", "amount": 0.0, "unpriced": False}
    # Draft from idea and a model's shot list run on the demo text model, price first.
    plan = client.post("/olf/draft", json={"idea": "A fox keeps a light.", "dry_run": True}).json()
    assert plan["plan"][0]["model"] == "mock:llm:v1" and plan["text"] is None
    assert (
        client.post("/olf/draft", json={"idea": "A fox keeps a light."})
        .json()["text"]
        .startswith("EXT.")
    )
    split = client.post("/olf/script/model", json={"script": script}).json()
    assert split["preview"]["shots"] == 2 and split["text"].startswith(
        "EXT. CLIFF PATH - DUSK\n\n[WS"
    )
    # "Your agent · copy prompt" (COREPRODUC-713): the whole prompt comes back and no model runs.
    draft = ("/olf/draft", "idea", "A fox keeps a light.")
    for route, field, value in (draft, ("/olf/script/model", "script", script)):
        copied = client.post(route, json={field: value, "copy": True}).json()
        assert copied["text"] is None and "plan" not in copied and "preview" not in copied
        assert copied["prompt"].endswith(f"create no files.\n\n---\n\n{value}")
    assert copied["prompt"].startswith("You turn film scripts into shot lists.")
    # Create the show: project, character with its sheet, and episode 1 from the script.
    body = {
        "title": "Tide Watch",
        "medium": "2D anime",
        "aspect": "16:9",
        "character": {"name": "Mira Sol", "description": "A fox spirit.", "sheet": sheet},
        "script": script,
    }
    made = client.post("/olf/new", json=body).json()
    assert made["path"].endswith("/shows/tide-watch") and made["character"] == "char/mira"
    assert made["episode"] == "e01" and made["scenes"] == ["e01/s01"]
    show = client.get("/olf/project", params={"path": made["path"]}).json()
    assert show["issues"] == [] and sorted(show["shots"]) == ["e01/s01/sh010", "e01/s01/sh020"]
    # Create show and draw keyframes: one price for two options per shot.
    batch = {"path": made["path"], "episode": "e01", "mode": "keyframes"}
    priced = client.post("/olf/batch", json=batch | {"dry_run": True}).json()
    assert [job["count"] for job in priced["jobs"]] == [2, 2] and priced["total"] == 0
    assert len(client.post("/olf/batch", json=batch | {"max_total": 0}).json()["takes"]) == 4
    # Storyboard: Shot list from script adds scenes to an episode of an open show.
    added = client.post(
        "/olf/script",
        json={"path": made["path"], "episode": "e01", "script": "INT. HALL - DAY\n\nRain.\n"},
    ).json()
    assert added == {"scenes": ["e01/s02"], "locations": ["loc/hall"], "characters": []}
    # A second show with the same title gets its own folder; "Skip to an empty project" works.
    empty = client.post("/olf/new", json={"title": "Tide Watch"}).json()
    assert empty["path"].endswith("/shows/tide-watch-2") and "episode" not in empty
    bad = client.post(
        "/olf/new", json=body | {"title": "Broken", "character": {"name": "X", "sheet": "bm90"}}
    )
    assert (
        bad.status_code == 400 and not (Path(made["path"]).parent / "broken").exists()
    )  # no half show


def test_add_music_cue_route(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)  # a fresh copy: other tests edit the same sample folder
    body = {
        "path": path,
        "episode": "e02",
        "kind": "music",
        "description": "Slow piano",
        "duration": 4,
    }
    plan = client.post("/olf/cue", json=body | {"dry_run": True}).json()
    assert plan["plan"][0]["model"] == "mock:music:v1" and plan["takes"] == []
    assert (
        "cues" not in Path(path, "episodes/e02/episode.yaml").read_text()
    )  # a dry run writes nothing
    made = client.post("/olf/cue", json=body | {"start": 0.5, "volume": 0.4}).json()
    assert made["cue"] == "e02/cue/slow-piano" and made["takes"] == ["e02/cue/slow-piano/a1"]
    cut = client.get("/olf/cut", params={"path": path, "episode": "e02"}).json()
    assert [(row["take"], row["start"], row["volume"], row["duck"]) for row in cut["audio"]] == [
        ("e02/cue/slow-piano/a1", 0.5, 0.4, True)
    ]
    assert (
        client.get("/olf/file", params={"path": path, "rel": cut["audio"][0]["file"]}).status_code
        == 200
    )
    too_long = client.post("/olf/cue", json=body | {"kind": "sfx", "duration": 45})
    assert too_long.status_code == 400 and "0.5 to 30 s" in too_long.json()["detail"]
    # A failed render takes its new cue back out, so a retry does not add storm-drums-2 (#525).
    from vinci_olf.project import OlfError

    def down(*args: Any, **kwargs: Any) -> Any:
        raise OlfError("the music model is down")

    episode = Path(path, "episodes/e02/episode.yaml")
    before = episode.read_text()
    monkeypatch.setattr("vinci_daemon.olf_routes.render_cue", down)
    failed = client.post("/olf/cue", json=body | {"description": "Storm drums"})
    assert failed.status_code == 400 and episode.read_text() == before


def test_a_file_of_a_3d_scene_is_read_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Regression (one time in a browser test, 0 reports, COREPRODUC-1068): a page that read a try in
    the moment of its save found an empty file."""
    from vinci_olf import scene

    dump = json.dump

    def slow(*args: Any, **more: Any) -> None:
        time.sleep(0.05)
        dump(*args, **more)

    monkeypatch.setattr(json, "dump", slow)
    with ThreadPoolExecutor() as pool:
        saves = [pool.submit(scene._write_new, tmp_path, "try-", {"set": []}) for _ in range(4)]
        while not all(save.done() for save in saves):
            for n in scene._numbers(tmp_path, "try-"):
                assert scene._read(tmp_path / f"try-{n}.json") == {"set": []}
    assert sorted(save.result()[0] for save in saves) == [1, 2, 3, 4]


def test_scene_lab_routes(client: TestClient) -> None:
    """COREPRODUC-720: build on the demo text model (price first), copy the prompt, paste an
    answer, keep a room try as a version, and use a try as the keyframe layout."""
    import base64
    import io
    import json

    from PIL import Image

    path = client.post("/olf/sample").json()["path"]
    shot, scene = "e02/s03/sh014", "e02/s03"
    body = {"path": path, "target": shot, "request": "Mira in the middle"}
    copied = client.post("/olf/scene/build", json=body | {"copy": True}).json()
    assert copied["text"] is None and "The scene has no set yet" in copied["prompt"]
    assert copied["prompt"].endswith("The person wants:\nMira in the middle")
    plan = client.post("/olf/scene/build", json=body | {"dry_run": True}).json()
    assert plan["plan"][0]["model"] == "mock:llm:v1" and plan["text"] is None
    built = client.post("/olf/scene/build", json=body).json()  # the demo room and staging
    assert built["room"] == 1 and built["try"] == 1
    seen = client.get("/olf/scene", params={"path": path, "target": shot}).json()
    assert seen["versions"] == [1] and [t["try"] for t in seen["tries"]] == [1]
    assert seen["room"]["set"][0]["name"] == "floor" and seen["rooms"] == {"1": seen["room"]}
    pasted = json.dumps(
        {"set": [{"name": "crate", "shape": "box", "size": [1, 1, 1], "at": [2, 0, -2]}]}
    )
    one = {"path": path, "target": scene, "text": f"```json\n{pasted}\n```"}
    assert client.post("/olf/scene/paste", json=one).json() == {"room_try": 1}
    bad = client.post("/olf/scene/paste", json=one | {"text": "{ nope"})
    assert bad.status_code == 400 and "not JSON" in bad.json()["detail"]
    # COREPRODUC-738: a floor slab under the floor is dropped, a sunk piece stands on the floor.
    slab = {"name": "floor", "shape": "box", "size": [8, 0.12, 8], "at": [0, -0.12, 0]}
    sunk = {"name": "lamp", "shape": "cylinder", "size": [1, 1.3, 1], "at": [0, -0.2, -1]}
    settled = one | {"text": json.dumps({"set": [slab, sunk]})}
    assert client.post("/olf/scene/paste", json=settled).json() == {"room_try": 2}
    last = client.get("/olf/scene", params={"path": path, "target": scene}).json()["room_tries"][-1]
    assert [(piece["name"], piece["at"]) for piece in last["set"]] == [("lamp", [0, 0, -1])]
    kept = client.post("/olf/scene/room", json={"path": path, "scene": scene, "room_try": 1})
    assert kept.json() == {"version": 2}
    later = client.get("/olf/scene", params={"path": path, "target": shot}).json()
    assert later["room"]["set"][0]["name"] == "crate"  # the newest room is v2
    assert later["rooms"] == {"1": seen["room"]}  # the try still stands in room v1
    # The scene room screen (COREPRODUC-723): all versions, the room tries, each shot's room.
    room = client.get("/olf/scene", params={"path": path, "target": scene}).json()
    assert list(room["rooms"]) == ["1", "2"] and [t["try"] for t in room["room_tries"]] == [1, 2]
    assert room["shots"][shot] == {"tries": 1, "try": 1, "room": 1}
    assert room["shots"]["e02/s03/sh015"] == {"tries": 0, "try": None, "room": None}
    # A try to start from goes in the prompt (the compare screen's "change for a new try").
    based = client.post("/olf/scene/build", json=body | {"copy": True, "base": 1}).json()
    assert "Start from this staging; change only what the person asks for:" in based["prompt"]
    # A hand edit is checked as saving would check it, and nothing is saved.
    draft = {k: v for k, v in seen["tries"][0].items() if k not in ("try", "issues")}
    far = draft | {"cast": [{"slot": "a", "at": [40, 0, 0]}]}
    checked = client.post("/olf/scene/check", json={"path": path, "shot": shot, "data": far})
    assert any("outside" in i["message"] for i in checked.json()["issues"])
    wrong = draft | {"room": 9}
    checked = client.post("/olf/scene/check", json={"path": path, "shot": shot, "data": wrong})
    assert [i["level"] for i in checked.json()["issues"]] == ["error"]
    buf = io.BytesIO()
    Image.new("RGB", (32, 18), "grey").save(buf, "PNG")
    frame = base64.b64encode(buf.getvalue()).decode()
    # A dutch angle from the shot's template is a choice the 3D camera cannot measure: it stays.
    body = {"path": path, "shot": shot, "template": "anime/tu-slow"}
    assert client.post("/olf/camerawork", json=body).status_code == 200
    template = Path(path) / "bible/camerawork/tu-slow/tu-slow.yaml"
    template.write_text(template.read_text().replace("camera: {", "camera: { angle: dutch,", 1))
    unset = {"path": path, "shot": shot, "fields": {"angle": None}}  # the shot's own angle wins
    assert client.patch("/olf/shot", json=unset).status_code == 200
    used = client.post(
        "/olf/scene/use", json={"path": path, "shot": shot, "n": 1, "frame": frame}
    ).json()
    assert used["room"] == 1 and used["layout"]["start"][0]["slot"] == "a"
    # COREPRODUC-739: the shot takes the framing the try's camera shows; the dutch angle stays.
    lab = client.get("/olf/scene", params={"path": path, "target": shot}).json()
    assert lab["used"]["try"] == 1 and set(lab["used"]) == {"try", "framing"}
    camera = client.get("/olf/shot", params={"path": path, "shot": shot}).json()["resolved"][
        "camera"
    ]
    assert (camera["framing"], camera["angle"]) == (lab["used"]["framing"], "dutch")
    assert client.get("/olf/project", params={"path": path}).json()["issues"] == []
    # The next shot's prompt says how sh014 ended, in the same room version only.
    after = {"path": path, "target": "e02/s03/sh015", "request": "Mira turns", "copy": True}
    same_room = client.post("/olf/scene/build", json=after | {"room": 1}).json()["prompt"]
    assert "Previous shot (sh014) ended with:\n  the camera at [" in same_room
    assert f", {camera['framing'].replace('_', ' ')} framing" in same_room
    assert re.search(r"\n  Mira Sol at \[[-0-9., ]+\], facing camera\n", same_room)
    assert "Turn the camera at least 30° around anyone in both shots" in same_room
    newest = client.post("/olf/scene/build", json=after).json()["prompt"]  # room v2: not sh014's
    assert "Previous shot" not in newest
    first = client.post("/olf/scene/build", json=after | {"target": shot, "room": 1}).json()
    assert "Previous shot" not in first["prompt"]  # sh014 is the scene's first shot


def test_reference_render_routes(client: TestClient, tmp_path: Path) -> None:
    """COREPRODUC-732: a shot renders its video from the scene lab's pin video at $0 on the
    demo models: it waits for a keyframe and a clip, then plans an r2v node with the blockout
    prompt, records the keyframe it took, and goes stale when Use records a new clip."""
    import base64
    import io
    import subprocess

    from PIL import Image

    if not shutil.which("ffmpeg"):
        pytest.skip("a reference video is made with ffmpeg")
    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)  # a fresh copy: other tests edit the same sample folder

    def clip(source: str) -> str:
        out = tmp_path / f"{source}.mp4"
        lavfi = f"{source}=size=320x180:rate=24:duration=3"
        cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", lavfi, "-pix_fmt", "yuv420p"]
        subprocess.run([*cmd, str(out)], check=True)
        return "data:video/mp4;base64," + base64.b64encode(out.read_bytes()).decode()

    buf = io.BytesIO()
    Image.new("RGB", (64, 36), "grey").save(buf, "PNG")
    frame = base64.b64encode(buf.getvalue()).decode()
    at = {"path": path, "shot": SHOT}
    client.post("/olf/scene/build", json={"path": path, "target": SHOT, "request": "Mira"})
    client.patch("/olf/shot", json=at | {"fields": {"render": "reference"}})

    def plan() -> dict[str, Any]:
        return client.get("/olf/shot", params=at).json()["plans"]["video"]

    assert "approve a keyframe first" in plan()["error"]
    client.post("/olf/render", json=at | {"kind": "keyframe"})
    client.patch("/olf/select", json=at | {"choices": {"keyframe": "kf1"}})
    missing = plan()
    assert "needs a reference video" in missing["error"] and "pick" not in missing  # a real stop
    used = client.post(
        "/olf/scene/use", json=at | {"n": 1, "frame": frame, "video": clip("testsrc")}
    )
    assert used.status_code == 200 and used.json()["reference_video"].startswith("asset/")
    # COREPRODUC-742: kf1 was drawn before the layout, so the clip would copy its framing.
    assert "kf1 was not drawn from this shot's keyframe layout" in " ".join(plan().get("notes", []))
    # Hosted, no routed model takes a reference video: the note comes with the error (the #736
    # production check found it missing).
    import vinci_core.cost

    def no_r2v(*args: Any, **kwargs: Any) -> Any:
        raise KeyError("no model for r2v")

    with pytest.MonkeyPatch.context() as m:
        m.setattr(vinci_core.cost, "plan_workflow", no_r2v)
        stopped = plan()
    assert "pick one in the video model menu" in stopped["error"]
    assert "kf1 was not drawn from" in " ".join(stopped.get("notes", []))
    # A pick, not a failure: the shot page shows it as a hint (COREPRODUC-793); a real stop is not.
    assert stopped["pick"] is True
    # An empty menu: the text says what to connect, not "pick one" (PR-Agent on #800).
    import vinci_daemon.olf_routes as routes

    with pytest.MonkeyPatch.context() as m:
        m.setattr(vinci_core.cost, "plan_workflow", no_r2v)
        m.setattr(routes, "_choices", lambda *a, **k: [])
        empty = plan()
    assert (
        empty["pick"] is True
        and empty["choices"] == []
        and "paste a Wavespeed key" in empty["error"]
    )
    # A stated first frame is the look then, not kf1: no note about kf1 (CodeRabbit on #736).
    scene = Path(path) / "episodes/e02/scenes/s03.yaml"
    text = scene.read_text()
    head, shot = text.split("id: e02/s03/sh014", 1)
    board = re.search(r"storyboard: (asset/[0-9a-f]+)", shot).group(1)
    stated = shot.replace("first_frame: keyframe", f"first_frame: {board}", 1)
    scene.write_text(head + "id: e02/s03/sh014" + stated)
    assert stated != shot and "not drawn from" not in " ".join(plan().get("notes", []))
    scene.write_text(text)
    detail = client.get("/olf/shot", params=at).json()
    assert [(r["model"], r["capability"]) for r in detail["plans"]["video"]["plan"]] == [
        ("mock:mp4:v1", "r2v")
    ]
    words = detail["prompts"]["video"]
    assert "@Video1 is a coarse 3D blockout of this exact shot" in words
    assert "The red-and-black striped pin in @Video1 is Mira Sol" in words
    assert "never grey clay or a 3D blockout" in words
    # The pin has no mouth: sh014's line gets its mouth cue, as in an image-to-video prompt.
    assert "Mira Sol's mouth moves to speak a short line; there is no sound and no text" in words
    # A lens or a length changed after Use: the pin video still plays the old ones, so the plan
    # and the lab say so (the note is with the hosted stop too, as the layout note).
    recorded = json.loads((Path(path) / "scenes/e02/s03/sh014/used.json").read_text())["recorded"]
    assert recorded == {
        "lens": "50mm",
        "move": "push_in",
        "direction": "",
        "amount": None,
        "ease": "in_out",
        "duration": 4.0,
        "aspect": "16:9",
    }
    lab = client.get("/olf/scene", params={"path": path, "target": SHOT}).json()
    assert lab["pin_stale"] == [] and "pin video was recorded" not in " ".join(plan()["notes"])
    client.patch("/olf/shot", json=at | {"fields": {"lens": "24mm", "duration": "6s"}})
    lab = client.get("/olf/scene", params={"path": path, "target": SHOT}).json()
    assert lab["pin_stale"] == ["lens (50mm -> 24mm)", "length (4s -> 6s)"]
    stale = (
        "the pin video was recorded before lens (50mm -> 24mm), length (4s -> 6s) changed; open "
        "Stage and click Use again to re-record it"
    )
    assert stale in plan()["notes"]
    with pytest.MonkeyPatch.context() as m:
        m.setattr(vinci_core.cost, "plan_workflow", no_r2v)
        assert stale in plan()["notes"]
    client.patch("/olf/shot", json=at | {"fields": {"lens": "50mm", "duration": "4s"}})
    assert client.get("/olf/scene", params={"path": path, "target": SHOT}).json()["pin_stale"] == []
    shows = client.get("/olf/project", params={"path": path}).json()["shots"][SHOT]
    assert shows["reference_video"] == "storyboards/e02/s03/sh014.mp4"
    made = client.post("/olf/render", json=at | {"kind": "video"}).json()
    take = made["takes"][0]
    assert take.endswith("/v1")
    taken = client.get("/olf/project", params={"path": path}).json()["takes"][take]
    assert taken["inputs"]["first_frame"] == f"{SHOT}/kf1" and not taken["stale"]
    # A new clip (a new Use) makes the video stale; the keyframe's state does not change (the
    # first Use already made it stale: its frame is a keyframe input).
    before = client.get("/olf/project", params={"path": path}).json()["takes"]
    client.post("/olf/scene/use", json=at | {"n": 1, "frame": frame, "video": clip("testsrc2")})
    takes = client.get("/olf/project", params={"path": path}).json()["takes"]
    assert takes[take]["stale"] and not before[take]["stale"]
    assert takes[f"{SHOT}/kf1"]["stale"] == before[f"{SHOT}/kf1"]["stale"]
    short = client.post("/olf/scene/use", json=at | {"n": 1, "frame": frame, "video": "AAAA"})
    assert short.status_code == 400 and "does not play" in short.json()["detail"]
    # COREPRODUC-741: the prompt names each move and the first frame's sizes and places, as
    # the pin carries no body; a move under 0.4 m and a still reference shot get warnings.
    first = client.get("/olf/scene", params={"path": path, "target": SHOT}).json()["tries"][0]
    staged = {k: v for k, v in first.items() if k in ("room", "camera", "cast", "groups", "props")}
    mira = staged["cast"][0]
    step = staged | {"cast": [mira | {"end": {"at": [mira["at"][0], 0, mira["at"][2] - 0.7]}}]}
    pasted = client.post("/olf/scene/paste", json=at | {"target": SHOT, "text": json.dumps(step)})
    two = pasted.json()["try"]
    client.post("/olf/scene/use", json=at | {"n": two, "frame": frame, "video": clip("testsrc")})
    words = client.get("/olf/shot", params=at).json()["prompts"]["video"]
    assert (
        "Mira Sol takes one step (0.7 m) away from the camera toward the table, then stops" in words
    )
    assert "In the first frame, as in @Video1: Mira Sol is " in words
    # COREPRODUC-742: a mover's measured end size and place too, and "match" in place of "keep".
    assert "At the end, as in @Video1: Mira Sol is " in words
    assert "Match these sizes and places at those moments" in words
    assert "moving when their pin moves" in words
    small = staged | {"cast": [mira | {"end": {"at": [mira["at"][0] + 0.2, 0, mira["at"][2]]}}]}
    still = staged | {"cast": [mira | {"end": {"at": [mira["at"][0] + 0.5, 0, mira["at"][2]]}}]}
    client.patch("/olf/shot", json=at | {"fields": {"move": "static"}})
    for data, warning in ((small, "Mira Sol moves only 0.2 m"), (still, "the shot hardly moves")):
        checked = client.post("/olf/scene/check", json={"path": path, "shot": SHOT, "data": data})
        assert any(warning in i["message"] for i in checked.json()["issues"]), warning
    # COREPRODUC-742: a keyframe drawn from this pin frame gets no layout note; after a Use with
    # another pin frame it does, as it was drawn from the old one (CodeRabbit on #736).
    client.post("/olf/render", json=at | {"kind": "keyframe"})
    client.patch("/olf/select", json=at | {"choices": {"keyframe": "kf2"}})
    video = plan()
    assert "error" not in video and "not drawn from" not in " ".join(video.get("notes", []))
    buf = io.BytesIO()
    Image.new("RGB", (64, 36), "white").save(buf, "PNG")
    other = base64.b64encode(buf.getvalue()).decode()
    client.post("/olf/scene/use", json=at | {"n": two, "frame": other, "video": clip("testsrc")})
    assert "kf2 was not drawn from" in " ".join(plan().get("notes", []))


def test_a_walk_into_the_frame_gets_its_end_numbers() -> None:
    """CodeRabbit on #740: a person who starts outside the frame still gets the end framing."""
    from vinci_olf.scene import Frame
    from vinci_olf.scene_lab import _motion_words

    lens = Frame([0, 1.5, 5], [0, 0, -1], [1, 0, 0], [0, 1, 0], 0.5, 0.28)
    staged = {"cast": [{"slot": "a", "at": [-9, 0, 0], "end": {"at": [0, 0, 0]}}]}
    framing = _motion_words(staged, ["Mira"], [], lens, lens)["framing"]
    assert framing.startswith("At the end, as in @Video1: Mira is about")
    assert "In the first frame" not in framing and "Match these sizes" in framing
    # One who walks out of the frame has no end numbers, and still "match", never "keep".
    staged = {"cast": [{"slot": "a", "at": [0, 0, 0], "end": {"at": [-9, 0, 0]}}]}
    framing = _motion_words(staged, ["Mira"], [], lens, lens)["framing"]
    assert "At the end" not in framing and "Match these sizes" in framing
    # The end frame is where a push or a pull ends, as the lab's cameraAt moves it (same numbers
    # as tests/test_scenelab.py): the end numbers match the pin video (CodeRabbit on #740).
    from vinci_olf.scene_lab import _pushed

    shot = {"camera": {"at": [0, 1.5, 10], "looks_at": [0, 1.5, 0]}, "cast": []}
    assert _pushed(shot, {"move": "push_in", "amount": 0.35})["camera"]["at"][2] == pytest.approx(
        6.5
    )
    assert _pushed(shot, {"move": "pull_out", "amount": 0.5})["camera"]["at"][2] == pytest.approx(
        20
    )
    assert _pushed(shot, {"move": "push_in"})["camera"]["at"][2] == pytest.approx(7.5)
    assert _pushed(shot, {"move": "handheld"}) is shot  # a move the pin video does not play


def test_every_animated_move_ends_where_the_lab_plays_it() -> None:
    """`_pushed` ends each animated move where the Studio's `cameraPose` does at t = 1 (the same
    cases as tests/test_scenelab.py): the camera looks down -z, so its right is +x."""
    import math

    from vinci_olf.scene import ANIMATED_MOVES
    from vinci_olf.scene_lab import _pushed

    shot = {"camera": {"at": [0, 1.5, 10], "looks_at": [0, 1.5, 0]}, "cast": []}
    half = 24.89 / 2 / 35  # tan of half the 35mm horizontal field on Super 35
    hfov, vfov = 2 * math.atan(half), 2 * math.atan(half / (16 / 9))

    def pose(**move: Any) -> tuple[list[float], list[float]]:
        camera = _pushed(shot, move)["camera"]
        return camera["at"], camera["looks_at"]

    assert len(ANIMATED_MOVES) == 8 and "orbit" in ANIMATED_MOVES
    assert pose(move="dolly")[0] == pytest.approx([0, 1.5, 7.5])  # in by default
    assert pose(move="dolly", direction="out")[0] == pytest.approx([0, 1.5, 10 + 10 / 3])
    assert pose(move="dolly", direction="back")[1] == [0, 1.5, 0]  # a dolly keeps its aim
    a = 0.3 * hfov
    assert pose(move="pan")[0] == pytest.approx([0, 1.5, 10])  # a pan turns in place
    turned = [10 * math.sin(a), 1.5, 10 - 10 * math.cos(a)]
    assert pose(move="pan", direction="right")[1] == pytest.approx(turned)
    assert pose(move="pan", direction="left")[1] == pytest.approx([-turned[0], *turned[1:]])
    b = 0.3 * vfov
    up = [0, 1.5 + 10 * math.sin(b), 10 - 10 * math.cos(b)]
    assert pose(move="tilt", direction="up") == (pytest.approx([0, 1.5, 10]), pytest.approx(up))
    assert pose(move="tilt", direction="down")[1] == pytest.approx([0, 3 - up[1], up[2]])
    shift = 0.3 * 2 * 10 * half
    assert pose(move="truck", direction="right") == (
        pytest.approx([shift, 1.5, 10]),
        pytest.approx([shift, 1.5, 0]),  # the aim slides with it
    )
    assert pose(move="truck", direction="left")[0] == pytest.approx([-shift, 1.5, 10])
    dy = 0.3 * 2 * 10 * (half / (16 / 9))
    assert pose(move="crane", direction="up") == (
        pytest.approx([0, 1.5 + dy, 10]),
        pytest.approx([0, 1.5 + dy / 2, 0]),  # the aim rises half as far
    )
    assert pose(move="crane", direction="down", amount=1)[0] == pytest.approx([0, 0.1, 10])
    o = 0.3 * math.pi / 2
    assert pose(move="orbit", direction="right") == (
        pytest.approx([10 * math.sin(o), 1.5, 10 * math.cos(o)]),
        pytest.approx([0, 1.5, 0]),  # an orbit keeps its aim
    )
    assert pose(move="orbit", direction="left")[0] == pytest.approx(
        [-10 * math.sin(o), 1.5, 10 * math.cos(o)]
    )
    for still in ("static", "handheld", "shake", None):
        assert _pushed(shot, {"move": still}) is shot
    # A long lens pans less; the lens and the frame come from the shot (`layout_words`).
    long = _pushed(shot, {"move": "pan"}, lens=85.0)["camera"]["looks_at"][0]
    assert long == pytest.approx(10 * math.sin(0.3 * 2 * math.atan(24.89 / 2 / 85)))
    tall = _pushed(shot, {"move": "tilt"}, aspect=9 / 16)["camera"]["looks_at"][1]
    assert tall > up[1]  # a 9:16 frame is taller, so a tilt goes further


def test_motion_words_keep_the_walk_side_its_seconds_and_its_exit() -> None:
    """A move's side is the walk's own, also when the camera follows the mover (the screen keeps
    them in the middle); a timed walk names its seconds; one who walks out never "then stops"."""
    from vinci_olf.scene import frame_of
    from vinci_olf.scene_lab import _motion_words

    camera = {"at": [0, 1.5, 20], "looks_at": "a"}  # far: a side walk is not "away" too
    staged = {"camera": camera, "cast": [{"slot": "a", "at": [0, 0, 0], "end": {"at": [2, 0, 0]}}]}
    lens, tracked = (frame_of(staged, m, 50.0, 16 / 9) for m in ("start", "end"))
    assert abs(tracked.screen([2, 1.58, 0])[0]) < 1e-6  # the end frame keeps Mira in the middle
    moves = _motion_words(staged, ["Mira"], [], lens, tracked)["moves"]
    assert "Mira takes about 3 steps (2.0 m) to the right, then stops" in moves

    def words(end: dict[str, Any], seconds: float = 0.0) -> str:
        one = {"cast": [{"slot": "a", "at": [0, 0, 0], "end": end}]}
        return _motion_words(one, ["Mira"], [], lens, lens, seconds)["moves"]

    assert "(2.0 m) to the left, then stops" in words({"at": [-2, 0, 0]})
    timed = {"at": [2, 0, 0], "start_t": 0.25}
    assert "(2.0 m) to the right between 1.0 s and 4.0 s, then stops" in words(timed, 4.0)
    assert "between" not in words({"at": [2, 0, 0]}, 4.0)  # the whole shot: no seconds
    assert "between" not in words(timed)  # no length: no seconds
    gone = words({"at": [-15, 0, 0]})  # out of the frame on the left
    assert "(15.0 m) to the left and away from the camera. Every step" in gone
    assert "then stops" not in gone


def test_try_checks_the_walk_window_its_speed_and_the_move(client: TestClient) -> None:
    """A walk window ends after it starts; a long walk over the whole shot plays in slow motion;
    a reference render's handheld or shake camera does not move in the pin video."""
    from vinci_olf.scene_lab import SHOT_SYSTEM

    assert "at least two steps (1.2 m)" in SHOT_SYSTEM and "0.6 m" not in SHOT_SYSTEM
    assert '"start_t": 0 to 1, "end_t": 0 to 1' in SHOT_SYSTEM and "slow motion" in SHOT_SYSTEM
    path = client.post("/olf/sample").json()["path"]
    client.post("/olf/scene/build", json={"path": path, "target": SHOT, "request": "Mira"})
    first = client.get("/olf/scene", params={"path": path, "target": SHOT}).json()["tries"][0]
    staged = {k: v for k, v in first.items() if k in ("room", "camera", "cast", "groups", "props")}
    mira = staged["cast"][0]

    def issues(end: dict[str, Any]) -> list[tuple[str, str]]:
        data = staged | {"cast": [mira | {"end": end}]}
        body = {"path": path, "shot": SHOT, "data": data}
        found = client.post("/olf/scene/check", json=body).json()["issues"]
        return [(i["level"], i["message"]) for i in found]

    walk = [mira["at"][0] + 1.5, 0, mira["at"][2]]  # 1.5 m in sh014's 4 s
    at = {"path": path, "shot": SHOT}
    slow = "Mira Sol's move takes 4.0 s (0.38 m/s), which plays in slow motion in the pin video"
    assert not any("slow motion" in m for _, m in issues({"at": walk}))  # no pin video plays
    client.patch("/olf/shot", json=at | {"fields": {"render": "reference"}})
    backwards = issues({"at": walk, "start_t": 0.6, "end_t": 0.4})
    assert ("error", "slot a: end_t (0.4) must be after start_t (0.6)") in backwards
    assert any(
        "end_t (0.5) must be after" in m
        for _, m in issues({"at": walk, "start_t": 0.5, "end_t": 0.5})
    )
    assert any(level == "error" for level, _ in issues({"at": walk, "end_t": 1.5}))  # the schema
    assert any(m.startswith(slow) and "~1 m/s" in m for _, m in issues({"at": walk}))
    paced = issues({"at": walk, "start_t": 0.25, "end_t": 0.75})  # 1.5 m in 2 s
    assert not any("slow motion" in m for _, m in paced)
    assert not any(level == "error" for level, _ in paced)
    shake = "the pin video does not animate handheld: the camera stays static in @Video1"
    client.patch("/olf/shot", json=at | {"fields": {"move": "handheld"}})
    assert ("warning", shake) in issues({"at": walk})
    client.patch("/olf/shot", json=at | {"fields": {"render": "model"}})
    assert ("warning", shake) not in issues({"at": walk})  # not a reference render
    client.patch("/olf/shot", json=at | {"fields": {"render": "reference"}})
    for move in ("orbit", "static"):
        client.patch("/olf/shot", json=at | {"fields": {"move": move}})
        assert not any("does not animate" in m for _, m in issues({"at": walk}))


def test_reference_words_give_each_line_a_mouth_cue() -> None:
    """The pin has no mouth: each dialogue line's speaker moves theirs, with no sound or text."""
    from vinci_olf.render import _reference_words

    view = {
        "duration": 4,
        "characters": [{"id": "char/mira", "name": "Mira Sol"}],
        "dialogue": [{"speaker": "char/mira", "line": "You kept the key?"}],
    }
    words = _reference_words(view, None, {"moves": "As the pins move in @Video1: Mira turns"})
    action = next(b for b in words.split("\n\n") if b.startswith("Action: "))
    assert action.startswith("Action: As the pins move in @Video1: Mira turns.")
    assert "Mira Sol's mouth moves to speak a short line; there is no sound and no text." in action
    assert "mouth" not in _reference_words(view | {"dialogue": []}, None, {})


def test_coderabbit_741_edge_cases(client: TestClient) -> None:
    """CodeRabbit on #741: overhead camera axes, animated end-frame check for stationary cast,
    previous-shot ending camera pose in prompt_for, and keeping recorded snapshot on video-less Use."""
    import base64
    import io
    import json
    import math
    import subprocess

    from PIL import Image
    from vinci_olf.project import load
    from vinci_olf.scene import check_try, end_pose
    from vinci_olf.scene_lab import pin_video_drift, prompt_for, use

    # 1. Overhead camera fallback axis: pan, tilt, and truck remain non-zero.
    over = {"camera": {"at": [0, 10, 0], "looks_at": [0, 0, 0]}, "cast": []}
    assert end_pose(over, {"move": "pan", "direction": "right"})["camera"]["looks_at"][0] > 0.5
    assert end_pose(over, {"move": "tilt", "direction": "up"})["camera"]["looks_at"][2] < -0.5
    assert end_pose(over, {"move": "truck", "direction": "right"})["camera"]["at"][0] > 0.5
    # Oblique near-vertical orbit rotates horizontally around world Y, keeping its radius.
    oblique = {"camera": {"at": [0.2, 10, 0.2], "looks_at": [0, 0, 0]}, "cast": []}
    orb = end_pose(oblique, {"move": "orbit", "amount": 0.5})["camera"]["at"]
    assert math.hypot(orb[0], orb[2]) == pytest.approx(math.hypot(0.2, 0.2))

    # 2. Stationary cast checked at animated end frame + previous-shot ending camera pose + kept recorded.
    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)
    at = {"path": path, "shot": SHOT}
    client.patch(
        "/olf/shot",
        json=at
        | {"fields": {"render": "reference", "move": "pan", "direction": "right", "amount": "2"}},
    )
    room = {"set": [{"name": "table", "shape": "box", "size": [1, 0.7, 1], "at": [0, 0, -2]}]}
    staged = {
        "camera": {"at": [0, 1.5, 5], "looks_at": [0, 1.4, 0]},
        "cast": [{"slot": "a", "at": [0, 0, 0]}],
    }
    client.post(
        "/olf/scene/paste", json={"path": path, "target": SHOT, "text": json.dumps(room | staged)}
    )
    issues = [i.message for i in check_try(load(path), SHOT, staged | {"room": 1})]
    assert any("outside the" in m and "at the end" in m for m in issues)

    # Previous shot with push_in reports its ending camera z (not start z) in prompt_for.
    client.patch("/olf/shot", json=at | {"fields": {"move": "push_in", "amount": "0.5"}})
    buf = io.BytesIO()
    Image.new("RGB", (64, 36), "grey").save(buf, "PNG")
    frame = base64.b64encode(buf.getvalue()).decode()
    use(load(path), SHOT, 1, frame)
    order = sorted(s for s in load(path).of_kind("shot") if s.startswith("e02/s03/"))
    if order.index(SHOT) + 1 == len(order):
        client.post(
            "/olf/shot",
            json={"path": path, "scene": "e02/s03", "description": "Next shot", "framing": "wide"},
        )
        order = sorted(s for s in load(path).of_kind("shot") if s.startswith("e02/s03/"))
    next_shot = order[order.index(SHOT) + 1]
    _, prompt = prompt_for(load(path), next_shot, "Wide reverse")
    assert "[0.0, 1.45, 2.5]" in prompt  # push_in 0.5 from z=5 toward z=0 -> z=2.5

    # Video-less Use preserves recorded snapshot so pin_video_drift still detects later changes.
    if shutil.which("ffmpeg"):
        clip = subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=gray:s=64x36:r=24:d=2",
                "-c:v",
                "libx264",
                "-f",
                "mp4",
                "-movflags",
                "frag_keyframe+empty_moov",
                "pipe:1",
            ]
        )
        use(load(path), SHOT, 1, frame, video=base64.b64encode(clip).decode())
        use(load(path), SHOT, 1, frame)  # second Use with no video
        client.patch("/olf/shot", json=at | {"fields": {"duration": "8s"}})
        assert any("length" in d for d in pin_video_drift(load(path), SHOT))


def test_camerawork_has_no_still_words() -> None:
    """COREPRODUC-741: no library template tells a person to stand still. The banned words of
    github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5 (MIT; qa4.py rule Q4) turn
    the person into a statue."""
    from vinci_olf.project import LIBRARY

    still = re.compile(
        r"\b(very still|motionless|does not move|stands still|completely still|frozen|"
        r"without moving|stays (at|in|still))\b",
        re.I,
    )
    found = [f.name for f in LIBRARY.rglob("*.yaml") if still.search(f.read_text())]
    assert found == []


def test_engine_move_routes(client: TestClient) -> None:
    """COREPRODUC-564: the shot page sets an engine move, prices it at $0 and renders it."""
    if not shutil.which("ffmpeg"):
        pytest.skip("an engine move runs ffmpeg")
    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)  # a fresh copy: other tests edit the same sample folder
    client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    client.patch("/olf/select", json={"path": path, "shot": SHOT, "choices": {"keyframe": "kf1"}})
    fields = {"render": "engine", "amount": "0.3", "ease": "out", "duration": "0+18"}
    edit = client.patch("/olf/shot", json={"path": path, "shot": SHOT, "fields": fields})
    assert edit.status_code == 200 and edit.json() == {
        "duration": "0+18",  # seconds+frames stays as typed
        "camera": {
            "framing": "close_up",
            "angle": "eye_level",
            "lens": "50mm",
            "move": "push_in",
            "amount": 0.3,
            "ease": "out",
            "render": "engine",
        },
    }
    plan = client.get("/olf/shot", params={"path": path, "shot": SHOT}).json()["plans"]["video"]
    row = {"node": "video", "model": "local:ffmpeg:v1", "label": "Camera move"}
    row |= {"amount": 0.0, "capability": None}
    assert plan["plan"] == [row] and plan["choices"] == [] and "enlarges it" in plan["notes"][0]
    _small(path)
    done = client.post("/olf/render", json={"path": path, "shot": SHOT, "max_total": 0})
    assert done.status_code == 200 and done.json()["takes"] == [f"{SHOT}/v1"]
    take = client.get("/olf/project", params={"path": path}).json()["takes"][f"{SHOT}/v1"]
    assert (take["provenance"]["provider"], take["duration"]) == ("local", "0.750s")
    bad = {"path": path, "shot": SHOT, "fields": {"move": "orbit"}}
    assert client.patch("/olf/shot", json=bad).status_code == 200  # a model can orbit
    plan = client.get("/olf/shot", params={"path": path, "shot": SHOT}).json()["plans"]["video"]
    assert "cannot make a orbit move from a held drawing" in plan["error"]


def test_camerawork_routes(client: TestClient) -> None:
    """COREPRODUC-564: the Camerawork menu lists the library and puts a template on a shot."""
    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)  # a fresh copy: other tests edit the same sample folder
    rows = client.get("/olf/camerawork").json()["library"]
    assert len(rows) == 32 and rows[0]["id"] == "anime/ambient-hold" and rows[0]["version"] == 2
    body = {"path": path, "shot": SHOT, "template": "anime/tu-slow"}
    done = client.post("/olf/camerawork", json=body)
    assert done.status_code == 200 and (done.json()["template"], done.json()["duration"]) == (
        "cam/tu-slow",
        "4+00",
    )
    show = client.get("/olf/project", params={"path": path}).json()
    entry = show["bible"]["camerawork"][1]  # after the sample's own cam/key-insert
    assert (entry["id"], entry["file"], entry["used_in"]) == (
        "cam/tu-slow",
        "bible/camerawork/tu-slow/tu-slow.yaml",
        [SHOT],
    )
    camera = show["shots"][SHOT]["camera"]
    assert show["issues"] == [] and (camera["amount"], camera["render"]) == (0.12, "engine")
    detail = client.get("/olf/shot", params={"path": path, "shot": SHOT}).json()
    assert detail["origins"]["camera_fields"]["amount"] == "cam/tu-slow"
    assert detail["plans"]["video"]["plan"][-1]["model"] == "local:ffmpeg:v1"  # an engine move
    again = client.post("/olf/camerawork", json=body | {"template": "cam/tu-slow"})
    assert again.status_code == 200  # a template of the show
    off = client.post("/olf/camerawork", json=body | {"template": None})
    assert off.json()["template"] is None
    wrong = client.post("/olf/camerawork", json=body | {"template": "anime/nope"})
    assert wrong.status_code == 400 and "library has no template" in wrong.json()["detail"]


def test_previs_route_serves_the_sheet_and_share_leaves_it_out(client: TestClient) -> None:
    """COREPRODUC-565: the e-conte sheet is made at $0, served as a PDF, and kept out of Share."""
    import io
    import zipfile

    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)
    done = client.post("/olf/previs", json={"path": path, "episode": "e02", "animatic": False})
    assert done.status_code == 200, done.text
    assert done.json() == {
        "files": ["previs/e02/e02-sheet.pdf", "previs/e02/e02-sheet-01.png"],
        "cuts": 3,
        "runtime": 8.5,
    }
    pdf = client.get("/olf/file", params={"path": path, "rel": "previs/e02/e02-sheet.pdf"})
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"
    shared = client.get("/olf/share", params={"path": path}).content
    assert not [n for n in zipfile.ZipFile(io.BytesIO(shared)).namelist() if "/previs/" in n]
    missing = client.post("/olf/previs", json={"path": path, "episode": "e09"})
    assert missing.status_code == 400 and "e09: no such episode" in missing.json()["detail"]


def test_bible_edit_routes(client: TestClient) -> None:
    """COREPRODUC-682: a location's name, description, references and variants."""
    import base64
    import io

    from PIL import Image

    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)
    buf = io.BytesIO()
    Image.new("RGB", (64, 32), "red").save(buf, "PNG")
    image = base64.b64encode(buf.getvalue()).decode()
    loc = {"path": path, "entry": "loc/lighthouse"}
    entry = client.patch("/olf/entry", json=loc | {"description": "Glass and brass."})
    assert entry.json() == {"entry": "loc/lighthouse"}
    added = client.post("/olf/reference", json=loc | {"data": image, "label": "Gate"})
    assert added.json() == {"reference": "gate.png"}
    replaced = client.post("/olf/reference", json=loc | {"data": image, "ref": "gate.png"})
    assert replaced.json() == {"reference": "bible/locations/lighthouse/gate.png"}
    empty = client.post("/olf/reference", json=loc)
    assert empty.status_code == 400 and "send an image" in empty.json()["detail"]
    fog = client.post("/olf/variant", json=loc | {"name": "fog"})
    assert fog.json() == {"variants": ["day", "dusk", "night", "storm", "fog"]}
    used = client.post("/olf/variant", json=loc | {"name": "night", "remove": True})
    assert used.status_code == 400 and "scene e02/s03 uses the variant" in used.json()["detail"]
    show = client.get("/olf/project", params={"path": path}).json()
    lighthouse = next(e for e in show["bible"]["location"] if e["id"] == "loc/lighthouse")
    assert lighthouse["data"]["description"] == "Glass and brass." and show["issues"] == []
    assert lighthouse["data"]["references"]["gate"] == "gate.png"
    gone = client.post("/olf/reference", json=loc | {"ref": "gate.png", "remove": True})
    assert gone.json() == {"reference": "bible/locations/lighthouse/gate.png"}


def test_authoring_crud_routes(client: TestClient) -> None:
    """COREPRODUC-831: a new location and prop, a shot's cast, props and dialogue, and deletes."""
    path = client.post("/olf/sample").json()["path"]
    new = {"path": path, "kind": "prop", "name": "Oil Can", "description": "A dented oil can."}
    assert client.post("/olf/entry", json=new).json() == {"entry": "prop/oil-can"}
    again = client.post("/olf/entry", json=new)
    assert again.status_code == 400 and "has prop/oil-can" in again.json()["detail"]
    loc = new | {"kind": "location", "name": "Cliff Path", "description": "A narrow path."}
    assert client.post("/olf/entry", json=loc).json() == {"entry": "loc/cliff-path"}
    shot = {"path": path, "shot": SHOT}
    line = {"speaker": "char/mira", "line": "Who's there?"}
    out = client.patch(
        "/olf/shot/direction", json=shot | {"props": ["prop/oil-can"], "dialogue": [line]}
    )
    assert out.json() == {
        "props": ["prop/oil-can"],
        "dialogue": [line],
    }  # characters: not sent, kept
    bad = client.patch("/olf/shot/direction", json=shot | {"props": ["prop/nothing"]})
    assert bad.status_code == 400 and "no such prop" in bad.json()["detail"]
    show = client.get("/olf/project", params={"path": path}).json()
    assert show["issues"] == [] and "prop/oil-can" in {e["id"] for e in show["bible"]["prop"]}
    assert client.post("/olf/delete", json={"path": path, "target": "e02/s09"}).status_code == 400
    gone = client.post("/olf/delete", json={"path": path, "target": SHOT}).json()
    assert gone["deleted"] == [SHOT] and gone["cut"] == 0
    gone = client.post("/olf/delete", json={"path": path, "target": "e02"}).json()
    assert "e02/s03" in gone["deleted"] and "episodes/e02" in gone["files"]
    show = client.get("/olf/project", params={"path": path}).json()
    assert show["issues"] == [] and show["episodes"] == [] and show["shots"] == {}


def test_edit_yaml_routes(client: TestClient) -> None:
    """COREPRODUC-683: read and save a bible entry's YAML; a bad edit is a 400 and saves nothing."""
    path = client.post("/olf/sample").json()["path"]
    shutil.rmtree(path)
    shutil.copytree(SAMPLE, path)
    q = {"path": path, "entry": "prop/bell"}
    source = client.get("/olf/source", params=q).json()
    assert source == {"file": "bible/props/bell/bell.yaml", "text": source["text"]}
    text = source["text"] + "name: Silver bell  # shown in the bible list\n"
    assert client.put("/olf/source", json=q | {"text": text}).json() == {"file": source["file"]}
    assert client.get("/olf/source", params=q).json()["text"] == text
    bad = client.put("/olf/source", json=q | {"text": text + "colour: red\n"})
    assert bad.status_code == 400 and "nothing was saved" in bad.json()["detail"]
    assert client.get("/olf/source", params=q).json()["text"] == text


@pytest.fixture
def held(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """The fake provider waits: ``started`` is set when it has a request, ``go`` lets it answer."""
    held, real = (
        SimpleNamespace(started=threading.Event(), go=threading.Event()),
        MockProvider.submit,
    )

    def slow(self: Any, req: Any) -> Any:
        held.started.set()
        assert held.go.wait(20)
        return real(self, req)

    monkeypatch.setattr(MockProvider, "submit", slow)
    return held


def _renders(client: TestClient, path: str) -> Any:
    """The renders that run: the show and its threads name the same ones."""
    at = {"path": path}
    rows = [
        client.get(route, params=at).json()["renders"] for route in ("/olf/project", "/olf/threads")
    ]
    assert rows[0] == rows[1]
    return rows[0]


def test_the_show_names_the_renders_that_run(
    client: TestClient, tmp_path: Path, held: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A page that loads during a slow render, or that is open in another window, must not offer it
    again (COREPRODUC-1012)."""
    import vinci_olf.render as olf_render

    path, other = client.post("/olf/sample").json()["path"], str(tmp_path / "other")
    shutil.copytree(SAMPLE, other)
    body = {"path": path, "shot": SHOT, "kind": "keyframe"}
    plan, asked = olf_render.plan_render, list[Any]()

    def planned(*args: Any, **kwargs: Any) -> Any:
        asked.append(_renders(client, path))
        return plan(*args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(olf_render, "plan_render", planned)
        assert client.post("/olf/render", json=body | {"dry_run": True}).is_success
    assert asked == [[]] == [_renders(client, path)]  # a price is no render
    done: list[int] = []
    render = threading.Thread(
        target=lambda: done.append(client.post("/olf/render", json=body).status_code)
    )
    render.start()
    assert held.started.wait(20)
    assert _renders(client, path) == [{"shot": SHOT, "kind": "keyframe"}]
    assert _renders(client, other) == []
    real = olf_routes.load

    def ends_meanwhile(*args: Any, **kwargs: Any) -> Any:
        show = real(*args, **kwargs)  # its take is not there yet
        held.go.set()
        render.join(20)
        return show

    with monkeypatch.context() as patch:
        patch.setattr(olf_routes, "load", ends_meanwhile)
        show = client.get("/olf/project", params={"path": path}).json()
    # The show of before the take says that the render runs, so the page asks again.
    assert done == [200] and show["takes"] == {} and len(show["renders"]) == 1
    assert _renders(client, path) == []
    monkeypatch.setattr(MockProvider, "submit", lambda *_: 1 / 0)
    assert client.post("/olf/render", json=body).status_code == 400
    assert _renders(client, path) == []


def test_an_approved_render_runs_for_the_show_too(
    client: TestClient, held: SimpleNamespace
) -> None:
    """Found in the review of COREPRODUC-1012 (0 reports): the show did not name a render that the
    person approved on the Cost report, so its page offered the same paid render again."""
    path = client.post("/olf/sample").json()["path"]
    client.app.state.engine.update_settings(require_approval_over=-1)
    run_id = _park(client, path)
    assert _renders(client, path) == []  # it waits: nothing runs
    approve = threading.Thread(target=lambda: client.post(f"/runs/{run_id}/approve"))
    approve.start()
    assert held.started.wait(20)
    assert _renders(client, path) == [{"shot": SHOT, "kind": "keyframe"}]
    held.go.set()
    approve.join(20)
    assert _renders(client, path) == [] and _takes(path) == ["kf1.yaml"]


@pytest.mark.parametrize("ends", ["refused", "failed", "timeout"])
def test_a_render_that_the_provider_ends_says_why(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, ends: str
) -> None:
    """Bug fixed (since 2026-11-08, found in the review of COREPRODUC-1012, 0 reports): each of
    these was "Internal Server Error" with no reason. A 4xx says that nothing was made, so the page
    asks again with the price. After a timeout nobody knows: the next press goes on with that job."""
    path = client.post("/olf/sample").json()["path"]
    body, sent, submit = {"path": path, "shot": SHOT, "kind": "keyframe"}, [], MockProvider.submit

    def counted(self: Any, req: Any) -> Any:
        sent.append(req)
        if ends == "refused" and len(sent) == 1:
            raise RuntimeError("the provider is down")
        return submit(self, req)

    def ended(self: Any, ref: Any) -> Any:
        if ends == "timeout":
            raise TimeoutError("the provider is down")
        why = VinciError(code=ErrorCode.UNKNOWN, message="the provider is down")
        return JobStatus(state=JobState.FAILED, error=why)

    monkeypatch.setattr(MockProvider, "submit", counted)
    with monkeypatch.context() as patch:
        if ends != "refused":
            patch.setattr(MockProvider, "status", ended)
        no = client.post("/olf/render", json=body)
    assert no.status_code == (502 if ends == "timeout" else 400)
    assert re.fullmatch(r"run \w+ is failed: the provider is down", no.json()["detail"])
    assert _takes(path) == [] and _renders(client, path) == []
    assert client.post("/olf/render", json=body).json()["takes"] == [f"{SHOT}/kf1"]
    assert len(sent) == (1 if ends == "timeout" else 2)


def test_one_failed_render_does_not_end_a_batch(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = client.post("/olf/sample").json()["path"]
    body = {"path": path, "episode": "e02", "mode": "keyframes"}
    jobs = client.post("/olf/batch", json=body | {"dry_run": True}).json()["jobs"]
    first, submit = [job["shot"] for job in jobs if not job.get("error")][0], MockProvider.submit

    def breaks(self: Any, req: Any) -> Any:
        if str(req.inputs["olf_take"]).startswith(f"{first}/"):
            raise RuntimeError("the provider is down")
        return submit(self, req)

    monkeypatch.setattr(MockProvider, "submit", breaks)
    done = client.post("/olf/batch", json=body).json()
    why = [job["error"] for job in done["jobs"] if job["shot"] == first][0]
    assert "is failed: the provider is down" in why
    drawn = {take.rsplit("/", 1)[0] for take in done["takes"]}
    assert drawn == {job["shot"] for job in jobs} - {first} != set()


def test_two_windows_that_start_one_batch_draw_each_shot_once(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Bug fixed (since the first batch, found in two reviews, 0 reports, COREPRODUC-1044): each
    window made its plan before the other one had the shot, so both drew it, and paid."""
    path = client.post("/olf/sample").json()["path"]
    batch = {"path": path, "episode": "e02", "mode": "keyframes", "dry_run": True}
    shots = [job["shot"] for job in client.post("/olf/batch", json=batch).json()["jobs"]]
    submit, answers = MockProvider.submit, []

    def press(shot: str) -> int:
        body = {"path": path, "shot": shot, "kind": "keyframe", "count": 2, "batch": "keyframes"}
        answers.append(client.post("/olf/render", json=body))
        return int(answers[-1].status_code)

    def meanwhile(self: Any, req: Any) -> Any:  # the other window presses while this one draws
        monkeypatch.setattr(MockProvider, "submit", submit)
        assert press(shots[0]) == 412
        return submit(self, req)

    monkeypatch.setattr(MockProvider, "submit", meanwhile)
    assert press(shots[0]) == 200
    assert press(shots[0]) == 412  # its plan is older than the pictures
    assert "another window" in answers[-1].json()["detail"]
    assert press(shots[1]) == 200
    assert len(list(Path(path, "takes").rglob("kf*.yaml"))) == 4
    one = {"path": path, "shot": shots[0], "kind": "keyframe"}
    assert client.post("/olf/render", json=one).status_code == 200  # a person asks for one more


def test_a_file_of_a_person_with_the_planned_name_stays(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A take file that comes during a render, with extensions that are no list of fields: the
    render writes past it."""
    path = client.post("/olf/sample").json()["path"]
    file, submit = Path(path) / "takes" / SHOT / "kf1.yaml", MockProvider.submit
    text = f"id: {SHOT}/kf1\nkind: keyframe\nstatus: draft\nextensions: a note\n"

    def writes(self: Any, req: Any) -> Any:
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        return submit(self, req)

    monkeypatch.setattr(MockProvider, "submit", writes)
    done = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    assert done.json()["takes"] == [f"{SHOT}/kf2"] and file.read_text() == text


def _park(client: TestClient, path: str) -> str:
    """A keyframe render over a spend limit: the daemon parks its run and names it."""
    parked = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    found = re.match(r"run (\w+) is awaiting_approval", parked.json()["detail"])
    assert parked.status_code == 400 and found, parked.json()
    return found[1]


def _takes(path: str) -> list[str]:
    return sorted(f.name for f in (Path(path) / "takes" / SHOT).glob("*.yaml"))


@pytest.mark.parametrize("limit", ["max_cost", "monthly_cap", "require_approval_over"])
def test_an_approved_render_records_its_take_once(client: TestClient, limit: str) -> None:
    """Approve on Cost report writes the parked render's take in the show (COREPRODUC-804)."""
    from vinci_olf.render import record_parked

    path = client.post("/olf/sample").json()["path"]
    engine = client.app.state.engine
    if limit == "max_cost":  # the show's own limit (extensions.x-router.max_cost_usd)
        scene = Path(path) / "episodes/e02/scenes/s03.yaml"
        text = scene.read_text().replace(
            "    props: [prop/brass-key]\n",
            "    props: [prop/brass-key]\n    extensions: { x-router: { max_cost_usd: -1 } }\n",
            1,
        )
        scene.write_text(text)
    else:  # $0 in demo mode: a limit below 0 makes every run wait, as the #828 check did
        engine.update_settings(**{("monthly_cap_usd" if limit == "monthly_cap" else limit): -1})
    run_id = _park(client, path)
    assert _takes(path) == [] and client.get(f"/runs/{run_id}").json()["olf"]["path"] == path
    done = client.post(f"/runs/{run_id}/approve").json()
    assert done["state"] == "completed" and done["olf"]["recorded"] is True
    assert done["olf"]["takes"] == [f"{SHOT}/kf1"] and _takes(path) == ["kf1.yaml"]
    take = client.get("/olf/project", params={"path": path}).json()["takes"][f"{SHOT}/kf1"]
    assert take["kind"] == "keyframe" and take["status"] == "draft"
    # A second completion event, a show load or a second click records nothing more.
    assert record_parked(engine, run_id) == []
    assert client.post(f"/runs/{run_id}/approve").status_code == 409
    client.get("/olf/project", params={"path": path})
    assert _takes(path) == ["kf1.yaml"]


def test_a_cancelled_render_records_nothing(client: TestClient) -> None:
    path = client.post("/olf/sample").json()["path"]
    client.app.state.engine.update_settings(require_approval_over=-1)
    run_id = _park(client, path)
    assert client.post(f"/runs/{run_id}/cancel").json()["state"] == "cancelled"
    assert client.get("/olf/project", params={"path": path}).json()["takes"] == {}
    assert _takes(path) == []


def test_a_restart_records_an_approved_render_once(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The run completes but the daemon stops before the record (or during it): the next show
    load after a restart writes the take, with the IDs it claimed, once."""
    import vinci_olf.render as olf_render

    path = client.post("/olf/sample").json()["path"]
    engine = client.app.state.engine
    engine.update_settings(require_approval_over=-1)
    first, second = _park(client, path), _park(client, path)  # both planned kf1
    assert engine.approve_run(first)["state"] == "completed"  # no record: the daemon stopped
    calls = []

    def crash(*args: Any, **kwargs: Any) -> list[str]:
        calls.append(args)
        raise OSError("the daemon stopped mid-record")

    monkeypatch.setattr(olf_render, "record_render", crash)
    assert client.post(f"/runs/{second}/approve").json()["olf"].get("recorded") is None
    claimed = engine.store.get_run(second)["olf"]
    assert claimed["claimed"] and claimed["job"]["ids"]["keyframe"] == f"{SHOT}/kf1"
    monkeypatch.undo()
    restarted = Engine(tmp_path / "home")  # a new daemon on the same $VINCI_HOME
    again = TestClient(create_app(restarted))
    show = again.get("/olf/project", params={"path": path}).json()
    # Each run keeps its own take: the first one moved past the ID the second one claimed.
    assert sorted(show["takes"]) == [f"{SHOT}/kf1", f"{SHOT}/kf2"]
    assert restarted.store.get_run(first)["olf"]["takes"] == [f"{SHOT}/kf2"]
    assert restarted.store.get_run(second)["olf"]["takes"] == [f"{SHOT}/kf1"]
    again.get("/olf/project", params={"path": path})
    assert _takes(path) == ["kf1.yaml", "kf2.yaml"] and len(calls) == 1


def test_a_render_skips_take_ids_an_approved_render_claimed(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An approved render claims kf1 and kf2, then stops before it writes a file. A new render
    comes next: it takes kf3, not kf1, and the retry writes kf1 and kf2 and leaves kf3 alone
    (CodeRabbit on #830)."""
    import vinci_olf.render as olf_render

    path = client.post("/olf/sample").json()["path"]
    engine = client.app.state.engine
    engine.update_settings(require_approval_over=-1)
    parked = client.post(
        "/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe", "count": 2}
    )
    run_id = re.match(r"run (\w+) is", parked.json()["detail"])[1]

    def stop(*args: Any, **kwargs: Any) -> list[str]:
        raise OSError("the daemon stopped mid-record")

    monkeypatch.setattr(olf_render, "record_render", stop)
    assert client.post(f"/runs/{run_id}/approve").json()["olf"].get("recorded") is None
    monkeypatch.undo()
    assert _takes(path) == []  # kf1 and kf2 claimed, no file yet
    engine.update_settings(require_approval_over=1000)  # a render under the limit
    done = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    assert done.json()["takes"] == [f"{SHOT}/kf3"]  # not kf1: the parked run holds kf1, kf2
    mine = (Path(path) / "takes" / SHOT / "kf3.yaml").read_text()
    client.get("/olf/project", params={"path": path})  # the retry
    assert _takes(path) == ["kf1.yaml", "kf2.yaml", "kf3.yaml"]
    assert (Path(path) / "takes" / SHOT / "kf3.yaml").read_text() == mine
    assert engine.store.get_run(run_id)["olf"]["takes"] == [f"{SHOT}/kf1", f"{SHOT}/kf2"]


def test_lock_file_writers_do_not_drop_each_others_entries(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two threads add lock entries at once (a render and an approved render's record): both
    stay in assets/lock.yaml (CodeRabbit on #830). A slow write makes the overlap certain."""
    import threading
    import time

    import vinci_olf.project as olf_project
    from vinci_olf.project import load

    path = client.post("/olf/sample").json()["path"]
    real = olf_project.write

    def slow(doc: Any, dest: Path) -> None:
        time.sleep(0.3)  # both threads have read the file before either writes
        real(doc, dest)

    monkeypatch.setattr(olf_project, "write", slow)
    row = {"uri": "takes/x.png", "sha256": "0" * 64, "mime": "image/png"}
    threads = [
        threading.Thread(target=load(path).add_to_lock, args=({f"asset/{n * 64}": row},))
        for n in ("a", "b")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert {f"asset/{'a' * 64}", f"asset/{'b' * 64}"} <= set(load(path).lock)


@pytest.mark.parametrize("count", [1, 2])
def test_an_approval_during_a_render_keeps_both_takes(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, count: int
) -> None:
    """A render plans kf1 (and kf2 with count 2). While it runs, an approved render claims kf1
    (nothing is on disk yet) and writes it. The render then writes past kf1 and never over its
    own other variation: kf2, or kf3 and kf2 (CodeRabbit on #830)."""
    from vinci_olf.render import record_parked

    path = client.post("/olf/sample").json()["path"]
    engine = client.app.state.engine
    engine.update_settings(require_approval_over=-1)
    parked = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    waiting = re.match(r"run (\w+) is", parked.json()["detail"])[1]
    engine.update_settings(require_approval_over=1000)
    real = engine.accept_run

    def approve_meanwhile(*args: Any, **kwargs: Any) -> dict[str, Any]:
        engine.approve_run(waiting)  # what POST /runs/{id}/approve does
        assert record_parked(engine, waiting) == [f"{SHOT}/kf1"]
        return real(*args, **kwargs)

    monkeypatch.setattr(engine, "accept_run", approve_meanwhile)
    render = {"path": path, "shot": SHOT, "kind": "keyframe", "count": count}
    done = client.post("/olf/render", json=render).json()["takes"]
    mine = [f"{SHOT}/kf2"] if count == 1 else [f"{SHOT}/kf3", f"{SHOT}/kf2"]
    assert done == mine  # planned kf1 (and kf2): kf1 is the approval's now
    show = client.get("/olf/project", params={"path": path}).json()
    assert sorted(show["takes"]) == sorted([f"{SHOT}/kf1", *mine])
    assert len({show["takes"][take]["output"] for take in mine}) == count  # two files, not one
    owners = {
        take: show["takes"][take].get("extensions", {}).get("x-vinci", {}).get("run")
        for take in show["takes"]
    }
    assert owners[f"{SHOT}/kf1"] == waiting
    assert {owners[take] for take in mine} - {None, waiting} and len({owners[t] for t in mine}) == 1


def test_a_retry_reuses_the_ids_a_moved_record_chose(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An approved render claims kf1 and stops before it writes. A render that had planned kf1
    writes it. The approved render's retry moves to kf2, writes kf2, then fails at the lock
    file. The next retry writes kf2 again, not a third take kf3 (CodeRabbit on #830)."""
    import vinci_olf.render as olf_render
    from vinci_olf.project import Project
    from vinci_olf.render import record_parked

    path = client.post("/olf/sample").json()["path"]
    engine = client.app.state.engine
    engine.update_settings(require_approval_over=-1)
    parked = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    waiting = re.match(r"run (\w+) is", parked.json()["detail"])[1]
    engine.update_settings(require_approval_over=1000)
    real = engine.accept_run

    def claim_meanwhile(*args: Any, **kwargs: Any) -> dict[str, Any]:
        engine.approve_run(waiting)
        with monkeypatch.context() as m:  # the claim is saved, then the record stops
            m.setattr(olf_render, "record_render", lambda *a, **k: 1 / 0)
            assert record_parked(engine, waiting) == []
        return real(*args, **kwargs)

    monkeypatch.setattr(engine, "accept_run", claim_meanwhile)
    done = client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    assert done.json()["takes"] == [f"{SHOT}/kf1"]  # it planned kf1 before the claim
    with monkeypatch.context() as m:  # the retry writes kf2, then the lock file fails
        m.setattr(Project, "add_to_lock", lambda *a, **k: 1 / 0)
        assert record_parked(engine, waiting) == []
    assert _takes(path) == ["kf1.yaml", "kf2.yaml"]
    assert client.get("/olf/project", params={"path": path}).json()["takes"]  # the next retry
    assert _takes(path) == ["kf1.yaml", "kf2.yaml"]
    assert engine.store.get_run(waiting)["olf"]["takes"] == [f"{SHOT}/kf2"]


def test_script_body_keeps_copy_on_the_wire_without_a_shadow_warning(client: TestClient) -> None:
    """COREPRODUC-834: a ``copy`` field shadowed ``BaseModel.copy`` and warned at every daemon start.
    The field is ``copy_prompt`` now, still ``copy`` in JSON and in /openapi.json."""
    import subprocess
    import sys

    from vinci_daemon.olf_routes import ScriptBody

    started = subprocess.run(
        [sys.executable, "-W", "error::UserWarning", "-c", "import vinci_daemon.olf_routes"],
        capture_output=True,
        text=True,
    )
    assert started.returncode == 0, started.stderr
    assert ScriptBody.model_validate({"copy": True}).copy_prompt is True
    assert ScriptBody().model_dump(by_alias=True)["copy"] is False
    schema = client.get("/openapi.json").json()["components"]["schemas"]["ScriptBody"]
    assert "copy" in schema["properties"] and "copy_prompt" not in schema["properties"]


def test_create_app_defers_vinci_olf(tmp_path: Path) -> None:
    """The /olf routes are listed, but vinci_olf loads on the first /olf call (~35 ms of start)."""
    import os
    import subprocess
    import sys

    code = (
        "import sys; from vinci_daemon.app import create_app; app = create_app();"
        "assert any(p.startswith('/olf/') for p in app.openapi()['paths']);"
        "assert 'vinci_olf' not in sys.modules and 'jsonschema' not in sys.modules"
    )
    env = {**os.environ, "VINCI_HOME": str(tmp_path)}
    subprocess.run([sys.executable, "-W", "ignore", "-c", code], check=True, env=env)


def test_two_cut_changes_at_one_moment_keep_both(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two windows send the revision that both saw: the later one hears 409, and nothing is lost."""
    path = client.post("/olf/sample").json()["path"]
    client.post("/olf/render", json={"path": path, "shot": SHOT, "kind": "keyframe"})
    take = next(key for key in load(path).of_kind("take") if key.startswith(SHOT))
    set_cut(load(path), "e02", [{"take": take}, {"take": take}])
    seen = client.get("/olf/cut", params={"path": path, "episode": "e02"}).json()["revision"]
    both, real = threading.Barrier(2), olf_routes.change_cut

    def slow(*args: Any, **kwargs: Any) -> Any:
        with contextlib.suppress(threading.BrokenBarrierError):
            both.wait(0.5)  # with no lock, both requests have loaded the show here
        return real(*args, **kwargs)

    monkeypatch.setattr(olf_routes, "change_cut", slow)

    def change(clip: int) -> int:
        body = {"path": path, "episode": "e02", "clip": clip, "revision": seen}
        return client.patch("/olf/cut", json=body | {"fields": {"transition": "fade"}}).status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(change, (0, 1))) == [200, 409]


def test_a_website_gets_nothing_without_a_bridge_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A page that the person has open cannot read a show or start a render (review 2026-12-23)."""
    monkeypatch.delenv("VINCI_BRIDGE_TOKEN", raising=False)
    path = client.post("/olf/sample").json()["path"]
    body = {"path": path, "shot": SHOT, "kind": "keyframe", "dry_run": True}
    ask = {"access-control-request-method": "POST"}
    for far in (
        "https://evil.example",
        "null",
        "http://8.8.8.8",
        "http://[",
        "chrome-extension://abcdef",
    ):
        page = {"origin": far}
        assert client.post("/olf/render", json=body, headers=page).status_code == 403
        assert client.get("/olf/shows", headers=page).status_code == 403
        assert client.options("/olf/render", headers=page | ask).status_code == 403
    # A website that points its own name at this computer sends no foreign origin.
    assert client.get("/olf/shows", headers={"host": "evil.example:4310"}).status_code == 403
    # The same through the port of the Studio, which passes the request on (COREPRODUC-928).
    passed = {"host": "127.0.0.1:4310", "x-forwarded-host": "evil.example:4311"}
    assert client.get("/olf/shows", headers=passed).status_code == 403
    both = passed | {"x-forwarded-host": "localhost:4311, evil.example"}
    assert client.get("/olf/shows", headers=both).status_code == 403
    passed["x-forwarded-host"] = "localhost:4311"
    assert client.get("/olf/shows", headers=passed).status_code == 200
    for near in (
        "http://localhost:4311",
        "http://127.0.0.1:4311",
        "http://[::1]:4311",
        "http://studio.lan",
    ):
        assert client.post("/olf/render", json=body, headers={"origin": near}).status_code == 200
    for near in (
        "192.168.1.20:4310",
        "100.101.2.3:4310",
        "studio.local:4310",
        "mac.home:4310",
        "[::1]:4310",
    ):
        assert client.get("/olf/shows", headers={"host": near}).status_code == 200
    tailnet = {"origin": "https://mac.tail1234.ts.net"}  # a public name can be anyone's: say it
    assert "VINCI_ALLOWED_HOSTS" in client.post("/olf/render", json=body, headers=tailnet).text
    monkeypatch.setenv("VINCI_ALLOWED_HOSTS", "mac.fritz.box, mac.tail1234.ts.net")
    assert client.post("/olf/render", json=body, headers=tailnet).status_code == 200
    assert client.get("/olf/shows", headers={"host": "mac.fritz.box:4310"}).status_code == 200
    assert client.get("/olf/shows", headers={"host": "x.mac.fritz.box"}).status_code == 403
    monkeypatch.delenv("VINCI_ALLOWED_HOSTS")
    monkeypatch.setenv("VINCI_PUBLIC_BASE_URL", tailnet["origin"])
    assert client.post("/olf/render", json=body, headers=tailnet).status_code == 200

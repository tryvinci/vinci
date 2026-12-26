from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from vinci_daemon.app import create_app
from vinci_runtime.engine import Engine


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("VINCI_HOME", str(tmp_path))
    monkeypatch.setenv("VINCI_SKIP_HOME_LOCK", "1")
    engine = Engine(tmp_path)
    engine.init_home(demo=True)
    return TestClient(create_app(engine))


def test_a_file_gives_the_part_that_a_range_asks_for(client: TestClient) -> None:
    """WebKit plays no video without the parts, also on the Assets page (COREPRODUC-989)."""
    res = client.post(
        "/runs",
        json={"skill": "@tryvinci/image-generate", "inputs": {"prompt": "cube"}},
    )
    assert res.status_code == 200
    item = client.get("/library").json()["items"][0]
    for file in (f"/assets/{res.json()['outputs'][0]}/file", f"/library/items/{item['id']}/file"):
        full = client.get(file)
        assert full.status_code == 200
        assert full.headers.get("accept-ranges") == "bytes"
        ranged = client.get(file, headers={"Range": "bytes=0-3"})
        assert ranged.status_code == 206
        assert ranged.headers["content-range"] == f"bytes 0-3/{len(full.content)}"
        assert ranged.content == full.content[:4]

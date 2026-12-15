"""Studio boot (COREPRODUC-847): the small GET /routes probe and the ETag of GET /models."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from vinci_daemon.app import create_app
from vinci_runtime.engine import Engine


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("VINCI_ALLOW_LIVE_SPEND", raising=False)
    engine = Engine(tmp_path / "home")
    engine.init_home(demo=True)
    return TestClient(create_app(engine))


def test_routes_lists_the_openapi_paths(client: TestClient) -> None:
    small = client.get("/routes")
    full = client.get("/openapi.json")
    assert small.json()["paths"].keys() == full.json()["paths"].keys()
    assert {"/models", "/routes", "/runs"} <= small.json()["paths"].keys()
    assert small.headers["cache-control"] == "public, max-age=300"
    assert len(small.content) * 10 < len(full.content)  # the point: a fraction of the spec


def test_models_answer_304_when_the_etag_is_unchanged(client: TestClient) -> None:
    first = client.get("/models")
    etag = first.headers["etag"]
    assert first.status_code == 200 and first.json()["models"] and first.headers["cache-control"] == "private, no-cache"
    again = client.get("/models", headers={"If-None-Match": f'W/"other", {etag}'})
    assert again.status_code == 304 and again.content == b"" and again.headers["etag"] == etag
    other = client.get("/models", params={"capability": "image"})  # another list, another tag
    assert other.status_code == 200 and other.headers["etag"] != etag

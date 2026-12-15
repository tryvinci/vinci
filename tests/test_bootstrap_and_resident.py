"""Studio boot in one call (COREPRODUC-842) and the resident daemon wiring (COREPRODUC-843).

GET /bootstrap, the fingerprint and busy flag on GET /healthz, and the idle-exit clock that every
request but a health probe restarts.
"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from vinci_daemon import app as daemon_app
from vinci_daemon.app import create_app
from vinci_runtime.engine import Engine

BOOT_KEYS = {
    "doctor", "models", "skills", "templates", "presets", "settings", "routes",
    "projects", "picked_project", "board", "board_rev", "runs", "assets",
}


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("VINCI_ALLOW_LIVE_SPEND", raising=False)
    monkeypatch.delenv("VINCI_STUDIO_BOOTSTRAP", raising=False)
    monkeypatch.delenv("VINCI_DAEMON_FINGERPRINT", raising=False)
    engine = Engine(tmp_path / "home")
    engine.init_home(demo=True)
    return TestClient(create_app(engine))


def test_bootstrap_answers_the_whole_start_in_one_call(client: TestClient) -> None:
    started = time.perf_counter()
    body = client.get("/bootstrap").json()
    print(f"daemon_bootstrap_ms={(time.perf_counter() - started) * 1000:.1f}")
    assert BOOT_KEYS <= body.keys()
    assert body["picked_project"] == "default" and body["board"] is None and body["board_rev"] == 0
    assert body["models"] == client.get("/models").json()["models"]
    assert body["skills"] == client.get("/skills").json()["skills"]
    doctor = client.get("/doctor").json()
    assert body["doctor"].keys() == doctor.keys() and body["doctor"]["limits"] == doctor["limits"]  # disk_free_bytes moves
    assert body["runs"] == client.get("/runs", params={"project": "default"}).json()["runs"]
    assert body["assets"] == client.get("/assets", params={"project": "default"}).json()["assets"]


def test_bootstrap_opens_the_asked_project_only_when_it_is_open(client: TestClient) -> None:
    other = client.post("/projects", json={"name": "Second"}).json()
    client.put(f"/projects/{other['id']}/board", json={"board": {"pages": [1]}, "board_rev": 0})
    body = client.get("/bootstrap", params={"project": other["id"]}).json()
    assert body["picked_project"] == other["id"] and body["board"] == {"pages": [1]} and body["board_rev"] == 1
    assert client.get("/bootstrap", params={"project": "nope"}).json()["picked_project"] == "default"
    client.patch(f"/projects/{other['id']}", json={"archived": True})
    assert client.get("/bootstrap", params={"project": other["id"]}).json()["picked_project"] == "default"


def test_routes_list_bootstrap_only_on_opt_in(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # The local e2e specs intercept /doctor, /models and /runs: the Studio must not boot from /bootstrap there.
    assert "/bootstrap" not in client.get("/routes").json()["paths"]
    assert "/bootstrap" not in client.get("/openapi.json").json()["paths"]
    monkeypatch.setenv("VINCI_STUDIO_BOOTSTRAP", "1")
    assert "/bootstrap" in client.get("/routes").json()["paths"]
    assert "/bootstrap" in client.get("/bootstrap").json()["routes"]


def test_healthz_carries_the_fingerprint_and_busy(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    health = client.get("/healthz").json()
    assert health["status"] == "ok" and len(health["fingerprint"]) == 16 and health["busy"] == "0"
    monkeypatch.setattr(daemon_app, "_has_active_work", lambda eng: True)
    assert client.get("/healthz").json()["busy"] == "1"


def test_busy_reads_queued_or_running_jobs_and_runs(client: TestClient) -> None:
    eng = client.app.state.engine
    assert daemon_app._has_active_work(eng) is False
    eng.store.put_run("r1", {"id": "r1"}, "running")
    assert daemon_app._has_active_work(eng) is True
    eng.store.put_run("r1", {"id": "r1"}, "completed")
    assert daemon_app._has_active_work(eng) is False


def test_requests_restart_the_idle_clock_but_health_probes_do_not(client: TestClient) -> None:
    idle = client.app.state.idle_exit
    idle._last -= 100  # noqa: SLF001 - pretend the daemon sat idle
    client.get("/healthz")
    assert idle.idle_for() >= 100  # a poll alone does not keep the daemon up
    client.get("/routes")
    assert idle.idle_for() < 5

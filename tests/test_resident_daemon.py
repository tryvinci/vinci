"""Resident daemon helpers (COREPRODUC-843): fingerprint, idle exit, launchd plist, probe."""

from __future__ import annotations

import json
import plistlib
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from vinci_daemon import resident


def test_fingerprint_is_stable_and_env_override_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(resident.FINGERPRINT_ENV, raising=False)
    first = resident.daemon_fingerprint()
    assert first == resident.daemon_fingerprint()
    assert len(first) == 16 and int(first, 16) >= 0
    monkeypatch.setenv(resident.FINGERPRINT_ENV, "0.1.0+42")
    assert resident.daemon_fingerprint() == "0.1.0+42"


def test_idle_seconds_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(resident.IDLE_EXIT_ENV, "90")
    assert resident.idle_seconds_from_env() == 90
    for bad in ("nope", "-5"):
        monkeypatch.setenv(resident.IDLE_EXIT_ENV, bad)
        assert resident.idle_seconds_from_env(7) == 7


def test_idle_exit_waits_for_quiet_and_no_jobs() -> None:
    now = [0.0]
    ctl = resident.IdleExitController(clock=lambda: now[0])
    busy = [False]
    now[0] = 50
    assert not ctl.should_exit(60, lambda: busy[0])  # recently active
    ctl.touch()
    now[0] = 100
    assert not ctl.should_exit(60, lambda: busy[0])  # touched at 50
    busy[0] = True
    now[0] = 500
    assert not ctl.should_exit(60, lambda: busy[0])  # paid job in flight: never exit
    busy[0] = False
    now[0] = 530
    assert not ctl.should_exit(60, lambda: busy[0])  # clock restarted when the job was seen
    now[0] = 561
    assert ctl.should_exit(60, lambda: busy[0])
    assert not ctl.should_exit(0, lambda: False)  # 0 disables idle exit


def test_idle_exit_treats_busy_errors_as_busy() -> None:
    now = [0.0]
    ctl = resident.IdleExitController(clock=lambda: now[0])
    now[0] = 1000

    def broken() -> bool:
        raise RuntimeError("boom")

    assert not ctl.should_exit(1, broken)


def test_idle_exit_thread_fires_once() -> None:
    fired = threading.Event()
    calls: list[int] = []
    ctl = resident.IdleExitController()

    def on_idle() -> None:
        calls.append(1)
        fired.set()

    ctl.start(0.05, on_idle, lambda: False, poll_seconds=0.01)
    assert fired.wait(2)
    ctl.stop()
    assert calls == [1] and ctl.fired


def test_idle_exit_thread_holds_while_busy() -> None:
    fired = threading.Event()
    ctl = resident.IdleExitController()
    ctl.start(0.05, fired.set, lambda: True, poll_seconds=0.01)
    assert not fired.wait(0.3)
    ctl.stop()


def test_launchd_plist_is_valid(tmp_path: Path) -> None:
    xml = resident.render_launchd_plist(
        "/opt/py/bin/python3", 4311, tmp_path / "home", tmp_path / "logs", extra_args=["--x"]
    )
    spec = plistlib.loads(xml.encode())
    assert spec["Label"] == resident.DEFAULT_LABEL
    assert spec["ProgramArguments"] == [
        "/opt/py/bin/python3", "-m", "vinci_daemon.app", "--host", "127.0.0.1", "--port", "4311",
        "--x",
    ]
    assert spec["RunAtLoad"] is False and spec["KeepAlive"] is False
    assert spec["EnvironmentVariables"] == {
        "VINCI_HOME": str(tmp_path / "home"),
        "VINCI_DAEMON_PORT": "4311",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    assert spec["StandardOutPath"] == str(tmp_path / "logs" / "daemon.out.log")
    assert spec["StandardErrorPath"] == str(tmp_path / "logs" / "daemon.err.log")
    assert "TOKEN" not in xml


def test_install_and_uninstall_agent(tmp_path: Path) -> None:
    agents = tmp_path / "LaunchAgents"
    kw = {"label": "com.example.test", "launch_agents_dir": agents}
    dry = resident.install_launchd_agent("/py", 4400, tmp_path, tmp_path / "logs", dry_run=True, **kw)
    assert not dry.exists()
    path = resident.install_launchd_agent("/py", 4400, tmp_path, tmp_path / "logs", **kw)
    assert path == agents / "com.example.test.plist"
    assert plistlib.loads(path.read_bytes())["ProgramArguments"][-1] == "4400"
    assert (path.stat().st_mode & 0o777) == 0o644 and (tmp_path / "logs").is_dir()
    assert resident.uninstall_launchd_agent(dry_run=True, **kw) and path.exists()
    assert resident.uninstall_launchd_agent(**kw) and not path.exists()
    assert not resident.uninstall_launchd_agent(**kw)


@pytest.fixture
def health_server() -> Iterator[tuple[str, dict[str, object]]]:
    body: dict[str, object] = {"status": "ok", "fingerprint": "abc"}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            data = json.dumps(body).encode()
            self.send_response(200 if self.path == "/healthz" else 404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}", body
    server.shutdown()
    server.server_close()


def test_probe_ready_stale_down(health_server: tuple[str, dict[str, object]]) -> None:
    url, body = health_server
    state, payload = resident.probe_resident(url, "abc")
    assert state == "ready" and payload["status"] == "ok"
    assert resident.probe_resident(url + "/", "new")[0] == "stale"
    body.pop("fingerprint")
    assert resident.probe_resident(url, "abc")[0] == "stale"  # pre-fingerprint daemon
    assert resident.probe_resident("http://127.0.0.1:9", "abc") == ("down", {})

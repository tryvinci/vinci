from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "dist" / "studio-bundle"


@pytest.fixture(scope="module")
def studio_bundle() -> Path:
    if not (BUNDLE / "server.js").is_file():
        subprocess.run(
            ["/bin/bash", "scripts/mac/prepare-studio-bundle.sh"],
            cwd=ROOT,
            check=True,
            # Writes dist/studio-bundle + dist/notices (build output, not in git).
            env={**os.environ, "NODE_ENV": "production"},
        )
    return BUNDLE


@contextmanager
def _studio_on(daemon: type[BaseHTTPRequestHandler], bundle: Path) -> Iterator[str]:
    """The bundled Studio, as `vinci studio` starts it, on a small daemon of the test. Gives its address."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), daemon)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = {"PORT": str(port), "HOSTNAME": "127.0.0.1", "VINCI_STUDIO_USE_REWRITE": "1"}
    env["VINCI_DAEMON_URL"] = f"http://127.0.0.1:{server.server_port}"
    studio = subprocess.Popen([shutil.which("node") or "node", "server.js"], cwd=bundle, env=env)
    try:
        for _ in range(40):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                time.sleep(0.2)
        yield f"http://127.0.0.1:{port}"
    finally:
        studio.terminate()
        studio.wait(timeout=10)
        server.shutdown()


def test_the_proxy_tells_the_daemon_which_name_the_browser_used(studio_bundle: Path) -> None:
    """`vinci studio` runs the bundle with no bridge token: the daemon refuses a website by these
    two headers, which the proxy dropped before (COREPRODUC-928)."""
    seen: list[tuple[str | None, str | None]] = []

    class Daemon(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            seen.append((self.headers["x-forwarded-host"], self.headers["origin"]))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *_: object) -> None:
            pass

    page = {"Host": "evil.example", "X-Forwarded-Host": "localhost", "Origin": "https://evil.example"}
    with _studio_on(Daemon, studio_bundle) as studio:
        httpx.post(f"{studio}/vinci-api/runs", headers=page, timeout=30.0)
    assert seen == [("evil.example", "https://evil.example")]


def test_a_video_that_the_browser_stops_also_stops_at_the_daemon(studio_bundle: Path) -> None:
    """Without it each one kept a connection and 1 MB of network memory: the whole Mac got slow (COREPRODUC-991)."""
    stopped = threading.Event()

    class Daemon(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200)
            self.end_headers()
            try:
                while True:
                    self.wfile.write(bytes(65536))
            except OSError:
                stopped.set()

        def log_message(self, *_: object) -> None:
            pass

    with _studio_on(Daemon, studio_bundle) as studio:
        with httpx.stream("GET", f"{studio}/vinci-api/assets/a/file", timeout=10.0) as video:
            assert len(next(video.iter_raw())) > 0
            assert not stopped.is_set()
        assert stopped.wait(10)


def test_proxy_requires_session_cookie(studio_bundle: Path, tmp_path: Path) -> None:
    env = os.environ.copy()
    env["VINCI_HOME"] = str(tmp_path)
    env["VINCI_SKIP_HOME_LOCK"] = "1"
    env["VINCI_BRIDGE_TOKEN"] = "bridge-secret-test"
    env["VINCI_ALLOW_LIVE_SPEND"] = "0"
    daemon_cmd = [
        sys.executable,
        "-m",
        "vinci_daemon.app",
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        "--desktop",
        "--launch-nonce",
        "n1",
    ]
    daemon = subprocess.Popen(
        daemon_cmd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    studio = None
    try:
        port = None
        collected = ""
        deadline = time.time() + 20
        while time.time() < deadline and port is None:
            if daemon.poll() is not None:
                raise AssertionError(daemon.stderr.read() if daemon.stderr else "daemon died")
            if daemon.stdout:
                chunk = daemon.stdout.read(1)
                if chunk:
                    collected += chunk
                    match = re.search(r"READY (\d+) ([^\s]+)\n", collected)
                    if match:
                        port = int(match.group(1))
            time.sleep(0.05)
        assert port is not None
        session = "studio-session-secret"
        studio_env = {
            "PORT": "4394",
            "HOSTNAME": "127.0.0.1",
            "NODE_ENV": "production",
            "VINCI_DAEMON_URL": f"http://127.0.0.1:{port}",
            "VINCI_BRIDGE_TOKEN": "bridge-secret-test",
            "VINCI_STUDIO_SESSION": session,
            "VINCI_STUDIO_HOST": "127.0.0.1:4394",
            "VINCI_STUDIO_ORIGIN": "http://127.0.0.1:4394",
            "VINCI_LAUNCH_NONCE": "n1",
        }
        node = shutil.which("node") or "node"
        studio = subprocess.Popen(
            [node, "server.js"],
            cwd=studio_bundle,
            env=studio_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        base = "http://127.0.0.1:4394"
        for _ in range(40):
            try:
                if httpx.get(base + "/", timeout=1.0).status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.2)
        denied = httpx.get(base + "/vinci-api/settings", timeout=2.0)
        assert denied.status_code == 401
        readiness_no_bridge = httpx.get(base + "/api/studio-readiness", timeout=2.0)
        assert readiness_no_bridge.status_code == 401
        readiness_bridge = httpx.get(
            base + "/api/studio-readiness",
            headers={"X-Vinci-Bridge-Token": "bridge-secret-test"},
            timeout=2.0,
        )
        assert readiness_bridge.status_code == 200
        body = readiness_bridge.json()
        assert body.get("launch_nonce") == "n1"
        assert body.get("proof")
        readiness_cookie_only = httpx.get(
            base + "/api/studio-readiness",
            headers={"Cookie": f"vinci_studio_session={session}"},
            timeout=2.0,
        )
        assert readiness_cookie_only.status_code == 401
        host_bad = httpx.get(
            base + "/vinci-api/settings",
            headers={"Host": "evil.example", "Cookie": f"vinci_studio_session={session}"},
            timeout=2.0,
        )
        assert host_bad.status_code == 403
        ok = httpx.get(
            base + "/vinci-api/settings",
            headers={"Cookie": f"vinci_studio_session={session}"},
            timeout=2.0,
        )
        assert ok.status_code == 200
        cross = httpx.post(
            base + "/vinci-api/assets",
            headers={"Origin": "https://evil.example", "Cookie": f"vinci_studio_session={session}"},
            files={"file": ("x.png", b"\x89PNG\r\n", "image/png")},
            timeout=5.0,
        )
        assert cross.status_code == 403
        patch_cross = httpx.patch(
            base + "/vinci-api/settings",
            headers={
                "Origin": "https://evil.example",
                "Cookie": f"vinci_studio_session={session}",
                "Content-Type": "application/json",
            },
            content=b"{}",
            timeout=5.0,
        )
        assert patch_cross.status_code == 403
        # COREPRODUC-710: an upload over 10 MB passes the bundled proxy whole. With the old
        # middleware.ts, Next.js cut the body at 10 MB and the request hung.
        big = bytes(range(256)) * (40 * 4096)  # 40 MiB
        upload = httpx.post(
            base + "/vinci-api/assets",
            headers={"Origin": "http://127.0.0.1:4394", "Cookie": f"vinci_studio_session={session}"},
            files={"file": ("clip.mp4", big, "video/mp4")},
            timeout=120.0,
        )
        assert upload.status_code == 200, upload.text[:300]
        assert upload.json()["bytes"] == len(big)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            free_port = sock.getsockname()[1]
        no_host_env = dict(studio_env)
        no_host_env["PORT"] = str(free_port)
        no_host_env["VINCI_STUDIO_ORIGIN"] = f"http://127.0.0.1:{free_port}"
        no_host_env.pop("VINCI_STUDIO_HOST", None)
        studio_no_host = subprocess.Popen(
            [node, "server.js"],
            cwd=studio_bundle,
            env=no_host_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        base2 = f"http://127.0.0.1:{free_port}"
        try:
            for _ in range(40):
                try:
                    if httpx.get(base2 + "/", timeout=1.0).status_code == 200:
                        break
                except httpx.HTTPError:
                    time.sleep(0.2)
            missing_host = httpx.get(
                base2 + "/vinci-api/settings",
                headers={"Cookie": f"vinci_studio_session={session}"},
                timeout=2.0,
            )
            assert missing_host.status_code == 503
        finally:
            studio_no_host.terminate()
            studio_no_host.wait(timeout=10)
    finally:
        if studio is not None:
            studio.terminate()
            studio.wait(timeout=10)
        daemon.terminate()
        daemon.wait(timeout=10)

"""`vinci studio` picks how to start the TypeScript Studio (apps/cli/src/index.ts ensureStudioTs).

First match wins: a fresh standalone bundle, then `next start` on a fresh .next/BUILD_ID (from
`make build-studio`), then `next dev --turbopack`. A build older than any Studio source file
counts as stale. COREPRODUC-848.

Each case copies the built CLI into a temp tree (it resolves the Studio relative to itself),
puts a fake `npx` first on PATH and a stub daemon on a free port, and reads what was started.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CLI_SRC = ROOT / "apps/cli/src/index.ts"
CLI_DIST = ROOT / "apps/cli/dist/index.js"
NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")

# A fake Studio server: logs how it was started, then answers 200 on $PORT.
FAKE_NPX = """#!{python}
import http.server, json, os, sys
with open(os.environ["FAKE_STUDIO_LOG"], "a") as log:
    log.write(json.dumps(["npx", *sys.argv[1:]]) + "\\n")
http.server.ThreadingHTTPServer(("127.0.0.1", int(os.environ["PORT"])), http.server.SimpleHTTPRequestHandler).serve_forever()
"""
FAKE_BUNDLE = """
const fs = require("node:fs"), http = require("node:http");
fs.appendFileSync(process.env.FAKE_STUDIO_LOG, JSON.stringify(["bundle"]) + "\\n");
http.createServer((_, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");
"""


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class _Healthz(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 (http.server API)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"ok": true}')

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture(scope="module")
def daemon_url() -> Iterator[str]:
    """A stub daemon that answers /healthz, so the CLI never starts a real one."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Healthz)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()


@pytest.fixture(scope="module")
def cli_js() -> Path:
    """The built CLI, rebuilt when missing or older than its source (as scripts/vinci does)."""
    if not CLI_DIST.exists() or CLI_SRC.stat().st_mtime > CLI_DIST.stat().st_mtime:
        subprocess.run(["npm", "run", "build", "--workspace", "@tryvinci/cli"], cwd=ROOT, check=True)
    return CLI_DIST


def _launch(tmp_path: Path, cli_js: Path, daemon_url: str, *, bundle: str | None, build: str | None,
            argv: tuple[str, ...] = (), env: dict[str, str] | None = None) -> tuple[list[str], str]:
    """Run `vinci studio --no-open` in a temp tree and return (what started, CLI stdout).

    Args:
        bundle / build: None (absent), "fresh" (newer than the sources) or "stale" (older).
    """
    old, new = time.time() - 100, time.time()
    stamp = {"fresh": (new, new), "stale": (old - 100, old - 100)}
    cli = tmp_path / "apps/cli/dist/index.js"
    cli.parent.mkdir(parents=True)
    shutil.copy(cli_js, cli)
    (tmp_path / "apps/cli/package.json").write_text('{"type": "module"}')
    studio = tmp_path / "apps/studio"
    (studio / "app").mkdir(parents=True)
    (studio / "package.json").write_text("{}")
    (studio / "app/page.tsx").write_text("export default function Page() {}")
    os.utime(studio / "app/page.tsx", (old, old))
    os.utime(studio / "package.json", (old, old))
    os.utime(studio / "app", (old, old))
    os.utime(studio, (old, old))
    if build:
        (studio / ".next").mkdir()
        (studio / ".next/BUILD_ID").write_text("test")
        os.utime(studio / ".next/BUILD_ID", stamp[build])
        # Creating .next updates `studio` dir mtime; restore it so the build stays newer than sources.
        os.utime(studio, (old, old))
    if bundle:
        server = tmp_path / "dist/studio-bundle/server.js"
        server.parent.mkdir(parents=True)
        server.write_text(FAKE_BUNDLE)
        os.utime(server, stamp[bundle])
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "npx").write_text(FAKE_NPX.format(python=sys.executable))
    (bin_dir / "npx").chmod(0o755)
    log = tmp_path / "studio.log"
    log.touch()
    run_env = {
        **{k: v for k, v in os.environ.items() if not k.startswith("VINCI_STUDIO_")},
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "VINCI_DAEMON_URL": daemon_url,
        "VINCI_HOME": str(tmp_path / "home"),
        "VINCI_STUDIO_PORT": str(_free_port()),
        "FAKE_STUDIO_LOG": str(log),
        **(env or {}),
    }
    try:
        out = subprocess.run([NODE or "node", str(cli), "studio", "--no-open", *argv], env=run_env,
                             capture_output=True, text=True, timeout=30, check=True).stdout
    finally:
        record = tmp_path / "home/run/studio.json"
        if record.exists():  # stop the fake Studio the CLI left running
            try:
                os.kill(json.loads(record.read_text())["pid"], signal.SIGTERM)
            except ProcessLookupError:
                pass
    started = [json.loads(line) for line in log.read_text().splitlines()]
    assert len(started) == 1, started
    return started[0], out


@pytest.mark.parametrize(
    ("bundle", "build", "argv", "env", "expected", "label"),
    [
        ("fresh", "fresh", (), {}, ["bundle"], "bundle"),
        ("stale", "fresh", (), {}, ["npx", "next", "start", "-p"], "next start"),
        (None, "fresh", (), {}, ["npx", "next", "start", "-p"], "next start"),
        (None, "stale", (), {}, ["npx", "next", "dev", "--turbopack", "-p"], "next dev --turbopack"),
        (None, None, (), {}, ["npx", "next", "dev", "--turbopack", "-p"], "next dev --turbopack"),
        ("fresh", "fresh", ("--dev",), {}, ["npx", "next", "dev", "--turbopack", "-p"], "next dev --turbopack"),
        ("fresh", "fresh", (), {"VINCI_STUDIO_DEV": "1"}, ["npx", "next", "dev", "--turbopack", "-p"],
         "next dev --turbopack"),
        (None, None, (), {"VINCI_STUDIO_NO_TURBOPACK": "1"}, ["npx", "next", "dev", "-p"], "next dev"),
    ],
    ids=["fresh-bundle", "stale-bundle-fresh-build", "fresh-build", "stale-build", "no-build", "dev-flag",
         "dev-env", "no-turbopack"],
)
def test_studio_launch_mode(tmp_path: Path, cli_js: Path, daemon_url: str, bundle: str | None,
                            build: str | None, argv: tuple[str, ...], env: dict[str, str],
                            expected: list[str], label: str) -> None:
    started, out = _launch(tmp_path, cli_js, daemon_url, bundle=bundle, build=build, argv=argv, env=env)
    assert started[: len(expected)] == expected
    assert f"vinci: starting the Studio ({label};" in out
    assert "Vinci Studio → http://127.0.0.1:" in out  # the TS Studio answered; no HTML fallback


def test_makefile_build_studio_target() -> None:
    """`make build-studio` runs the Studio build; `make install` skips it in CI."""
    make = shutil.which("make")
    if make is None:
        pytest.skip("make is not installed")
    dry = subprocess.run([make, "-n", "build-studio"], cwd=ROOT, capture_output=True, text=True, check=True)
    assert "npm run build --workspace @tryvinci/studio" in dry.stdout
    text = (ROOT / "Makefile").read_text()
    assert '[ "$(CI)" = true ]' in text and '[ "$(SKIP_STUDIO_BUILD)" = 1 ]' in text

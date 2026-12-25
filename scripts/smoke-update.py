#!/usr/bin/env python3
"""Update a built app with its own Update button, on a Mac or on Windows (COREPRODUC-967).

A small local server takes the place of the GitHub releases and offers the file that was just built
as version 99.0.0. The app must find it, download it, check it, put it in its own place and start
again.

Usage: python3 scripts/smoke-update.py <the installed app> <its .dmg or -setup.exe>
"""

from __future__ import annotations

import hashlib
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MAC = sys.platform == "darwin"
APP, FILE = (Path(arg).resolve() for arg in sys.argv[1:])
PROGRAM = APP / ("Contents/MacOS/VinciStudio" if MAC else "Vinci Studio.exe")
LOGS = Path.home() / ("Library/Logs/Vinci" if MAC else "AppData/Local/Vinci/Logs")


def wait(what: str, done: Callable[[], bool]) -> None:
    """Wait up to two minutes. Without the result, show the logs and end with an error."""
    started = time.monotonic()
    while not done():
        if time.monotonic() - started > 120:
            for log in LOGS.glob("*.log"):
                print(f"--- {log.name}\n{log.read_text(errors='replace')[-6000:]}")
            sys.exit(f"smoke-update: not in 2 minutes: {what}")
        time.sleep(0.2)
    print(f"smoke-update: {what} ({time.monotonic() - started:.0f} s)", flush=True)


def studio() -> bool:
    """Something answers at the usual address of the Studio."""
    with socket.socket() as line:
        return line.connect_ex(("127.0.0.1", 4312)) == 0


work = Path(tempfile.mkdtemp(prefix="vinci-update-"))
feed, home = work / "feed", work / "home"
new = feed / "download/v99.0.0" / f"Vinci-Studio-99.0.0-{'arm64.dmg' if MAC else 'x64-setup.exe'}"
sums = feed / "latest/download/SHA256SUMS"
for folder in (new.parent, sums.parent):
    folder.mkdir(parents=True)
shutil.copy(FILE, new)
sums.write_text(f"{hashlib.sha256(FILE.read_bytes()).hexdigest()}  {new.name}\n")
old_file = APP / ("Contents/Resources/skills" if MAC else "skills") / "only-in-the-old-version"
old_file.touch()
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=feed))
threading.Thread(target=server.serve_forever, daemon=True).start()

other_studio = studio()  # another program has the address, for example the person's own app
env = {**os.environ, "VINCI_HOME": str(home)}
address = f"http://127.0.0.1:{server.server_port}"
app = subprocess.Popen([PROGRAM, "--smoke-update", address], env=env)
wait("the app downloaded the new version", lambda: any(home.glob("updates/*/checked")))
wait("the app closed", lambda: app.poll() is not None)
wait("the new version is in its place", lambda: not old_file.exists() and PROGRAM.exists())
# It asks GitHub, finds nothing newer than itself, and deletes the download that it came from.
wait("the new version started, with the same data", lambda: not any(home.glob("updates/*")))
if not other_studio:  # the web view keeps the Library and the settings for one address
    wait("the Studio has its usual address", studio)
if MAC:
    subprocess.run(["codesign", "--verify", "--deep", "--strict", APP], check=True)
    subprocess.run(["pkill", "-f", str(PROGRAM)], check=True)
else:
    subprocess.run(["taskkill", "/F", "/IM", PROGRAM.name], check=True)
shutil.rmtree(work, ignore_errors=True)
print("smoke-update ok")

"""New versions of the Mac and Windows apps (COREPRODUC-967): find, download, check, put in place.

The app's shell starts the daemon with its version in ``VINCI_APP_VERSION`` and, on a Mac, with the
path of its bundle in ``VINCI_APP_BUNDLE``. Without them (a source checkout, a server) there are no
``/update`` routes, and the Studio shows no button.

The person starts the download, and then the restart. The daemon cannot close and start the app, so
the last step writes a line to stdout, as READY does: ``UPDATE <launch nonce> <path>``. The shell
then closes, and starts that path: the new app on a Mac, the setup file on Windows.
"""

from __future__ import annotations

import ctypes
import hashlib
import http.client
import logging
import os
import platform
import plistlib
import re
import shutil
import socket
import subprocess
import threading
import time
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

log = logging.getLogger("vinci.updates")

RELEASES = "https://github.com/tryvinci/vinci/releases"
# The app's file in a release, with its version. The apps that people have look for these names, so
# each release must keep them (tests/test_updates.py checks release.yml).
MAC_FILE = r"Vinci-Studio-([\d.]+)-arm64.*\.dmg"
WINDOWS_FILE = r"Vinci-Studio-([\d.]+)-x64.*-setup\.exe"
LOOK_EVERY = 3600.0  # seconds


@dataclass(frozen=True)
class Release:
    """A version that is newer than this one, and its file for this system."""

    version: str
    file: str
    sha256: str


class Refused(Exception):
    """The file came, but the app cannot use it. The words are for the person."""


class Updates:
    """What the daemon knows about a newer version. One object for each daemon.

    Args:
        version: The version of the app that runs.
        folder: Holds the newer version after its download, in a folder with its number.
        bundle: The app on a Mac, which the new one replaces. None on Windows.
    """

    def __init__(self, version: str, folder: Path, bundle: Path | None = None) -> None:
        self.version, self.folder, self.bundle = version, folder, bundle
        self.releases = os.environ.get("VINCI_UPDATE_FEED") or RELEASES  # scripts/smoke-update.py
        self.newer: Release | None = None
        self.percent: int | None = None  # None: no download runs. 100: it is here, but not checked
        self.error = ""  # why the last download stopped
        self._looked = 0.0
        self._lock = threading.Lock()

    @property
    def ready(self) -> Path | None:
        """The new app or the setup file, when it is here and checked."""
        place = self.folder / (self.newer.version if self.newer else "none")
        if not (place / "checked").exists():
            return None
        return next(place.glob("*.app" if self.bundle else "*.exe"), None)

    def state(self) -> dict[str, Any]:
        """For the Studio (``AppUpdate`` in app-update.tsx)."""
        step = "available" if self.newer else "current"
        if self.percent is not None:
            step = "downloading"
        elif self.ready:
            step = "ready"
        return {
            "current": self.version,
            "version": self.newer.version if self.newer else "",
            "notes": f"{self.releases}/tag/v{self.newer.version}" if self.newer else "",
            "step": step,
            "percent": self.percent or 0,
            "error": self.error,
        }

    def look(self, age: float = 0.0) -> None:
        """Ask GitHub for the newest release, when the last answer is older than ``age`` seconds.

        Deletes the downloads of other versions: after an update, that of the version that runs.

        Raises:
            Exception: No answer, or not that of a release.
        """
        # Not time.monotonic(): it stands still while the computer sleeps.
        if self.percent is not None or abs(time.time() - self._looked) < age:
            return
        # A file of the release, and not GitHub's API: that allows 60 calls an hour for each network
        # address, and many people can share one.
        with _open(f"{self.releases}/latest/download/SHA256SUMS") as answer:
            newer = self._read(answer.read().decode())
        with self._lock:
            if self.percent is not None:  # a download began while GitHub answered
                return
            if newer != self.newer:
                log.info("this is %s, and the newer version is %s", self.version, newer)
                self.newer, self.error = newer, ""
            self._looked = time.time()
            for old in self.folder.glob("*"):
                if not newer or old.name != newer.version:
                    shutil.rmtree(old, ignore_errors=True)

    def _read(self, sums: str) -> Release | None:
        """Find this system's file in ``SHA256SUMS``. None when it has no newer version."""
        for line in sums.splitlines():
            sha256, file = line.split()
            found = re.fullmatch(MAC_FILE if self.bundle else WINDOWS_FILE, file)
            if found and _number(found[1]) > _number(self.version):
                return Release(found[1], file, sha256)
        return None

    def start(self) -> None:
        """Download the newer version in the background. Nothing to do when it is there already.

        Raises:
            PermissionError: The app is in a folder where it cannot replace itself: a disk image,
                Downloads (macOS starts a copy from a read-only place), or Applications without
                administrator rights. Better now than after the download.
        """
        with self._lock:
            if not self.newer or self.ready or self.percent is not None:
                return
            if self.bundle and not os.access(self.bundle.parent, os.W_OK):
                raise PermissionError(
                    "Vinci Studio cannot replace itself in this folder. Move it to Applications "
                    "(or to a folder of your own), open it again, then update."
                )
            self.percent, self.error = 0, ""
            threading.Thread(target=self._download, args=(self.newer,), daemon=True).start()

    def _download(self, new: Release) -> None:
        """Get, check and unpack ``new``. The file ``checked`` says that all of it went well."""
        started = time.monotonic()
        place = self.folder / new.version
        try:
            shutil.rmtree(place, ignore_errors=True)  # a download that the end of the app stopped
            place.mkdir(parents=True, exist_ok=True)
            file, digest = place / new.file, hashlib.sha256()
            url = f"{self.releases}/download/v{new.version}/{new.file}"
            with _open(url) as answer, file.open("wb") as out:
                size = int(answer.headers["Content-Length"] or 0)  # a proxy can leave it out
                while block := answer.read(1 << 20):
                    out.write(block)
                    digest.update(block)
                    self.percent = out.tell() * 100 // size if size else 0
            self.percent = 100
            if digest.hexdigest() != new.sha256:  # also after a cut connection: read() hides it
                raise Refused("The file arrived damaged or not complete. Try again.")
            if self.bundle:
                _unpack(file)
            (place / "checked").touch()
            log.info("update %s is ready (%.0f s)", new.version, time.monotonic() - started)
        except Exception as exc:
            log.exception("update %s: the download failed", new.version)
            shutil.rmtree(place, ignore_errors=True)
            self.error = "The update stopped. Check your connection and your free disk space."
            if isinstance(exc, Refused):
                self.error = str(exc)
        finally:
            self.percent = None

    def install(self) -> None:
        """Put the new version in place (Mac), and tell the shell to close and start it.

        Raises:
            LookupError: Nothing is ready.
            OSError: macOS did not let the app replace itself. The old one is still there.
        """
        new = self.ready
        if not new:
            raise LookupError("no new version is ready")
        if self.bundle:
            _swap(new, self.bundle)
            new = self.bundle
        log.info("update: the app closes and starts %s", new)
        print(f"UPDATE {os.environ.get('VINCI_LAUNCH_NONCE', '')} {new}", flush=True)


class InstallBody(BaseModel):
    anyway: bool = False  # also while Vinci works on something


def routes(updates: Updates, busy: Callable[[], bool]) -> APIRouter:
    """The ``/update`` routes of the app's daemon.

    Args:
        updates: The state of this daemon.
        busy: True while a run, a job or an agent works.
    """
    router = APIRouter(prefix="/update")

    @router.get("")
    def update() -> dict[str, Any]:
        """The state. The Studio asks again and again; GitHub is asked once an hour."""
        try:
            updates.look(LOOK_EVERY)
        except Exception as exc:  # noqa: BLE001 - offline is no fault: the next call looks again
            log.info("update: no answer from GitHub: %r", exc)
        return updates.state()

    @router.post("/check")
    def check() -> dict[str, Any]:
        """Look now, because the person asks."""
        try:
            updates.look()
        except Exception as exc:
            log.warning("update: no answer from GitHub: %r", exc)
            raise HTTPException(
                502, "GitHub did not answer. Check your connection, then try again."
            ) from exc
        return updates.state()

    @router.post("/download")
    def download() -> dict[str, Any]:
        """Start the download; ``GET /update`` tells how far it is."""
        try:
            updates.start()
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        return updates.state()

    @router.post("/install")
    def install(body: InstallBody) -> dict[str, Any]:
        """Install the new version: the app closes and opens again. 409 while Vinci works."""
        if not body.anyway and busy():
            raise HTTPException(
                409,
                "Vinci still works on something. If you restart now, that stops, and a provider "
                "can still charge for it.",
            )
        try:
            updates.install()
        except LookupError as exc:
            raise HTTPException(404, "Download the new version first.") from exc
        except OSError as exc:
            log.exception("update: the new version could not take the place of the old one")
            raise HTTPException(
                500,
                "macOS did not let Vinci Studio replace itself. Download the new version from "
                "GitHub, and put it in Applications.",
            ) from exc
        return updates.state()

    return router


def _number(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


class _Connection(http.client.HTTPSConnection):
    """HTTPS that gives each address of a server 5 seconds to connect, and not the whole timeout.

    GitHub's files have four addresses, and some internet providers block one of them. Python tries
    them in order: each look took 20 seconds there.
    """

    def __init__(self, *args: Any, **options: Any) -> None:
        super().__init__(*args, **options)
        self._create_connection = self._reach  # http.client connects with this function

    @staticmethod
    def _reach(address: tuple[str, int], timeout: float, source: Any) -> socket.socket:
        line = socket.create_connection(address, 5, source)
        line.settimeout(timeout)
        return line


class _Https(urllib.request.HTTPSHandler):
    def https_open(self, req: urllib.request.Request) -> http.client.HTTPResponse:
        return self.do_open(_Connection, req)


def _open(url: str) -> Any:
    """Open ``url``. A server that is silent for 20 seconds is an error."""
    return urllib.request.build_opener(_Https).open(url, timeout=20)


def _run(*command: str | Path) -> None:
    """Run a program of macOS. Its words are in the error when it fails."""
    done = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    if done.returncode:
        raise OSError(f"{command[0]} ended with {done.returncode}: {done.stderr.strip()}")


def _eject(mount: Path) -> None:
    """Close a disk image. A busy Mac can refuse that, and it does not stop the update.

    The app is out of the image by then, or the next step says what is wrong. The image goes away
    when the Mac starts again.
    """
    try:
        _run("/usr/bin/hdiutil", "detach", "-force", mount)
    except OSError as exc:
        log.warning("update: macOS did not close the disk image: %s", exc)


def _unpack(image: Path) -> None:
    """Put the app of a disk image beside it, check each file against its seal, delete the image.

    Raises:
        Refused: The app needs a newer macOS. It would take the place of an app that works.
    """
    mount = image.with_suffix("")
    if mount.is_mount():  # the app ended in the middle of this the last time
        _eject(mount)
    mount.mkdir(exist_ok=True)
    # -noverify: the checksum of the whole file was right, and a second look takes 4 seconds.
    attach = ("/usr/bin/hdiutil", "attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint")
    _run(*attach, mount, image)
    try:
        app = next(mount.glob("*.app"))
        _run("/usr/bin/ditto", app, image.with_name(app.name))
    finally:
        _eject(mount)
    app = image.with_name(app.name)
    _run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
    needs = plistlib.loads((app / "Contents/Info.plist").read_bytes())["LSMinimumSystemVersion"]
    if _number(platform.mac_ver()[0]) < _number(needs):
        raise Refused(f"This version needs macOS {needs} or newer.")
    image.unlink()


def _swap(new: Path, app: Path) -> None:
    """Put the app bundle ``new`` in the place of ``app`` in one step (macOS).

    The two change places, so there is a whole app at each moment, and an error changes nothing. The
    app may run: it keeps the files that it has open.
    """
    # Beside the app: only one volume can swap. A new name each time, because the old app of another
    # administrator stays there: this person cannot delete it.
    other = app.with_name(f".{app.name}.{time.time_ns()}")
    try:
        _run("/bin/cp", "-cR", new, other)  # -c: a clone needs no time and no space
        libc = ctypes.CDLL(None, use_errno=True)
        if libc.renamex_np(os.fsencode(other), os.fsencode(app), 2):  # 2: RENAME_SWAP
            raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()), str(app))
    finally:
        shutil.rmtree(other, ignore_errors=True)  # the old version now

"""The Mac and Windows apps find, download, check and install a new version (COREPRODUC-967)."""

from __future__ import annotations

import hashlib
import plistlib
import re
import subprocess
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from vinci_daemon import updates
from vinci_daemon.app import create_app
from vinci_runtime.engine import Engine

ROOT = Path(__file__).resolve().parents[1]


class App:
    """The ``/update`` routes of an app with version 0.9.0. A folder takes the place of GitHub."""

    def __init__(self, folder: Path, bundle: Path | None = None) -> None:
        self.feed, self.home, self.busy = folder / "feed", folder / "home/updates", False
        api = FastAPI()
        api.include_router(
            updates.routes(updates.Updates("0.9.0", self.home, bundle), lambda: self.busy)
        )
        self.http = TestClient(api)

    def publish(
        self, version: str, content: bytes = b"new", system: str = "x64-unsigned-setup.exe"
    ) -> str:
        """Make ``version`` the newest release. Returns the name of the app's file."""
        file = f"Vinci-Studio-{version}-{system}"
        for folder in ("latest/download", f"download/v{version}"):
            (self.feed / folder).mkdir(parents=True, exist_ok=True)
        (self.feed / f"download/v{version}" / file).write_bytes(content)
        (self.feed / "latest/download/SHA256SUMS").write_text(
            f"{'0' * 64}  vinci-{version}.tar.gz\n{hashlib.sha256(content).hexdigest()}  {file}\n"
        )
        return file

    def state(self) -> dict[str, Any]:
        return dict(self.http.get("/update").json())

    def download(self) -> dict[str, Any]:
        """Press the button, and wait until the download ends."""
        assert self.http.post("/update/download").json()["step"] in ("downloading", "ready")
        end = time.monotonic() + 30
        while (state := self.state())["step"] == "downloading" and time.monotonic() < end:
            time.sleep(0.01)
        return state


@pytest.fixture
def app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> App:
    monkeypatch.setenv("VINCI_UPDATE_FEED", (tmp_path / "feed").as_uri())
    monkeypatch.setenv("VINCI_LAUNCH_NONCE", "nonce-1")
    return App(tmp_path)


def test_from_a_new_version_to_the_restart(app: App, capfd: pytest.CaptureFixture[str]) -> None:
    file = app.publish("0.10.0")  # newer than 0.9.0, although "0.1" comes before "0.9"
    state = app.state()
    assert (state["current"], state["version"], state["step"]) == ("0.9.0", "0.10.0", "available")
    assert state["notes"].endswith("/tag/v0.10.0")
    assert app.http.post("/update/install", json={}).status_code == 404  # nothing is ready
    assert app.download()["step"] == "ready"
    setup = app.home / "0.10.0" / file
    assert setup.read_bytes() == b"new"
    app.busy = True
    refused = app.http.post("/update/install", json={})
    assert refused.status_code == 409 and "still charge" in refused.json()["detail"]
    assert "UPDATE" not in capfd.readouterr().out
    assert app.http.post("/update/install", json={"anyway": True}).status_code == 200
    assert capfd.readouterr().out == f"UPDATE nonce-1 {setup}\n"  # the shell reads this line


@pytest.mark.parametrize("version", ["0.9.0", "0.8.7"])
def test_the_same_or_an_older_version_is_no_update(app: App, version: str) -> None:
    app.publish(version)
    old = app.home / version  # what this version came from
    old.mkdir(parents=True)
    assert app.state()["step"] == "current"
    assert not old.exists()


def test_a_release_without_a_file_for_this_system_is_no_update(app: App) -> None:
    app.publish("1.0.0", system="arm64-unsigned.dmg")
    assert app.state()["step"] == "current"


def test_a_file_with_another_checksum_is_refused(app: App) -> None:
    file = app.feed / "download/v1.0.0" / app.publish("1.0.0")
    assert app.state()["step"] == "available"
    file.write_bytes(b"other")
    state = app.download()
    assert state["step"] == "available" and "damaged" in state["error"]
    assert list(app.home.iterdir()) == []
    file.unlink()
    assert "Check your connection" in app.download()["error"]
    app.publish("1.0.0", b"other")
    assert app.http.post("/update/check").json()["error"] == ""
    assert app.download()["step"] == "ready"  # the next try


def test_a_download_that_the_end_of_the_app_stopped_starts_again(app: App) -> None:
    file = app.publish("1.0.0")
    half = app.home / "1.0.0" / file
    half.parent.mkdir(parents=True)
    half.write_bytes(b"n")
    assert app.state()["step"] == "available"
    assert app.download()["step"] == "ready" and half.read_bytes() == b"new"
    # The next start of the app finds the whole file.
    again = updates.Updates("0.9.0", app.home)
    again.look()
    assert again.state()["step"] == "ready"


def test_a_download_over_http_without_its_size(
    app: App, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Proxy(SimpleHTTPRequestHandler):
        """Some proxies leave out Content-Length."""

        def send_header(self, keyword: str, value: str) -> None:
            if keyword != "Content-Length":
                super().send_header(keyword, value)

    app.publish("1.0.0")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Proxy, directory=app.feed)) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        monkeypatch.setenv("VINCI_UPDATE_FEED", f"http://127.0.0.1:{server.server_port}")
        app = App(tmp_path)
        assert app.state()["step"] == "available"
        assert app.download()["step"] == "ready"
        server.shutdown()


def test_a_dead_address_of_github_takes_5_seconds(monkeypatch: pytest.MonkeyPatch) -> None:
    """Some providers block one of its four addresses. Python then took the whole 20 seconds."""
    seen: list[Any] = []

    class Line:
        def settimeout(self, seconds: float) -> None:
            seen.append(seconds)
            raise ConnectionError("the test needs no answer")

    def connect(address: tuple[str, int], timeout: float, source: Any) -> Line:
        seen.append((*address, timeout))
        return Line()

    monkeypatch.setattr(updates.socket, "create_connection", connect)
    monkeypatch.setattr(updates.urllib.request, "getproxies", dict)
    with pytest.raises(OSError, match="needs no answer"):
        updates.Updates("0.9.0", Path("unused")).look()
    assert seen == [("github.com", 443, 5), 20]


def test_github_is_asked_once_an_hour_and_when_the_person_asks(
    app: App, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert app.state()["step"] == "current"  # no answer is no fault
    refused = app.http.post("/update/check")
    assert refused.status_code == 502 and "try again" in refused.json()["detail"]
    app.publish("1.0.0")
    assert app.state()["version"] == "1.0.0"  # the next call looks again
    app.download()
    app.publish("1.1.0")
    assert app.state()["version"] == "1.0.0"
    state = app.http.post("/update/check").json()
    assert (state["version"], state["step"]) == ("1.1.0", "available")
    assert list(app.home.iterdir()) == []  # 1.0.0 is of no use now
    app.publish("1.2.0")
    yesterday = time.time() - 86400
    monkeypatch.setattr(updates.time, "time", lambda: yesterday)  # the clock was wrong before
    assert app.state()["version"] == "1.2.0"


def test_an_app_in_a_folder_that_it_cannot_change_says_so(
    app: App, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = App(tmp_path, bundle=tmp_path / "Vinci Studio.app")
    app.publish("1.0.0", system="arm64-unsigned.dmg")
    assert app.state()["step"] == "available"
    monkeypatch.setattr(updates.os, "access", lambda path, mode: False)
    refused = app.http.post("/update/download")
    assert refused.status_code == 403 and "Applications" in refused.json()["detail"]
    assert app.state()["step"] == "available"


def _mac_app(folder: Path, version: str, macos: str = "13.0") -> Path:
    """A small app with an ad-hoc signature, as `build-app.sh` makes the real one."""
    bundle = folder / "Vinci Studio.app"
    (bundle / "Contents/MacOS").mkdir(parents=True)
    (bundle / "Contents/MacOS/VinciStudio").write_text("#!/bin/sh\n")
    (bundle / "Contents/MacOS/VinciStudio").chmod(0o755)
    (bundle / f"Contents/Resources/{version}").mkdir(parents=True)
    (bundle / f"Contents/Resources/{version}/file").write_text(version)
    info = {
        "CFBundleExecutable": "VinciStudio",
        "CFBundleIdentifier": "test.vinci.update",
        "LSMinimumSystemVersion": macos,
    }
    (bundle / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    subprocess.run(["codesign", "--force", "-s", "-", bundle], check=True)
    return bundle


def _disk_image(folder: Path) -> bytes:
    image = folder.with_suffix(".dmg")
    make = ["hdiutil", "create", "-quiet", "-srcfolder", folder, "-format", "ULFO", image]
    subprocess.run(make, check=True)
    return image.read_bytes()


on_a_mac = pytest.mark.skipif(sys.platform != "darwin", reason="hdiutil and codesign are of macOS")


@on_a_mac
def test_a_mac_app_replaces_itself(
    app: App, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    old = _mac_app(tmp_path / "Applications", "0.9.0")
    _mac_app(tmp_path / "new", "1.0.0")
    app = App(tmp_path, bundle=old)
    app.publish("1.0.0", _disk_image(tmp_path / "new"), system="arm64-unsigned.dmg")
    app.state()
    assert app.download()["step"] == "ready"
    capfd.readouterr()
    assert app.http.post("/update/install", json={}).status_code == 200
    assert capfd.readouterr().out == f"UPDATE nonce-1 {old}\n"
    assert [path.name for path in (old / "Contents/Resources").iterdir()] == ["1.0.0"]
    assert [path.name for path in old.parent.iterdir()] == ["Vinci Studio.app"]
    subprocess.run(["codesign", "--verify", "--deep", "--strict", old], check=True)


@on_a_mac
def test_an_image_that_is_still_mounted_does_not_stop_the_download(
    app: App, tmp_path: Path
) -> None:
    """The person ended the app by force while it unpacked the new version."""
    _mac_app(tmp_path / "new", "1.0.0")
    image = _disk_image(tmp_path / "new")
    app = App(tmp_path, bundle=tmp_path / "Vinci Studio.app")
    file = app.publish("1.0.0", image, system="arm64-unsigned.dmg")
    mount = app.home / "1.0.0" / Path(file).stem
    mount.mkdir(parents=True)
    attach = ["hdiutil", "attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint", mount]
    subprocess.run([*attach, tmp_path / "new.dmg"], check=True)
    app.state()
    assert app.download()["step"] == "ready"
    assert not mount.is_mount()


@on_a_mac
def test_a_disk_image_that_macos_does_not_close_does_not_stop_the_update(
    app: App, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """COREPRODUC-1001: a busy Mac closes the volume, and then it says that the disk is in use."""
    _mac_app(tmp_path / "new", "1.0.0")
    app = App(tmp_path, bundle=tmp_path / "Vinci Studio.app")
    app.publish("1.0.0", _disk_image(tmp_path / "new"), system="arm64-unsigned.dmg")
    run = updates._run

    def busy(*command: str | Path) -> None:
        run(*command)
        if "detach" in command:
            raise OSError("hdiutil ended with 16: couldn't eject \"disk7\" - Resource busy")

    monkeypatch.setattr(updates, "_run", busy)
    app.state()
    state = app.download()
    assert (state["step"], state["error"]) == ("ready", "")


@on_a_mac
def test_an_old_app_that_nobody_can_delete_does_not_stop_the_next_update(tmp_path: Path) -> None:
    """The first app came from another administrator of this Mac. A locked folder is like that."""
    app = _mac_app(tmp_path / "Applications", "0.9.0")
    (app / "Contents/Resources/0.9.0").chmod(0o555)
    for version in ("1.0.0", "1.1.0"):
        updates._swap(_mac_app(tmp_path / version, version), app)
        assert [path.name for path in (app / "Contents/Resources").iterdir()] == [version]


@on_a_mac
def test_a_version_for_a_newer_macos_does_not_replace_the_app(app: App, tmp_path: Path) -> None:
    _mac_app(tmp_path / "new", "1.0.0", macos="99.0")
    app = App(tmp_path, bundle=_mac_app(tmp_path / "Applications", "0.9.0"))
    app.publish("1.0.0", _disk_image(tmp_path / "new"), system="arm64-unsigned.dmg")
    app.state()
    state = app.download()
    assert state["step"] == "available"
    assert state["error"] == "This version needs macOS 99.0 or newer."


def test_only_the_apps_have_the_routes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def paths() -> list[str]:
        client = TestClient(create_app(Engine(tmp_path)))
        return [path for path in client.get("/routes").json()["paths"] if "/update" in path]

    monkeypatch.delenv("VINCI_APP_VERSION", raising=False)
    assert paths() == []
    monkeypatch.setenv("VINCI_APP_VERSION", "0.9.0")
    assert "/update" in paths()


def test_each_release_has_the_files_that_the_apps_look_for() -> None:
    flow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
    dmg = re.search(r'"dist/(Vinci-Studio-\$version.*\.dmg)"', flow)
    setup = re.search(
        r"^OutputBaseFilename=(.*)$", (ROOT / "scripts/windows/setup.iss").read_text(), re.M
    )
    assert dmg and re.fullmatch(updates.MAC_FILE, dmg[1].replace("$version", "1.2.3"))
    assert setup and re.fullmatch(
        updates.WINDOWS_FILE, setup[1].replace("{#Version}", "1.2.3") + ".exe"
    )
    assert "sha256sum *.dmg *.exe >> SHA256SUMS" in flow and "release/SHA256SUMS" in flow


def test_an_uninstall_on_windows_keeps_the_library() -> None:
    """The web view keeps the person's Library in its own store (COREPRODUC-997)."""
    lines = (ROOT / "scripts/windows/setup.iss").read_text(encoding="utf-8").splitlines()
    assert [
        line for line in lines if r"{localappdata}\Vinci" in line and not line.startswith(";")
    ] == [
        r'Type: filesandordirs; Name: "{localappdata}\Vinci\Logs"',
        r'Type: filesandordirs; Name: "{localappdata}\Vinci\WebView2\EBWebView\Default\Cache"',
    ]
    # Without this line, an update keeps the rules of the older versions, and theirs delete the store.
    assert "UninstallLogMode=overwrite" in lines

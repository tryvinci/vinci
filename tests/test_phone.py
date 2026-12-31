"""The Studio on the person's phone (``vinci_daemon.phone``, COREPRODUC-1117): a real daemon with a
stand-in for the Studio's server, over real sockets."""

from __future__ import annotations

import contextlib
import json
import os
import random
import re
import socket
import sys
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn
from vinci_daemon import phone, tailscale
from vinci_daemon.app import create_app
from vinci_runtime.engine import Engine

IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Version/26.0 Mobile Safari/604.1"
PAGE = {"accept": "text/html"}


class Studio(BaseHTTPRequestHandler):
    """The Studio's own server: a page, and a file that it can give in parts."""

    def do_GET(self) -> None:  # noqa: N802
        self.server.seen.append((self.path, dict(self.headers)))  # type: ignore[attr-defined]
        part = self.headers.get("Range") == "bytes=0-3"
        body = b"film" if part else f"studio {self.path}".encode()
        self.send_response(206 if part else 200)
        self.send_header("Content-Type", "video/mp4" if part else "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: Any) -> None:
        pass


class World:
    """A computer with Vinci. ``mac``: its own Studio. ``phone()``: a new browser of the network."""

    def __init__(self, home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.home = home
        monkeypatch.setenv("VINCI_DAEMON_PORT", "")
        self.studio = ThreadingHTTPServer(("127.0.0.1", 0), Studio)
        self.studio.seen = []  # type: ignore[attr-defined]
        threading.Thread(target=self.studio.serve_forever, daemon=True).start()
        self.clients: list[httpx.Client] = []
        monkeypatch.setattr(phone, "PORT", _quiet())
        self.start()

    def start(self) -> None:
        engine = Engine(self.home)
        engine.init_home(demo=True)
        self.app = create_app(engine)
        self.app.state.door._first = phone.PORT
        port = phone.PORT  # one that the door does not try
        while phone.PORT <= port < phone.PORT + 10:
            port = _free()
        self.port = port
        os.environ["VINCI_DAEMON_PORT"] = str(port)  # as main() does
        self.server = uvicorn.Server(uvicorn.Config(self.app, port=port, log_level="warning"))
        self.thread = threading.Thread(target=self.server.run)
        self.thread.start()
        at = f"127.0.0.1:{self.studio.server_port}"  # as the Studio passes a request on
        headers = {"authorization": "Bearer bridge", "x-forwarded-host": at}
        self.mac = self._client(f"http://127.0.0.1:{port}", headers)
        while not self.server.started:
            time.sleep(0.01)

    def stop(self) -> None:
        self.server.should_exit = True
        self.thread.join(20)
        assert not self.thread.is_alive()

    def _client(self, base: str, headers: dict[str, str]) -> httpx.Client:
        client = httpx.Client(base_url=base, headers=headers, timeout=20)
        self.clients.append(client)
        return client

    def phone(self, **headers: str) -> httpx.Client:
        base = f"http://127.0.0.1:{self.app.state.door.port}"
        return self._client(base, {"user-agent": IPHONE, "origin": base} | headers)

    def paired(self) -> httpx.Client:
        one = self.phone()
        assert one.post("/pair", content=self.code()).json() == {"ok": True}
        return one

    def code(self) -> str:
        return str(self.mac.post("/phone/code").json()["code"])


def _quiet() -> int:
    """Ports for the door that the system gives to no connection of another program."""
    while True:
        port = random.randrange(15000, 30000, 10)
        with socket.socket() as probe, contextlib.suppress(OSError):
            probe.bind(("0.0.0.0", port))
            return port


def _free() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[World]:
    monkeypatch.setenv("VINCI_BRIDGE_TOKEN", "bridge")
    one = World(tmp_path / "home", monkeypatch)
    yield one
    one.stop()
    for client in one.clients:
        client.close()
    one.studio.shutdown()


@pytest.fixture
def open_world(world: World) -> World:
    assert world.mac.post("/phone", json={"on": True}).json()["on"] is True
    return world


def test_the_door_is_closed_until_the_person_opens_it(world: World) -> None:
    state = world.mac.get("/phone").json()
    off = {"on": False, "error": "", "https": "", "https_error": ""}
    assert state == off | {"addresses": [], "devices": []}
    assert world.mac.post("/phone/code").status_code == 409
    with pytest.raises(httpx.ConnectError):
        httpx.get(f"http://127.0.0.1:{phone.PORT}/")
    state = world.mac.post("/phone", json={"on": True}).json()
    for row in state["addresses"]:  # none on a computer with no network
        assert re.fullmatch(rf"http://[0-9.]+:{phone.PORT}", row["url"])
    assert world.phone().get("/pair").status_code == 200
    assert world.mac.post("/phone", json={"on": False}).json()["on"] is False
    with pytest.raises(httpx.ConnectError):
        httpx.get(f"http://127.0.0.1:{phone.PORT}/")


def test_a_code_lets_in_one_device(open_world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    world, one = open_world, open_world.phone()
    # Without the code: the page for it, and nothing else.
    away = one.get("/", headers=PAGE)
    assert (away.status_code, away.headers["location"]) == (303, "/pair")
    for route in ("/vinci-api/runs", "/vinci-api/healthz", "/_next/static/a.js"):
        assert one.get(route).status_code == 401, route
    assert not world.studio.seen  # type: ignore[attr-defined]
    code = world.code()
    assert re.fullmatch(rf"[{phone.LETTERS}]{{4}}-[{phone.LETTERS}]{{4}}", code)
    assert one.post("/pair", content="AAAA-AAAA").status_code == 403
    answer = one.post("/pair", content=f" {code.lower().replace('-', ' ')} ")  # as a person types
    cookie = answer.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and "max-age=2592000" in cookie
    # The page of the Studio, and the engine behind it.
    page = one.get("/", headers=PAGE)
    assert page.text == "studio /" and "vinci_phone" in page.headers["set-cookie"]
    assert one.get("/a.mp4?x=1", headers={"range": "bytes=0-3"}).status_code == 206
    assert world.studio.seen[-1][0] == "/a.mp4?x=1"  # type: ignore[attr-defined]
    assert "providers" in one.get("/vinci-api/doctor").json()
    assert one.post("/vinci-api/projects", json={"name": "From my phone"}).status_code == 200
    # The daemon's own address, also for the tools of an agent that the phone starts.
    monkeypatch.setenv("VINCI_DESKTOP", "1")
    monkeypatch.setenv("VINCI_HOME", str(world.home))
    here, there = world.mac.get("/mcp/address").json(), one.get("/vinci-api/mcp/address").json()
    assert here["url"] == there["url"] == f"http://127.0.0.1:{world.port}/mcp"
    assert here["token"] and not there["token"]
    # A link that an agent gives after a visit from a phone is one that opens on the computer.
    olf_view = pytest.importorskip("vinci_daemon.olf_view")
    monkeypatch.setattr(olf_view, "_STUDIO", "")
    monkeypatch.setattr(olf_view, "_TABS", {})
    show = {"path": str(world.home), "tab": "phone", "n": 1}
    assert one.post("/vinci-api/olf/view", json=show).status_code == 200
    assert olf_view._STUDIO == f"127.0.0.1:{world.studio.server_port}"
    # The code is used. The same link again on the same phone is right.
    assert one.post("/pair", content=code).json() == {"ok": True}
    assert world.phone().post("/pair", content=code).status_code == 403
    (row,) = world.mac.get("/phone").json()["devices"]
    assert row["name"] == "iPhone, Safari" and "hash" not in row


def test_a_removed_device_is_out_at_once(open_world: World) -> None:
    world, one, two = open_world, open_world.paired(), open_world.paired()
    first = world.mac.get("/phone").json()["devices"]
    gone = next(row["id"] for row in first if one.cookies["vinci_phone"].startswith(row["id"]))
    assert len(world.mac.delete(f"/phone/devices/{gone}").json()["devices"]) == 1
    assert world.mac.delete(f"/phone/devices/{gone}").status_code == 404
    assert one.get("/vinci-api/runs").status_code == 401
    assert two.get("/vinci-api/runs").status_code == 200


def test_all_devices_sign_out(open_world: World) -> None:
    one, two = open_world.paired(), open_world.paired()
    assert open_world.mac.delete("/phone/devices").json()["devices"] == []
    for device in (one, two):
        assert device.get("/vinci-api/runs").status_code == 401
    assert open_world.paired().get("/vinci-api/runs").status_code == 200


def test_a_device_lets_nobody_in(open_world: World) -> None:
    one = open_world.paired()
    device = open_world.mac.get("/phone").json()["devices"][0]["id"]
    for method, route in (
        ("GET", "/phone"),
        ("POST", "/phone"),
        ("POST", "/phone/code"),
        ("POST", "/phone/https"),
        ("DELETE", "/phone/devices"),
        ("DELETE", f"/phone/devices/{device}"),
        ("POST", "/%70hone/code"),
        ("POST", "//phone/code"),
    ):
        body = {"on": False} if route in ("/phone", "/phone/https") and method == "POST" else None
        answer = one.request(method, f"/vinci-api{route}", json=body)
        assert answer.status_code in (403, 404), route
    # Other spellings do not get around the door by the Studio's own server.
    for path in ("//vinci-api/phone", "/x//vinci-api/phone"):
        base = f"http://127.0.0.1:{open_world.app.state.door.port}"
        assert one.get(httpx.URL(base + path)).status_code == 404, path
    assert not open_world.studio.seen  # type: ignore[attr-defined]
    assert open_world.mac.get("/phone").json()["on"] is True


def test_what_a_website_cannot_do(open_world: World) -> None:
    """A page of the internet that is open in the person's browser on the same network."""
    world, one = open_world, open_world.paired()
    # It points its own name at the computer.
    assert one.get("/vinci-api/runs", headers={"host": "evil.example"}).status_code == 403
    assert one.get("/pair", headers={"host": "evil.example"}).status_code == 403
    assert one.get("/pair", headers={"host": "[::1"}).status_code == 403
    # The page for the code loads nothing from elsewhere.
    assert "default-src 'none'" in one.get("/pair").headers["content-security-policy"]
    # It sends a form or a request to the computer's address.
    del one.headers["origin"]
    assert one.post("/vinci-api/projects", json={"name": "x"}).status_code == 403
    for origin in ("https://evil.example", "null", "http://192.168.1.77:4313"):
        answer = one.post("/vinci-api/projects", json={"name": "x"}, headers={"origin": origin})
        assert answer.status_code == 403, origin
    assert world.phone(origin="https://evil.example").post("/pair", content="x").status_code == 403
    # What a device says about itself does not reach the daemon.
    fake = {"authorization": "Bearer x", "x-forwarded-host": "127.0.0.1:1"}
    assert one.get("/vinci-api/doctor", headers=fake).status_code == 200
    assert world.app.state.door.studio == world.studio.server_port
    assert one.get("/api/studio-readiness").status_code == 404


def test_a_code_gets_old(open_world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    old, new = open_world.code(), open_world.code()
    one = open_world.phone()
    assert one.post("/pair", content=old).status_code == 403  # the new one takes its place
    now = time.monotonic
    monkeypatch.setattr(phone.time, "monotonic", lambda: now() + 601)
    assert one.post("/pair", content=new).status_code == 403
    assert one.post("/pair", content="x" * 5000).status_code == 403


def test_wrong_codes_cost_time_and_the_right_one_does_not(open_world: World) -> None:
    code, start = open_world.code(), time.monotonic()
    rows = [
        threading.Thread(target=lambda: open_world.phone().post("/pair", content="WRONG"))
        for _ in range(8)
    ]
    for row in rows:
        row.start()
    assert open_world.phone().post("/pair", content=code).status_code == 200
    assert time.monotonic() - start < 0.9
    for row in rows:
        row.join()
    assert time.monotonic() - start >= 1


@pytest.mark.parametrize("line", ["keep-alive", "close"])
def test_a_long_film_comes_to_its_end(
    open_world: World, monkeypatch: pytest.MonkeyPatch, line: str
) -> None:
    """The look at silent connections leaves one alone that still sends."""
    monkeypatch.setattr(phone, "SILENT_SECONDS", 0.2)
    world, size = open_world, 12_000_000

    def film(self: Studio) -> None:
        time.sleep(0.6)  # two looks before the first byte
        self.send_response(200)
        self.send_header("Content-Length", str(size))
        self.end_headers()
        self.wfile.write(b"x" * size)

    device = world.paired()
    monkeypatch.setattr(Studio, "do_GET", film)
    with device.stream("GET", "/film.mp4", headers={"connection": line}) as answer:
        got = 0
        for part in answer.iter_raw(1_000_000):
            got += len(part)
            time.sleep(0.1)
    assert got == size


def test_a_code_from_before_off_is_gone(open_world: World) -> None:
    code = open_world.code()
    for on in (False, True):
        open_world.mac.post("/phone", json={"on": on})
    assert open_world.phone().post("/pair", content=code).status_code == 403


def test_silent_connections_do_not_stop_vinci(
    open_world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(phone, "MOST", 5)
    monkeypatch.setattr(phone, "SILENT_SECONDS", 0.5)
    at = ("127.0.0.1", open_world.app.state.door.port)
    crowd = [socket.create_connection(at) for _ in range(40)]
    for one in crowd:  # with a head, so only the number counts for the first ones
        with contextlib.suppress(OSError):
            one.sendall(b"POST /pair HTTP/1.1\r\nhost: %s:%d\r\n" % (at[0].encode(), at[1]))
            one.sendall(
                b"origin: http://%s:%d\r\ncontent-length: 9\r\n\r\nA" % (at[0].encode(), at[1])
            )
    lines = open_world.app.state.door._server.server_state.connections
    time.sleep(0.2)
    assert len(lines) <= 5
    assert open_world.mac.get("/phone").status_code == 200
    _until(lambda: not lines)  # an unfinished code does not keep its place
    # An answer, and then a request that never ends.
    half = socket.create_connection(at)
    half.sendall(b"GET /pair HTTP/1.1\r\nhost: %s:%d\r\n\r\n" % (at[0].encode(), at[1]))
    assert half.recv(9) == b"HTTP/1.1 "
    time.sleep(0.7)  # after the first look
    half.sendall(b"G")
    _until(lambda: not lines)
    half.close()
    assert open_world.paired().get("/vinci-api/runs").status_code == 200
    for one in crowd:
        one.close()


@pytest.mark.skipif(
    sys.platform == "win32" or not hasattr(os, "geteuid") or os.geteuid() == 0,
    reason="a folder that refuses a write",
)
def test_a_disk_that_refuses_a_write(open_world: World) -> None:
    world = open_world
    world.paired()
    world.home.chmod(0o500)
    try:
        assert "could not save" in world.mac.delete("/phone/devices").json()["error"]
        state = world.mac.post("/phone", json={"on": False}).json()
        assert state["on"] is False and "could not save" in state["error"]
        with pytest.raises(httpx.ConnectError):
            httpx.get(f"http://127.0.0.1:{phone.PORT}/")
    finally:
        world.home.chmod(0o700)
    assert world.mac.post("/phone", json={"on": True}).json()["error"] == ""


def test_it_stays_after_a_restart(open_world: World) -> None:
    world, one = open_world, open_world.paired()
    file = world.home / "phone.json"
    if sys.platform != "win32":
        assert file.stat().st_mode & 0o777 == 0o600
    assert one.cookies["vinci_phone"].partition(".")[2] not in file.read_text()
    world.stop()
    world.start()
    again = world.phone()
    again.cookies = one.cookies
    assert again.get("/", headers=PAGE).status_code == 503  # the Studio is not there yet
    assert again.get("/vinci-api/runs").status_code == 200
    world.mac.get("/phone")  # the Studio on the computer asks its engine something
    assert again.get("/", headers=PAGE).text == "studio /"
    # 30 days with no visit.
    kept = json.loads(file.read_text())
    world.app.state.door.devices[0]["seen"] -= 31 * 86400
    assert again.get("/vinci-api/runs").status_code == 401
    assert json.loads(file.read_text())["devices"] == [] != kept["devices"]


def test_a_damaged_hash_lets_nobody_in(open_world: World) -> None:
    one = open_world.paired()
    open_world.app.state.door.devices[0]["hash"] = "\u0915"
    assert one.get("/vinci-api/runs").status_code == 401


@pytest.mark.parametrize("text", ["", "{}", "[]", '{"on": true, "devices": [{"id": 1}]}', "\0"])
def test_a_damaged_file_opens_nothing(tmp_path: Path, text: str) -> None:
    (tmp_path / "phone.json").write_text(text)
    assert phone.Door(None, tmp_path).devices == []


def test_the_next_port_when_one_is_in_use(world: World) -> None:
    with _another_program("0.0.0.0"):
        world.mac.post("/phone", json={"on": True})
        assert phone.PORT < world.app.state.door.port < phone.PORT + 10
        assert world.phone().get("/pair").status_code == 200
    world.mac.post("/phone", json={"on": False})
    with _another_program(
        "127.0.0.1"
    ):  # only on this computer: Tailscale would find it, not the door
        world.mac.post("/phone", json={"on": True})
        assert phone.PORT < world.app.state.door.port < phone.PORT + 10


def test_the_addresses(monkeypatch: pytest.MonkeyPatch) -> None:
    found = ["100.101.1.2", "192.168.1.5", "127.0.0.1", "192.168.1.5", "8.8.8.8", "169.254.1.1"]
    monkeypatch.setattr(phone, "_own_addresses", lambda: found)
    assert phone.addresses(4313) == [
        {"url": "http://192.168.1.5:4313", "kind": "home"},
        {"url": "http://100.101.1.2:4313", "kind": "tailscale"},
    ]


def test_the_names() -> None:
    assert phone._named(IPHONE) == "iPhone, Safari"
    pixel = "Mozilla/5.0 (Linux; Android 16; Pixel 10) Chrome/143.0 Mobile Safari/537.36"
    assert phone._named(pixel) == "Android, Chrome"
    assert phone._named("") == "A device"


NAME = "studio.tail1234.ts.net"


class Tailscale:
    """The Tailscale of this computer: what it serves, and the answers of its command line."""

    def __init__(self) -> None:
        self.state, self.caps, self.fails = "Running", {"https": None}, ""
        self.tcp: dict[str, Any] = {"443": {"HTTPS": True}}  # another program's
        self.web = {f"{NAME}:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3773"}}}}
        self.ready = True  # the certificate is there
        self.name, self.slow = NAME, 0.0

    def run(self, *args: str) -> str:
        time.sleep(self.slow)
        if self.fails:
            raise tailscale.TailscaleProblem(self.fails)
        if args[0] == "status":
            me = {"DNSName": f"{self.name}.", "CapMap": self.caps}
            return json.dumps({"BackendState": self.state, "Self": me})
        if args[1] == "status":
            return json.dumps({"TCP": self.tcp, "Web": self.web} if self.tcp else None)
        port = next(one for one in args if one.startswith("--https=")).partition("=")[2]
        if args[-1] == "off":
            assert "--set-path=/" in args
            del self.tcp[port]
            self.web = {at: site for at, site in self.web.items() if not at.endswith(f":{port}")}
        else:
            assert args[1] == "--bg"
            self.tcp[port] = {"HTTPS": True}
            self.web[f"{self.name}:{port}"] = {"Handlers": {"/": {"Proxy": args[-1]}}}
        return ""


@pytest.fixture
def tail(open_world: World, monkeypatch: pytest.MonkeyPatch) -> Tailscale:
    one = Tailscale()
    monkeypatch.setattr(tailscale, "_run", one.run)
    monkeypatch.setattr(tailscale, "_CHANGES", threading.Lock())  # as in a new process
    monkeypatch.setattr(tailscale, "answers", lambda at: one.ready)
    monkeypatch.setattr(phone, "_own_addresses", lambda: ["192.168.1.5", "100.101.1.2"])
    return one


@contextlib.contextmanager
def _another_program(host: str) -> Iterator[None]:
    """It has the first port of the door."""
    with socket.socket() as other:
        if (
            sys.platform != "win32"
        ):  # a connection of this test that ended a moment ago is no program
            other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        other.bind((host, phone.PORT))
        other.listen()
        yield


def _entry(world: World) -> str:
    """The port of the door's HTTPS address."""
    return str(world.app.state.door.port + 100)


def _secure(world: World, on: bool = True) -> dict[str, Any]:
    return dict(world.mac.post("/phone/https", json={"on": on}).json())


def test_the_https_address_of_tailscale(open_world: World, tail: Tailscale) -> None:
    world, port = open_world, _entry(open_world)
    host = f"{NAME}:{port}"
    # Before: that name is the one of a website.
    assert world.phone(host=host).get("/pair").status_code == 403
    state = _secure(world)
    assert (state["https"], state["https_error"]) == ("on", "")
    assert [row["url"] for row in state["addresses"]] == [
        f"http://192.168.1.5:{int(port) - 100}",
        f"https://{host}",
    ]
    # A device comes in there, and its cookie goes only over HTTPS.
    one = world.phone(host=host, origin=f"https://{host}")
    answer = one.post("/pair", content=world.code())
    cookie = answer.headers["set-cookie"]
    assert "; secure" in cookie.lower()
    one.headers["cookie"] = cookie.partition(";")[0]
    assert "; secure" in one.get("/", headers=PAGE).headers["set-cookie"].lower()
    assert one.post("/vinci-api/projects", json={"name": "Away"}).status_code == 200
    # Not the same name without HTTPS, on another port, or from another page.
    for origin in (f"http://{host}", f"https://{NAME}", "https://evil.example"):
        answer = one.post("/vinci-api/projects", json={"name": "x"}, headers={"origin": origin})
        assert answer.status_code == 403, origin
    for other in (f"{NAME}:443", f"other.ts.net:{port}"):
        assert one.get("/vinci-api/runs", headers={"host": other}).status_code == 403, other
    # The cookie of the address without HTTPS still has no such mark.
    assert "; secure" not in str(world.phone().post("/pair", content=world.code()).headers).lower()
    # Off: only its own port goes.
    assert _secure(world, on=False)["https"] == ""
    assert list(tail.tcp) == ["443"] and list(tail.web) == [f"{NAME}:443"]
    assert one.get("/vinci-api/runs").status_code == 403


def test_the_https_address_comes_back(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch
) -> None:
    world, port = open_world, _entry(open_world)
    _secure(world)
    # It is there only while the door is open, also when Vinci ends.
    assert world.mac.post("/phone", json={"on": False}).json()["https"] != "on"
    assert port not in tail.tcp
    assert world.mac.post("/phone", json={"on": True}).json()["https"] == "on"
    world.stop()
    assert port not in tail.tcp
    # Tailscale starts later than Vinci.
    monkeypatch.setattr(phone, "AGAIN_SECONDS", 0.05)
    tail.state = "Stopped"
    world.start()
    _until(lambda: "not connected" in world.mac.get("/phone").json()["https_error"])
    tail.state = "Running"
    _until(lambda: world.mac.get("/phone").json()["https"] == "on")
    assert world.mac.get("/phone").json()["https_error"] == ""


def test_fast_presses_leave_no_door_open(open_world: World, tail: Tailscale) -> None:
    world = open_world
    _secure(world)
    tail.slow = 0.1
    presses = [
        threading.Thread(target=lambda on=on: world.mac.post("/phone", json={"on": on}))
        for on in (False, True, False, True)
    ]
    for one in presses:
        one.start()
        time.sleep(0.05)
    for one in presses:
        one.join(20)
        assert not one.is_alive()
    assert world.mac.post("/phone", json={"on": False}).json()["on"] is False
    for port in range(phone.PORT, phone.PORT + 3):
        with pytest.raises(httpx.ConnectError):
            httpx.get(f"http://127.0.0.1:{port}/")
    assert list(tail.tcp) == ["443"]


def test_the_phone_is_turned_off_during_the_set_up(open_world: World, tail: Tailscale) -> None:
    world, tail.ready = open_world, False
    press = threading.Thread(target=lambda: _secure(world))
    press.start()
    time.sleep(0.3)
    assert world.mac.post("/phone", json={"on": False}).json()["on"] is False
    press.join(10)
    assert list(tail.tcp) == ["443"]
    assert not world.app.state.door._securing


@pytest.mark.parametrize("wait", [0, 0.25, 0.45, 0.7])  # before, in and after the look of Tailscale
def test_a_slow_tailscale_leaves_no_entry(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch, wait: float
) -> None:
    """The person turns it off while ``tailscale serve`` works on it."""
    monkeypatch.setattr(phone, "SOON_SECONDS", 0)
    tail.slow = 0.2
    _secure(open_world)
    time.sleep(wait)
    open_world.mac.post("/phone", json={"on": False})
    time.sleep(1)
    assert list(tail.tcp) == ["443"]


def test_an_entry_that_stayed_goes_later(open_world: World, tail: Tailscale) -> None:
    world, port = open_world, _entry(open_world)
    _secure(world)
    tail.fails = "It does not answer."
    assert world.mac.post("/phone", json={"on": False}).json()["on"] is False
    assert port in tail.tcp and world.app.state.door.stale == int(port)
    world.stop()
    tail.fails = ""
    world.start()  # the phone is off, and stays off
    _until(lambda: port not in tail.tcp)
    _until(lambda: json.loads((world.home / "phone.json").read_text())["stale"] == 0)
    # The same with the phone on and HTTPS off.
    world.mac.post("/phone", json={"on": True})
    _secure(world)
    tail.fails = "It does not answer."
    _secure(world, on=False)
    assert port in tail.tcp
    world.stop()
    tail.fails = ""
    world.start()
    _until(lambda: port not in tail.tcp)


def test_on_and_off_while_an_old_entry_goes(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = open_world
    _secure(world)
    tail.fails = "It does not answer."
    world.mac.post("/phone", json={"on": False})
    kept = json.loads((world.home / "phone.json").read_text())
    assert kept["stale"] and kept["https"]
    world.stop()
    monkeypatch.setattr(phone, "SOON_SECONDS", 0)
    tail.fails, tail.slow = "", 0.2
    world.start()
    time.sleep(0.1)  # it looks who has the port
    world.mac.post("/phone", json={"on": True})
    time.sleep(1.2)
    assert world.mac.get("/phone").json()["https"] == "on"
    world.mac.post("/phone", json={"on": False})
    assert list(tail.tcp) == ["443"]


@pytest.mark.parametrize("on", [True, False])
def test_an_old_entry_goes_when_tailscale_starts_late(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch, on: bool
) -> None:
    world, old = open_world, _entry(open_world)
    _secure(world)
    tail.fails = "It does not answer."
    if not on:
        world.mac.post("/phone", json={"on": False})
    world.stop()
    monkeypatch.setattr(phone, "AGAIN_SECONDS", 0.05)
    with _another_program("0.0.0.0"):  # another program has the port of the door now
        world.start()
        time.sleep(0.3)
        assert old in tail.tcp
        tail.fails = ""
        _until(lambda: old not in tail.tcp)
        if on:
            _until(lambda: world.mac.get("/phone").json()["https"] == "on")


def test_a_normal_end_leaves_nothing_to_take_away(open_world: World, tail: Tailscale) -> None:
    """Another Vinci can have the port next: its entry must stay."""
    _secure(open_world)
    entry = int(_entry(open_world))
    open_world.stop()
    kept = json.loads((open_world.home / "phone.json").read_text())
    assert (kept["https"], kept["stale"]) == (entry, 0)
    open_world.start()


def test_what_the_page_takes_for_a_code() -> None:
    rule = re.search(r"/\^(.*)\$/\.test\(given\)", phone.PAGE.read_text())
    assert rule
    for code in ("ABCD-2345", "ZZZZ-9999"):
        assert re.fullmatch(rule[1], code)
    for place in ("settings", "SETTINGS", "shows/x", "abcd-2345", "ABCD-234", "phone"):
        assert not re.fullmatch(rule[1], place)


def test_the_door_and_the_agents_end_at_the_same_time(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch
) -> None:
    agents = pytest.importorskip("vinci_daemon.olf_agents")
    ended = threading.Event()
    monkeypatch.setattr(agents, "shut_down", ended.set)
    _secure(open_world)
    tail.slow = 30
    end = threading.Thread(target=open_world.stop)
    end.start()
    assert ended.wait(2)
    end.join()


def test_vinci_ends_during_the_set_up(open_world: World, tail: Tailscale) -> None:
    world, port = open_world, _entry(open_world)
    tail.ready = False  # the certificate takes long
    state = _secure(world)
    assert (state["https"], state["https_error"]) == ("wait", "")
    # As a kill: what is in the file and in Tailscale at this moment.
    kept, served = (world.home / "phone.json").read_text(), (dict(tail.tcp), dict(tail.web))
    assert port in served[0]
    start = time.monotonic()
    world.stop()
    assert time.monotonic() - start < 5
    (world.home / "phone.json").write_text(kept)
    tail.tcp, tail.web = served
    tail.ready = True
    world.start()
    _until(lambda: world.mac.get("/phone").json()["https"] == "on")
    _secure(world, on=False)
    assert list(tail.tcp) == ["443"]


def test_tailscale_that_hangs_does_not_hold_the_end(open_world: World, tail: Tailscale) -> None:
    _secure(open_world)
    tail.slow, start = 30, time.monotonic()
    open_world.stop()
    assert time.monotonic() - start < 7  # the Mac app waits 8 seconds
    tail.slow, tailscale._CHANGES = 0, threading.Lock()  # a new process
    open_world.start()
    _until(lambda: open_world.mac.get("/phone").json()["https"] == "on")


def test_another_port_and_another_name(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = open_world
    _secure(world)
    kept, served = (world.home / "phone.json").read_text(), (dict(tail.tcp), dict(tail.web))
    world.stop()
    # It was killed, and another program has the port of the door now.
    (world.home / "phone.json").write_text(kept)
    tail.tcp, tail.web = served
    monkeypatch.setattr(phone, "AGAIN_SECONDS", 0.05)
    with _another_program("0.0.0.0"):
        world.start()
        _until(lambda: world.mac.get("/phone").json()["https"] == "on")
        assert sorted(tail.tcp) == sorted(["443", str(world.app.state.door.port + 100)])
        # The computer gets another name.
        tail.name = "other.tail1234.ts.net"
        _until(lambda: "other" in world.mac.get("/phone").json()["addresses"][-1]["url"])
        # Tailscale stops for a moment: a device that is there goes on.
        at, tail.state = world.app.state.door.secure, "Stopped"
        _until(lambda: world.mac.get("/phone").json()["https"] == "wait")
        assert world.phone(host=at).get("/pair").status_code == 200


def _until(done: Any) -> None:
    end = time.monotonic() + 10
    while not done():
        assert time.monotonic() < end
        time.sleep(0.02)


def test_why_there_is_no_https_address(
    open_world: World, tail: Tailscale, monkeypatch: pytest.MonkeyPatch
) -> None:
    world, port = open_world, _entry(open_world)
    monkeypatch.setattr(phone, "READY_SECONDS", 0)

    def refused(why: str) -> None:
        state = _secure(world)
        assert state["https"] == "" and why in state["https_error"]
        assert json.loads((world.home / "phone.json").read_text())["https"] == 0

    tail.fails = "Tailscale is not installed on this computer."
    refused("not installed")
    tail.fails, tail.state = "", "NeedsLogin"
    refused("not connected")
    tail.state, tail.caps = "Running", {"ssh": None}
    refused("https://login.tailscale.com/admin/dns")
    tail.caps, tail.ready = {"https": None}, False  # no certificate: nothing stays behind
    refused("does not answer")
    assert port not in tail.tcp
    # Another program has the port: it stays, also when it is a page as ours.
    tail.ready, tail.tcp[port] = True, {"TCPForward": "127.0.0.1:22"}
    refused("Another program")
    tail.tcp[port] = {"HTTPS": True}
    tail.web[f"{NAME}:{port}"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9999"}}}
    refused("Another program")
    assert port in tail.tcp and f"{NAME}:{port}" in tail.web
    del tail.tcp[port], tail.web[f"{NAME}:{port}"]
    assert _secure(world)["https"] == "on"


def test_the_command_line_of_tailscale(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tailscale, "PLACES", ())
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(tailscale.TailscaleProblem, match="not installed"):
        tailscale._run("status")
    monkeypatch.setattr(tailscale, "PLACES", (sys.executable,))
    assert tailscale._run("-c", "import os; print(os.environ['TAILSCALE_BE_CLI'])").strip() == "1"
    with pytest.raises(tailscale.TailscaleProblem, match="Tailscale said: Access denied"):
        tailscale._run("-c", "import sys; sys.exit('Access denied')")
    with pytest.raises(tailscale.TailscaleProblem, match="does not understand"):
        tailscale._read("-c", "print('?')")

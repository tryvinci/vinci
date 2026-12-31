"""The Studio on the person's phone (COREPRODUC-1117), as Network access of T3 Code.

The Studio and the daemon stay on 127.0.0.1. When the person turns it on (Settings > Phone, or
``vinci studio --lan``), one more listener opens for the network: the door. It lets in a device
that has a cookie, and gives a cookie only for a code that this computer shows: one time, for 10
minutes. Behind the door is the whole Studio: a call of ``/vinci-api`` goes to this daemon in this
process, and a page or a file of the Studio comes from the Studio's own server on this computer. A
device cannot use ``/phone``, so it cannot let in another one.

``$VINCI_HOME/phone.json`` (0600) keeps if the door is open and which devices may come in: only
the hash of each cookie. HTTP is not encrypted, so the Studio tells the person to use a network
that they trust, or Tailscale, whose address is one of ``addresses``. The person's Tailscale can
also give the door an HTTPS address (``vinci_daemon.tailscale``): only there does a phone's browser
let a page use the microphone.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import http.client
import ipaddress
import json
import logging
import os
import re
import secrets
import socket
import struct
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import uvicorn
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from uvicorn.protocols.http.h11_impl import H11Protocol

from vinci_daemon import tailscale
from vinci_daemon.bridge_auth import _near
from vinci_daemon.sockets import PatientSocket

log = logging.getLogger("vinci.phone")
PAGE = Path(__file__).with_name("phone.html")  # where a device gives the code
PORT = 4313  # 4310: the daemon, 4311: vinci studio, 4312: the apps. In use: the next free one
HTTPS_UP = 100  # the HTTPS address of Tailscale has the port of the door and this: 4413
AGAIN_SECONDS = 30  # Tailscale can start later than Vinci, stop, or get a new name
SOON_SECONDS = 2  # so long a press waits for the address
READY_SECONDS = 40  # the first certificate of a computer takes some seconds
MOST = 100  # connections at a time: more could take all open files of the engine
SILENT_SECONDS = 20  # a connection with no request
API = "/vinci-api"
COOKIE = "vinci_phone"
CSP = (
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'"
)
LETTERS = "23456789ABCDEFGHJKMNPQRSTVWXYZ"  # none that a person takes for another one
CODE_SECONDS = 600
KEPT_DAYS = 30  # a device that did not come for so long needs a new code
FROM_PHONE = "vinci.phone"  # in the ASGI scope of a request that came through the door
# What the daemon gets of a device's request, as from the Studio (lib/proxy-guard.ts).
PASSED = {b"accept", b"accept-language", b"content-type", b"content-length", b"range"}
PASSED |= {b"x-vinci-operation-id", b"if-none-match", b"if-modified-since"}
ASKED = ("accept", "accept-encoding", "range", "if-none-match", "if-modified-since")
NOT_BACK = {"connection", "keep-alive", "transfer-encoding", "content-length", "date", "location"}
WRONG = "This code is not right, or it was used already, or it is too old. Get a new one on your "
WRONG += "computer: Settings, then Phone."
OUT = "This device is not connected any more. Load this page again, then type a new code from your "
OUT += "computer: Settings, then Phone."
WAIT = "Vinci is not ready on your computer. Open it there, then load this page again."


class _Server(uvicorn.Server):
    """A second server in the loop of the daemon: the signals belong to the first one."""

    @contextlib.contextmanager
    def capture_signals(self) -> Iterator[None]:
        yield


class _Line(H11Protocol):
    """A connection of the network. Bug fixed in the review of 0.8.0 (0 reports): 300 of them with
    no word, from anybody, took the open files of the engine, and Vinci stopped answering."""

    def connection_made(self, transport: Any) -> None:
        super().connection_made(transport)
        if len(self.connections) > MOST:
            transport.abort()
        self.loop.call_later(SILENT_SECONDS, self._ask)

    def _ask(self) -> None:
        """End a line with no request, or with an unfinished one after an answer."""
        if self.transport.is_closing():  # it sends the rest of its last answer
            return
        done = self.cycle is None or self.cycle.response_complete
        if done and self.timeout_keep_alive_task is None:
            self.transport.abort()
        else:
            self.loop.call_later(SILENT_SECONDS, self._ask)


async def _aside(work: Callable[..., Any], *args: Any) -> Any:
    """``work`` in a thread that nobody waits for at the end: Tailscale can hang, and the app
    gives Vinci 8 seconds to end."""
    loop, done = asyncio.get_running_loop(), asyncio.get_running_loop().create_future()

    def tell(put: Callable[[Any], None], value: Any) -> None:
        if not done.done():  # else the caller has gone
            put(value)

    def run() -> None:
        try:
            how = (done.set_result, work(*args))
        except Exception as exc:
            how = (done.set_exception, exc)
        with contextlib.suppress(RuntimeError):  # the loop has ended
            loop.call_soon_threadsafe(tell, *how)

    threading.Thread(target=run, name="vinci-tailscale", daemon=True).start()
    return await done


class Door:
    """The listener for the person's devices, and which of them may come in.

    Args:
        app: The daemon.
        home: ``$VINCI_HOME``.
        port: The first port to try.
    """

    def __init__(self, app: Any, home: Path, port: int = PORT) -> None:
        self._app, self._file, self._first = app, home / "phone.json", port
        self.port, self.studio, self.error, self.unsaved = 0, 0, "", ""
        self._server: _Server | None = None
        self._task: asyncio.Task[None] | None = None
        self._code, self._until = "", 0.0
        self._turning = asyncio.Lock()  # one press after the other
        self.on, self.devices = False, []  # type: bool, list[dict[str, Any]]
        self.https = 0  # its port in Tailscale when the person set up the HTTPS address
        self.stale = 0  # one that can still be in Tailscale: from a set-up or a run that broke off
        self.secure, self.insecure = "", ""  # its host and port, or why it is not there now
        self._securing: asyncio.Task[None] | None = None
        try:
            kept = json.loads(self._file.read_text(encoding="utf-8"))
            self.on, self.https = kept["on"] is True, int(kept.get("https", 0))
            self.stale = int(kept.get("stale", 0))
            self.devices = [
                {key: kind(one[key]) for key, kind in _FIELDS.items()} for one in kept["devices"]
            ]
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError) as exc:
            log.warning("phone.json does not read, so no device can come in: %s", exc)

    # The listener

    async def start(self) -> None:
        """At the start of Vinci: as the person left it."""
        if self.on:
            await self.open()
        elif self.stale:
            self._securing = asyncio.create_task(self._tidy())

    async def open(self) -> None:
        """Listen on the network. ``error`` says why it does not."""
        if self._task and not self._task.done():
            return
        if self._securing:  # an old entry goes at this moment
            await self._unsecure()
        self.error, sock = "", None
        for port in range(self._first, self._first + 10):
            if _answers(port):  # macOS gives 0.0.0.0 too, but Tailscale would find that program
                self.error = "no free port for your phone"
                continue
            sock = PatientSocket(socket.AF_INET, socket.SOCK_STREAM)
            if sys.platform == "win32":  # else two programs can share a port there
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("0.0.0.0", port))  # noqa: S104 - the door is for the network
                break
            except OSError as exc:
                sock.close()
                sock, self.error = None, f"no free port for your phone: {exc}"
        if sock is None:
            log.warning("%s", self.error)
            return
        self.error, self.port = "", port
        config = uvicorn.Config(
            self,
            lifespan="off",
            ws="none",
            http=_Line,
            backlog=64,
            log_config=None,
            access_log=False,
            server_header=False,
            timeout_graceful_shutdown=2,
        )
        self._server = _Server(config)
        self._task = asyncio.create_task(self._server.serve(sockets=[sock]))
        log.info("the Studio is open for %d devices on port %d", len(self.devices), port)
        if self.https:
            self._securing = asyncio.create_task(self._secure())
        elif self.stale:
            self._securing = asyncio.create_task(self._tidy())

    async def close(self) -> None:
        """Stop listening. The devices stay in the list."""
        server, task = self._server, self._task
        self._server, self._task, self._code = None, None, ""
        if server:
            server.should_exit = True
        await self._unsecure()
        if task:
            await task
            log.info("the Studio is closed for other devices")

    async def turn(self, on: bool) -> None:
        """Bug fixed in the review of 0.8.0 (0 reports): two fast presses left a door open that
        nobody could close."""
        async with self._turning:
            self.on = on
            await (self.open() if on else self.close())
            self._save()
            if self.opened and self.https:
                await self._soon()

    # The HTTPS address of the person's Tailscale

    async def _secure(self) -> None:
        """Get the address and keep it: Tailscale can start later than Vinci, stop, or give the
        computer a new name."""
        while True:
            try:
                await self._serve()
            except tailscale.TailscaleProblem as exc:
                self.insecure = str(exc)  # a device that is there goes on
            await asyncio.sleep(AGAIN_SECONDS)

    async def _serve(self) -> None:
        """The address, after it answered here: the first page on the phone does not wait for it."""
        entry, end = self.port + HTTPS_UP, time.monotonic() + READY_SECONDS
        if self.stale != entry:  # the door has another port now
            await self._take_away()
            if self.stale:
                raise tailscale.TailscaleProblem("Tailscale does not answer on this computer.")
        if (self.https, self.stale) != (entry, entry):  # first: Vinci can end at any moment
            self.https = self.stale = entry
            self._save()
        me = (
            asyncio.current_task()
        )  # a press takes it out of _securing, and then takes the entry away
        at = await _aside(tailscale.serve, entry, self.port, lambda: self._securing is me)
        while at != self.secure and not await _aside(tailscale.answers, at):
            if time.monotonic() > end:
                raise tailscale.TailscaleProblem(
                    "Tailscale made the address, but it does not answer. Try again in a minute."
                )
            await asyncio.sleep(1)
        self.secure, self.insecure = at, ""

    async def _set_up(self) -> None:
        """The first time: when it does not work, nothing stays, and the person sees why."""
        try:
            await self._serve()
        except tailscale.TailscaleProblem as exc:
            self.https, self.insecure = 0, str(exc)
            self._save()
            await self._take_away()
            return
        await asyncio.sleep(AGAIN_SECONDS)
        await self._secure()

    async def _take_away(self) -> None:
        self.secure = ""
        if self.stale and await _aside(tailscale.stop, self.stale, self.stale - HTTPS_UP):
            self.stale = 0
            self._save()  # else it can take the entry of another Vinci at the next start

    async def _tidy(self) -> None:
        """Take an old entry away, also when Tailscale starts later than Vinci."""
        while self.stale:
            await self._take_away()
            await asyncio.sleep(AGAIN_SECONDS if self.stale else 0)

    async def _unsecure(self) -> None:
        task, self._securing = self._securing, None
        if task and not task.done():
            task.cancel()
            await asyncio.wait([task])
        with contextlib.suppress(TimeoutError):  # it hangs: the next start or press takes it away
            await asyncio.wait_for(self._take_away(), 3)

    async def _soon(self) -> None:
        """Wait a moment for the address: mostly it is there at once, and the person sees it."""
        end = time.monotonic() + SOON_SECONDS
        while not (self.secure or self.insecure) and time.monotonic() < end:
            await asyncio.sleep(0.05)

    async def turn_https(self, on: bool) -> None:
        """Set up the HTTPS address, or take it away. ``insecure`` says why it is not there."""
        async with self._turning:
            await self._unsecure()
            self.https, self.insecure = 0, ""
            self._save()
            if on and self.opened:
                self._securing = asyncio.create_task(self._set_up())
                await self._soon()

    @property
    def opened(self) -> bool:
        return bool(self._task and not self._task.done())

    def saw(self, scope: Any) -> None:
        """Learn the port of the Studio from a request that it passed on (``X-Forwarded-Host``)."""
        if FROM_PHONE in scope:
            return
        for name, value in scope["headers"]:
            if name == b"x-forwarded-host":
                at = _host(value.decode("latin-1"))
                if at and at.hostname in ("127.0.0.1", "localhost") and at.port:
                    self.studio = at.port

    # The devices

    def code(self) -> str:
        """A new code. The one before it does not work any more."""
        self._code = "".join(secrets.choice(LETTERS) for _ in range(8))
        self._until = time.monotonic() + CODE_SECONDS
        return f"{self._code[:4]}-{self._code[4:]}"

    async def _let_in(self, given: str, agent: str) -> str:
        """The cookie for a device with the right code, else "" after a second. With ``MOST``
        connections nobody finds one of 6 * 10^11 codes in 10 minutes."""
        code = self._code if time.monotonic() < self._until else ""
        if not code or not _same(re.sub(r"[^0-9A-Z]", "", given.upper()), code):
            log.warning("a device came with a wrong code")
            await asyncio.sleep(1)
            return ""
        self._code = ""
        secret, now = secrets.token_urlsafe(32), time.time()
        row = {"id": secrets.token_hex(6), "hash": _hash(secret), "name": _named(agent)}
        self.devices.append(row | {"since": now, "seen": now})
        self._save()
        log.info("%s came in", row["name"])
        return f"{row['id']}.{secret}"

    def _known(self, cookie: str) -> dict[str, Any] | None:
        """The device with this cookie. It stays while it comes at least once in 30 days."""
        name, _, secret = cookie.partition(".")
        row = next((one for one in self.devices if one["id"] == name), None)
        if row is None or not _same(_hash(secret), row["hash"]):
            return None
        now = time.time()
        if now - row["seen"] > KEPT_DAYS * 86400:
            self.remove(name)
            return None
        if now - row["seen"] > 60:
            row["seen"] = now
            self._save()
        return row

    def remove(self, name: str) -> bool:
        """Take a device out: its next request needs a new code."""
        left = [one for one in self.devices if one["id"] != name]
        found, self.devices = len(left) < len(self.devices), left
        if found:
            self._save()
            log.info("a device was removed")
        return found

    def remove_all(self) -> None:
        self.devices = []
        self._save()
        log.info("all devices were removed")

    def _save(self) -> None:
        """Keep the state. A disk that is full or read-only must not keep the door open."""
        kept = {"on": self.on, "https": self.https, "stale": self.stale, "devices": self.devices}
        new = self._file.with_suffix(".tmp")
        try:
            self._file.parent.mkdir(parents=True, exist_ok=True)
            new.unlink(missing_ok=True)
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
            with os.fdopen(os.open(new, flags, 0o600), "w", encoding="utf-8") as file:
                json.dump(kept, file, indent=1)
            new.replace(self._file)
            self.unsaved = ""
        except OSError as exc:
            log.warning("phone.json: %s", exc)
            self.unsaved = "Vinci could not save this: is the disk full? After a restart, a device "
            self.unsaved += "that you removed can come in again."

    # The door

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        request = Request(scope, receive)
        path, host = scope["path"], request.headers.get("host", "")
        at, origin = _host(host), request.headers.get("origin")
        reads = scope["method"] in ("GET", "HEAD")
        secure = bool(self.secure) and host.lower() == self.secure
        scheme = "https" if secure else "http"
        answer: Response | None = None
        # A website that points its name at this computer.
        if at is None or not (secure or _near(at.hostname)):
            answer = JSONResponse({"detail": "not for a website"}, 403)
        elif not reads and origin != f"{scheme}://{host}":
            answer = JSONResponse({"detail": "not for another website"}, 403)
        elif path == "/pair":
            answer = await self._pair(request, secure)
        elif not (known := self._known(request.cookies.get(COOKIE, ""))):
            page = "text/html" in request.headers.get("accept", "")
            detail = {"detail": OUT}
            answer = RedirectResponse("/pair", 303) if page else JSONResponse(detail, 401)
        elif path.startswith(f"{API}/"):
            return await self._app(self._inside(scope), receive, send)
        # The Studio's own answers to its app, and another spelling of the way to the daemon.
        elif not reads or path.startswith("/api/") or "vinci-api" in path:
            answer = JSONResponse({"detail": "not found"}, 404)
        else:
            answer = await run_in_threadpool(self._page, request)
            if path == "/" and known:  # it came again: 30 more days
                _keep(answer, request.cookies[COOKIE], secure)
        await answer(scope, receive, send)

    def _inside(self, scope: Any) -> dict[str, Any]:
        """A request of a device as the daemon gets it from the Studio on this computer: the door
        looked at its host and its origin, and an agent here cannot open a link to the door."""
        headers = [(name, value) for name, value in scope["headers"] if name in PASSED]
        headers.append((b"host", b"127.0.0.1"))
        if self.studio:
            headers.append((b"x-forwarded-host", f"127.0.0.1:{self.studio}".encode()))
        if token := os.environ.get("VINCI_BRIDGE_TOKEN", "").strip():
            headers.append((b"authorization", f"Bearer {token}".encode()))
        cut = {key: scope[key][len(API) :] for key in ("path", "raw_path")}
        # An agent that a phone starts gets the daemon's own address for its tools, not the door.
        server = ("127.0.0.1", int(os.environ.get("VINCI_DAEMON_PORT") or 4310))
        return {**scope, **cut, "headers": headers, "server": server, FROM_PHONE: True}

    def _page(self, request: Request) -> Response:
        """A page or a file of the Studio, from its own server on this computer."""
        path = request.scope["raw_path"].decode("latin-1")
        path += f"?{request.url.query}" if request.url.query else ""
        headers = {key: request.headers[key] for key in ASKED if key in request.headers}
        try:
            if not self.studio:
                raise OSError("no Studio yet")
            studio = http.client.HTTPConnection("127.0.0.1", self.studio, timeout=20)
            with contextlib.closing(studio):
                studio.request(request.method, path, headers=headers)
                got = studio.getresponse()
                body = got.read()
        except (OSError, http.client.HTTPException) as exc:
            log.warning("the Studio does not answer a device: %s", exc)
            page = PAGE.read_text(encoding="utf-8")
            return HTMLResponse(re.sub(r"(?s)<p id=.*</script>", f"<p>{WAIT}</p>", page), 503)
        answer = Response(body, got.status)
        del answer.headers["content-length"]
        answer.headers["content-length"] = str(got.headers.get("content-length") or len(body))
        for key, value in got.getheaders():
            if key.lower() not in NOT_BACK:
                answer.headers[key] = value
        return answer

    async def _pair(self, request: Request, secure: bool) -> Response:
        """The page where a device gives the code, and its answer."""
        if request.method == "GET":
            page = HTMLResponse(PAGE.read_text(encoding="utf-8"))
            page.headers["content-security-policy"] = CSP
            page.headers["cache-control"] = "no-store"
            page.headers["referrer-policy"] = "no-referrer"
            return page
        if request.method != "POST":
            return JSONResponse({"detail": "not found"}, 404)
        given = b""
        with contextlib.suppress(TimeoutError):  # one that never ends would keep its place
            async with asyncio.timeout(SILENT_SECONDS):
                async for part in request.stream():
                    given += part
                    if len(given) > 200:
                        return JSONResponse({"detail": WRONG}, 403)
        if self._known(request.cookies.get(COOKIE, "")):  # the same link again
            return JSONResponse({"ok": True})
        text = given.decode("utf-8", "replace")
        cookie = await self._let_in(text, request.headers.get("user-agent", ""))
        if not cookie:
            return JSONResponse({"detail": WRONG}, 403)
        answer = JSONResponse({"ok": True})
        _keep(answer, cookie, secure)
        return answer


_FIELDS: dict[str, Any] = {"id": str, "hash": str, "name": str, "since": float, "seen": float}


def _same(one: str, two: str) -> bool:
    return secrets.compare_digest(one.encode(), two.encode())


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def _host(value: str) -> Any:
    """A host with its port, or None."""
    try:
        at = urlsplit(f"//{value}")
        _ = at.port  # a wrong one raises
        return at if at.hostname else None
    except ValueError:
        return None


def _keep(answer: Response, cookie: str, secure: bool) -> None:
    age = KEPT_DAYS * 86400
    answer.set_cookie(COOKIE, cookie, max_age=age, httponly=True, samesite="lax", secure=secure)


def _named(agent: str) -> str:
    """A device in words, from its browser's name for itself: ``iPhone, Safari``."""
    kinds = {"iPhone": "iPhone", "iPad": "iPad", "Android": "Android", "Windows": "Windows"}
    kinds |= {"Macintosh": "Mac", "Linux": "Linux"}
    kind = next((word for key, word in kinds.items() if key in agent), "A device")
    browsers = {"Edg": "Edge", "SamsungBrowser": "Samsung Internet", "Firefox": "Firefox"}
    browsers |= {"FxiOS": "Firefox", "CriOS": "Chrome", "Chrome": "Chrome", "Safari": "Safari"}
    browser = next((word for key, word in browsers.items() if key in agent), "")
    return f"{kind}, {browser}" if browser else kind


def _answers(port: int) -> bool:
    """True when a program listens on this port of 127.0.0.1."""
    try:
        socket.create_connection(("127.0.0.1", port), 0.2).close()
        return True
    except OSError:
        return False


def _own_addresses() -> list[str]:
    """The IPv4 addresses of this computer, the one of its default network first."""
    found: list[str] = []
    with contextlib.suppress(OSError), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.connect(("192.0.2.1", 9))  # an address for documents: nothing is sent
        found.append(probe.getsockname()[0])
    if sys.platform == "win32":
        with contextlib.suppress(OSError):
            rows = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
            found += [str(row[4][0]) for row in rows]
        return found
    import fcntl

    ask = 0xC0206921 if sys.platform == "darwin" else 0x8915  # SIOCGIFADDR
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        for _, name in socket.if_nameindex():
            if name.startswith(("docker", "br-", "veth", "virbr", "bridge")):
                continue  # of containers and virtual computers: no phone is there
            with contextlib.suppress(OSError):  # it has no address
                row = fcntl.ioctl(probe, ask, struct.pack("256s", name.encode()[:15]))
                found.append(socket.inet_ntoa(row[20:24]))
    return found


def addresses(port: int) -> list[dict[str, str]]:
    """Where a device finds the door: ``{"url", "kind"}``, kind ``home`` or ``tailscale``."""
    out = []
    for one in dict.fromkeys(_own_addresses()):
        at = ipaddress.ip_address(one)
        tail = at in ipaddress.ip_network("100.64.0.0/10")
        if tail or (at.is_private and not at.is_loopback and not at.is_link_local):
            url = f"http://{one}:{port}"
            out.append({"url": url, "kind": "tailscale" if tail else "home"})
    return sorted(out, key=lambda row: row["kind"])


class Turn(BaseModel):
    on: bool
    studio: int = 0  # the port of the Studio, from ``vinci studio``


class TurnHttps(BaseModel):
    on: bool


def routes(door: Door) -> APIRouter:
    """Settings > Phone. Only for this computer: a device behind the door gets 403."""
    router = APIRouter(prefix="/phone")

    def here(request: Request) -> None:
        if FROM_PHONE in request.scope:
            raise HTTPException(403, "You can change this only on the computer where Vinci runs.")

    def state() -> dict[str, Any]:
        rows = [{k: v for k, v in one.items() if k != "hash"} for one in door.devices]
        found = addresses(door.port) if door.opened else []
        secure = bool(door.secure and not door.insecure)
        if secure:  # in place of the one without HTTPS, which works too
            found = [one for one in found if one["kind"] == "home"]
            found.append({"url": f"https://{door.secure}", "kind": "tailscale"})
        return {
            "on": door.on,
            "error": door.error or door.unsaved,
            # "wait": it is not there yet, or not now; Vinci tries again.
            "https": "on" if secure else "wait" if door.https else "",
            "https_error": door.insecure,
            "addresses": found,
            "devices": sorted(rows, key=lambda one: -one["seen"]),
        }

    @router.get("")
    async def look(request: Request) -> dict[str, Any]:
        here(request)
        return state()

    @router.post("")
    async def turn(request: Request, body: Turn) -> dict[str, Any]:
        """Open or close the door. It stays so after a restart."""
        here(request)
        if 0 < body.studio < 65536:
            door.studio = body.studio
        await door.turn(body.on)
        return state()

    @router.post("/code")
    async def code(request: Request) -> dict[str, Any]:
        """A new code for one device, for 10 minutes."""
        here(request)
        if not door.opened:
            raise HTTPException(409, "turn on your phone first")
        return {"code": door.code(), "seconds": CODE_SECONDS}

    @router.post("/https")
    async def https(request: Request, body: TurnHttps) -> dict[str, Any]:
        """Set up the HTTPS address in the person's Tailscale, or take it away."""
        here(request)
        if not door.opened:
            raise HTTPException(409, "turn on your phone first")
        await door.turn_https(body.on)
        return state()

    @router.delete("/devices")
    async def remove_all(request: Request) -> dict[str, Any]:
        """Sign out all devices: each needs a new code."""
        here(request)
        door.remove_all()
        return state()

    @router.delete("/devices/{name}")
    async def remove(request: Request, name: str) -> dict[str, Any]:
        here(request)
        if not door.remove(name):
            raise HTTPException(404, "this device is not in the list")
        return state()

    return router

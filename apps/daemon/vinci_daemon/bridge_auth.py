"""Optional bearer gate for internet-facing self-hosted deployments."""

from __future__ import annotations

import ipaddress
import logging
import os
import secrets
import sys
import threading
from urllib.parse import urlsplit

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from vinci_core.credentials import FileBackend
from vinci_core.paths import default_home

log = logging.getLogger("vinci.auth")
_TOKEN_LOCK = threading.Lock()  # two first requests must not make two tokens
# Endings that no public website can have: mDNS, home routers, offices, containers.
INSIDE = (".local", ".localhost", ".localdomain", ".lan", ".home", ".home.arpa", ".corp")
INSIDE += (".internal", ".test")


def _of_an_agent(request: Request) -> bool:
    """True when the request has the token of an agent in a review thread. That token opens
    ``/mcp/thread`` only: no render, no approval, no cut (COREPRODUC-910)."""
    agents = sys.modules.get("vinci_daemon.olf_agents")  # loaded only when vinci_olf is installed
    return bool(agents and request.headers.get("authorization") and agents.turn_of(request))


def _near(host: str | None) -> bool:
    """True for a name of this computer or its own network: no website has one (``INSIDE`` are never
    public). A website that points its name at 127.0.0.1 still sends that name."""
    name = (host or "").rstrip(".").lower()
    if name and name == urlsplit(os.environ.get("VINCI_PUBLIC_BASE_URL", "")).hostname:
        return True  # the address that the person gave this daemon
    if name and name in os.environ.get("VINCI_ALLOWED_HOSTS", "").lower().replace(",", " ").split():
        return True  # more names of the person's own: a tailnet, a router, an office
    try:
        return not ipaddress.ip_address(name).is_global
    except ValueError:  # a name: localhost, a container, a computer of the network
        return bool(name) and ("." not in name or name.endswith(INSIDE))


def _of_a_website(request: Request) -> str:
    """The website that sent the request, or "". Without a bridge token nothing else stops a page
    that the person has open from reading the shows, or from starting a paid render."""
    origin = request.headers.get("origin", "")
    try:
        page = urlsplit(origin)  # a browser extension has a scheme of its own: refused too
        if origin and not (page.scheme in ("http", "https") and _near(page.hostname)):
            return origin
        # The Studio passes requests on with a Host of its own: the name that the browser used
        # is in X-Forwarded-Host. A page can write that, but the Studio replaces it: COREPRODUC-928
        hosts = f"{request.headers.get('host', '')},{request.headers.get('x-forwarded-host', '')}"
        names = (host.strip() for host in hosts.split(","))
        return next((h for h in names if h and not _near(urlsplit(f"//{h}").hostname)), "")
    except ValueError:  # not an address
        return origin or "?"


def agent_token() -> str:
    """The token of the person's own agents (Claude Code, Cursor) in the desktop app, or "".

    The app's bridge token changes at each start and opens everything. This one stays in
    ``$VINCI_HOME/keys`` and opens only ``/mcp``, so an agent stays connected after a restart.
    Delete that file to get a new one.
    """
    if os.environ.get("VINCI_DESKTOP") != "1":
        return ""  # vinci and a server you run yourself: their own rules (SECURITY.md)
    keys = FileBackend(default_home())
    with _TOKEN_LOCK:
        token = keys.get("VINCI_AGENT_TOKEN")
        if not token:
            token = secrets.token_urlsafe(24)
            keys.set("VINCI_AGENT_TOKEN", token)
            log.info("made the token for the person's own agents (/mcp)")
    return token


def _open_paths() -> frozenset[str]:
    # /mcp/thread checks a token of its own (olf_agents): an agent never gets the bridge token.
    # The sign-in callback comes from the person's browser, and checks its one-time ``state``.
    open_paths = frozenset({"/healthz", "/providers/oauth/callback", "/mcp/thread"})
    return open_paths if os.environ.get("VINCI_DESKTOP") == "1" else open_paths | {"/handshake"}


class BridgeAuthMiddleware(BaseHTTPMiddleware):
    """Require Authorization: Bearer <VINCI_BRIDGE_TOKEN> except health checks. Without that
    variable each request passes, but one of a website or with the token of a thread's agent."""

    async def dispatch(self, request: Request, call_next) -> Response:
        token = os.environ.get("VINCI_BRIDGE_TOKEN", "").strip()
        if not token:
            if site := _of_a_website(request):
                log.warning("refused %s to the website %s", request.url.path, site[:100])
                detail = "only a Studio on this computer or its network can do this (for another "
                detail += "address of your own, set VINCI_ALLOWED_HOSTS)"
                return JSONResponse({"detail": detail}, status_code=403)
            if request.url.path != "/mcp/thread" and _of_an_agent(request):
                log.warning("refused %s to the agent of a review thread", request.url.path)
                return JSONResponse({"detail": "not for an agent"}, status_code=403)
            return await call_next(request)
        if request.url.path in _open_paths():
            return await call_next(request)
        auth = request.headers.get("authorization", "")
        expected = f"Bearer {token}"
        if secrets.compare_digest(auth.encode(), expected.encode()):
            return await call_next(request)
        if request.url.path == "/mcp" and (agent := agent_token()):
            if secrets.compare_digest(auth.encode(), f"Bearer {agent}".encode()):
                return await call_next(request)
        return JSONResponse({"detail": "unauthorized"}, status_code=401)

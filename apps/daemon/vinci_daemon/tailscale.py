"""An HTTPS address for the person's phone from their own Tailscale (COREPRODUC-1117), as T3 Code.

``tailscale serve`` gives ``https://<computer>.<tailnet>.ts.net:<port>`` with a certificate, and
passes each request on to a port of this computer. Only devices of the person's tailnet reach it.
Vinci uses the Tailscale that is installed here, by its command line, and adds and removes only the
port that it is asked for: what other programs serve stays.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import ssl
import subprocess
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

import certifi

log = logging.getLogger("vinci.tailscale")
# Where the apps for Mac and Windows put it: a program that the Finder starts has a short PATH.
PLACES = ("/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale")
PLACES += ("/opt/homebrew/bin/tailscale", r"C:\Program Files\Tailscale\tailscale.exe")
_CHANGES = threading.Lock()  # nobody looks while another thread changes: the entry would stay
DNS_PAGE = "https://login.tailscale.com/admin/dns"


class TailscaleProblem(Exception):
    """Why there is no HTTPS address, in words for the person."""


def _run(*args: str) -> str:
    """The answer of ``tailscale <args>``."""
    program = shutil.which("tailscale") or next((one for one in PLACES if Path(one).exists()), "")
    if not program:
        raise TailscaleProblem("Tailscale is not installed on this computer.")
    try:
        done = subprocess.run(
            [program, *args],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            env=os.environ | {"TAILSCALE_BE_CLI": "1"},  # the Mac app's program is both
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        log.warning("tailscale %s: %s", args[0], type(exc).__name__)
        raise TailscaleProblem("Tailscale does not answer on this computer.") from exc
    if done.returncode:
        said = (done.stderr.strip() or done.stdout.strip())[:400]
        log.warning("tailscale %s ended with %d", args[0], done.returncode)
        raise TailscaleProblem(f"Tailscale said: {said or 'nothing'}")
    return done.stdout


def _read(*args: str) -> dict[str, Any]:
    try:
        return json.loads(_run(*args)) or {}  # "null": it serves nothing
    except ValueError as exc:
        raise TailscaleProblem("Vinci does not understand the answer of Tailscale.") from exc


def _holder(port: int, target: str) -> tuple[str, list[str]]:
    """Who has ``port`` in Tailscale: "" (nobody), "ours" (it goes to ``target``) or "other"; and
    its addresses."""
    status, found, at = _read("serve", "status", "--json"), "", []  # type: Any, str, list[str]
    kept = [status, *(status.get("Services") or {}).values()]
    kept += (status.get("Foreground") or {}).values()
    for one in kept:
        if str(port) not in (one.get("TCP") or {}):
            continue
        sites = {k: v for k, v in (one.get("Web") or {}).items() if k.endswith(f":{port}")}
        paths = [row for site in sites.values() for row in (site.get("Handlers") or {}).items()]
        if not paths or any(row != ("/", {"Proxy": target}) for row in paths):
            return "other", []
        found, at = "ours", [*at, *map(str.lower, sites)]
    return found, at


def answers(at: str) -> bool:
    """True when the address of ``serve`` answers: the first certificate takes some seconds."""
    trust = ssl.create_default_context(cafile=certifi.where())
    try:
        with urllib.request.urlopen(f"https://{at}/pair", timeout=8, context=trust):  # noqa: S310
            return True
    except urllib.error.HTTPError as exc:  # 502: Tailscale did not reach the door
        return exc.code != 502
    except OSError as exc:
        log.info("the HTTPS address does not answer yet: %s", type(exc).__name__)
        return False


def serve(port: int, target: int, still: Callable[[], bool] = lambda: True) -> str:
    """Give the server on ``target`` of this computer an HTTPS address in the tailnet.

    Args:
        port: The port of the address.
        target: The port on 127.0.0.1 that gets the requests.
        still: False when the person turned it off in the meantime: then it adds nothing.

    Returns:
        The host and port of the address, as a browser sends it.
    """
    status = _read("status", "--json", "--peers=false")
    me = status.get("Self") or {}
    name = str(me.get("DNSName") or "").rstrip(".").lower()
    if status.get("BackendState") != "Running" or not name:
        raise TailscaleProblem("Tailscale is not connected on this computer. Open it and sign in.")
    if "https" not in me.get("CapMap", ["https"]):  # an old version does not say it
        words = "HTTPS is off in your Tailscale network. Turn on HTTPS Certificates here, then try "
        raise TailscaleProblem(f"{words}again: {DNS_PAGE}")
    to = f"http://127.0.0.1:{target}"
    with _CHANGES:
        if not still():
            raise TailscaleProblem("The person turned it off.")
        who, at = _holder(port, to)
        if who == "other":
            raise TailscaleProblem(f"Another program uses port {port} of your Tailscale.")
        if f"{name}:{port}" not in at:
            _run("serve", "--bg", f"--https={port}", to)
            log.info("Tailscale serves the Studio on port %d", port)
    return f"{name}:{port}"


def stop(port: int, target: int) -> bool:
    """Take the address of ``serve`` away again, if it is there. False: it can still be there."""
    try:
        with _CHANGES:
            if _holder(port, f"http://127.0.0.1:{target}")[0] == "ours":
                _run("serve", f"--https={port}", "--set-path=/", "off")
                log.info("Tailscale does not serve the Studio any more")
    except TailscaleProblem as exc:
        log.warning("the HTTPS address stays in Tailscale: %s", exc)
        return False
    return True

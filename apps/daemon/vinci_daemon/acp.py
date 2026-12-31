"""A small Agent Client Protocol (ACP) client: one agent process, JSON-RPC lines on its stdio.

ACP (https://agentclientprotocol.com) is how an editor talks to a coding agent. This is the client
side that a review thread needs (``olf_agents``): open or load a session, send a prompt, read the
updates, cancel. The client offers no file system and no terminal, and it refuses every permission
request that ``allow`` does not accept.
"""

from __future__ import annotations

import contextlib
import itertools
import json
import logging
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any

log = logging.getLogger("vinci.acp")
VERSION = 1  # the ACP version that the client speaks
MAX_LINE = 20_000_000  # characters: a longer line is not an ACP message


AUTH_REQUIRED = -32000  # of ACP; JSON-RPC uses the number for other errors too


class AcpError(RuntimeError):
    """The agent stopped, did not answer in time, or answered with an error (its own words)."""


class AcpClient:
    """One agent process and its connection. Use it as a context manager: the exit ends the process.

    Args:
        command: The agent's ACP command.
        cwd: The folder of the process.
        env: Its whole environment.
        on_update: Gets each ``session/update`` (the ``update`` object), on the caller's thread. A
            ``tool_call_update`` has the fields of its call too.
        allow: Says if a permission request may pass (it gets the call, with all its fields).
    """

    def __init__(
        self,
        command: list[str],
        *,
        cwd: Path,
        env: dict[str, str],
        on_update: Callable[[dict[str, Any]], None],
        allow: Callable[[dict[str, Any]], bool],
    ) -> None:
        self._on_update, self._allow = on_update, allow
        self.refused = ""  # the last permission that was refused, in the agent's words
        self._messages: queue.Queue[dict[str, Any] | None] = queue.Queue()  # None: it ended
        self._beside: dict[int, queue.Queue[dict[str, Any] | None]] = {}  # `beside`, by request
        self._errors: deque[str] = deque(maxlen=20)
        self._write, self._ids = threading.Lock(), itertools.count(1)
        self._calls: dict[str, dict[str, Any]] = {}  # the tool calls so far, by toolCallId
        # Its own process group: an adapter starts the real CLI as a child, and both must end.
        self._process = subprocess.Popen(
            command,
            cwd=cwd,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            start_new_session=True,
        )
        for read in (self._read_out, self._read_err):
            threading.Thread(target=read, name="vinci-acp", daemon=True).start()

    def __enter__(self) -> AcpClient:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        """End the agent and every process it started. Safe to call twice."""
        if sys.platform == "win32":  # no process groups: taskkill ends the whole tree
            if self._process.poll() is None:
                tree = ["taskkill", "/T", "/F", "/PID", str(self._process.pid)]
                subprocess.run(tree, capture_output=True, check=False)
            with contextlib.suppress(subprocess.TimeoutExpired):
                self._process.wait(timeout=3)
            return
        for sig in (signal.SIGTERM, signal.SIGKILL):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(self._process.pid, sig)
            with contextlib.suppress(subprocess.TimeoutExpired):
                self._process.wait(timeout=3)

    def request(self, method: str, params: dict[str, Any], *, quiet: float) -> dict[str, Any]:
        """Send a request and handle what the agent sends until its answer comes.

        Args:
            method: The ACP method.
            params: Its parameters.
            quiet: Seconds without one line from the agent before the request fails.

        Raises:
            AcpError: The agent stopped, was silent for ``quiet`` seconds, or answered an error.
        """
        mine = next(self._ids)
        self._send({"id": mine, "method": method, "params": params})
        while True:
            message = self._next(self._messages, method, quiet)
            if "method" in message:
                self._incoming(message)
            elif message.get("id") == mine:
                return _result(message)

    def beside(self, method: str, params: dict[str, Any], *, seconds: float) -> dict[str, Any]:
        """Send a request while ``request`` still waits for its answer, and give the answer of this
        one. Safe from another thread than ``request``.

        Raises:
            AcpError: The agent stopped, did not answer in ``seconds``, or answered an error.
        """
        mine = next(self._ids)
        answer = self._beside[mine] = queue.Queue()
        try:
            self._send({"id": mine, "method": method, "params": params})
            return _result(self._next(answer, method, seconds))
        finally:
            self._beside.pop(mine, None)

    def _next(
        self, messages: queue.Queue[dict[str, Any] | None], method: str, seconds: float
    ) -> dict[str, Any]:
        """The next message of the agent, for a request that waits."""
        try:
            message = messages.get(timeout=seconds)
        except queue.Empty:
            raise AcpError(f"no answer to {method} in {seconds:.0f} s") from None
        if message is None:
            messages.put(None)  # a later request must see the end too
            raise AcpError(f"the agent stopped: {self._last_error() or 'it gave no reason'}")
        return message

    def listen(self, seconds: float, more: Callable[[], bool]) -> None:
        """Handle what the agent still sends after its answer.

        Args:
            seconds: The longest time to listen.
            more: Asked ten times a second: False ends it.
        """
        end = time.monotonic() + seconds
        while more() and time.monotonic() < end:
            try:
                message = self._messages.get(timeout=0.1)
            except queue.Empty:
                continue
            if message is None:
                self._messages.put(None)  # a later request must see the end too
                return
            if "method" in message:
                self._incoming(message)

    def notify(self, method: str, params: dict[str, Any]) -> None:
        """Send a notification (``session/cancel``). Safe from another thread than ``request``."""
        self._send({"method": method, "params": params})

    def _incoming(self, message: dict[str, Any]) -> None:
        """Handle a request or a notification of the agent."""
        method, params = message["method"], message.get("params")
        params = params if isinstance(params, dict) else {}
        if method == "session/update" and isinstance(params.get("update"), dict):
            update = params["update"]
            if update.get("sessionUpdate") in ("tool_call", "tool_call_update"):
                update = self._call(update)
            self._on_update(update)
        if "id" not in message:
            return
        if method != "session/request_permission":
            error = {"code": -32601, "message": f"{method}: this client does not offer it"}
            self._send({"id": message["id"], "error": error})
            return
        # Bug fixed (first occurrence, first real Codex turn, 2026-12-23): Codex sends only the ID
        # and the kind here, so its own show tools were refused. The call before it has the rest.
        call = params.get("toolCall")
        call = self._call(call if isinstance(call, dict) else {})
        yes = self._allow(call)
        self.refused = self.refused if yes else _title(call)
        options = [row for row in params.get("options") or [] if isinstance(row, dict)]
        kinds = ("allow_once",) if yes else ("reject_once", "reject_always")
        pick = next((row for kind in kinds for row in options if row.get("kind") == kind), None)
        log.info("acp: permission %s for %s", "given" if yes and pick else "refused", _title(call))
        outcome = (
            {"outcome": "selected", "optionId": pick.get("optionId")}
            if pick
            else {"outcome": "cancelled"}
        )
        self._send({"id": message["id"], "result": {"outcome": outcome}})

    def _call(self, row: dict[str, Any]) -> dict[str, Any]:
        """A tool call with the fields of its earlier messages: a later one has only changes."""
        key = str(row.get("toolCallId") or "")
        call = self._calls.get(key, {}) | {k: v for k, v in row.items() if v is not None}
        self._calls[key] = call
        return call

    def _send(self, message: dict[str, Any]) -> None:
        stdin = self._process.stdin
        assert stdin is not None
        with self._write:
            try:
                stdin.write(json.dumps({"jsonrpc": "2.0"} | message) + "\n")
                stdin.flush()
            except (OSError, ValueError) as exc:  # the process ended, or close() ran
                raise AcpError(f"the agent stopped: {self._last_error() or exc}") from exc

    def _read_out(self) -> None:
        assert self._process.stdout is not None
        with contextlib.suppress(ValueError):  # closed under the reader
            for line in self._process.stdout:
                message = _message(line)
                key = None if "method" in message else message.get("id")
                waits = self._beside.get(key) if isinstance(key, int) else None
                (waits or self._messages).put(message)
        for waits in (self._messages, *self._beside.values()):
            waits.put(None)

    def _read_err(self) -> None:
        assert self._process.stderr is not None
        with contextlib.suppress(ValueError):
            for line in self._process.stderr:
                if line.strip():
                    self._errors.append(line.strip())

    def _last_error(self) -> str:
        return self._errors[-1][:300] if self._errors else ""


def _message(line: str) -> dict[str, Any]:
    """The JSON-RPC message of a line, or an empty one when the line is something else."""
    try:
        message = json.loads(line) if len(line) < MAX_LINE else None
    except ValueError:
        message = None
    if isinstance(message, dict):
        return message
    log.debug("acp: skipped a line that is not a message (%d characters)", len(line))
    return {}


def _result(message: dict[str, Any]) -> dict[str, Any]:
    """The result in the answer to a request.

    Raises:
        AcpError: The answer is an error.
    """
    if (error := message.get("error")) is not None:
        raise AcpError(_words(error))
    result = message.get("result")
    return result if isinstance(result, dict) else {}


def _words(error: Any) -> str:
    """An ACP error for a person: its message, and the detail when there is one."""
    if not isinstance(error, dict):
        return str(error)[:300]
    data = error.get("data")
    detail = data.get("details") or data.get("message") if isinstance(data, dict) else data
    text = str(error.get("message") or "error")
    if error.get("code") == AUTH_REQUIRED and "uthentication required" in text:
        return "it is not signed in. Sign in to it on your computer, then try again"
    return (f"{text}: {detail}" if detail and str(detail) != text else text)[:300]


def _title(call: dict[str, Any]) -> str:
    return str(call.get("name") or call.get("title") or call.get("toolCallId") or "a tool")[:80]

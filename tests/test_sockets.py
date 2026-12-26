"""The engine's own socket (``vinci_daemon.sockets``)."""

from __future__ import annotations

import errno
import itertools
import os
import socket
import sys
import threading
import urllib.request
from collections.abc import Iterator
from typing import Any

import pytest
import uvicorn
from vinci_daemon.sockets import PatientSocket

BODY = os.urandom(3_000_000)


async def _file(scope: Any, receive: Any, send: Any) -> None:
    await send(
        {
            "type": "http.response.start",
            "status": 200,
            "headers": [(b"content-length", b"%d" % len(BODY))],
        }
    )
    for at in range(0, len(BODY), 65536):
        await send(
            {
                "type": "http.response.body",
                "body": BODY[at : at + 65536],
                "more_body": at + 65536 < len(BODY),
            }
        )


@pytest.fixture
def url() -> Iterator[str]:
    sock = PatientSocket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen()  # a request before the server runs waits; it is not refused
    server = uvicorn.Server(uvicorn.Config(_file, lifespan="off", log_level="warning"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{sock.getsockname()[1]}/"
    server.should_exit = True
    thread.join(10)


@pytest.mark.skipif(
    sys.platform == "win32", reason="asyncio on Windows sends without these two methods"
)
def test_a_system_with_no_network_memory_does_not_cut_an_answer(
    url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """COREPRODUC-980: a busy macOS refuses a send now and then. The file must come whole."""
    refused = []
    for name in ("send", "sendmsg"):
        turns, real = itertools.count(1), getattr(socket.socket, name)

        def sent(
            self: socket.socket, *args: Any, name: str = name, turns: Any = turns, real: Any = real
        ) -> int:
            if next(turns) % 3 == 0:
                refused.append(name)
                raise OSError(errno.ENOBUFS, "No buffer space available")
            return int(real(self, *args))

        monkeypatch.setattr(socket.socket, name, sent)
    for _ in range(5):
        with urllib.request.urlopen(url, timeout=10) as answer:
            assert answer.read() == BODY
    # asyncio sends a list of pieces with sendmsg since Python 3.12.
    assert set(refused) == ({"send", "sendmsg"} if sys.version_info >= (3, 12) else {"send"})

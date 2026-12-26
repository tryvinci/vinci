"""The socket that the engine listens on: a send waits while the system has no network memory."""

from __future__ import annotations

import errno
import socket
from collections.abc import Callable
from typing import Any


class PatientSocket(socket.socket):
    """A listening socket whose connections do not break on ENOBUFS.

    Bug fixed (COREPRODUC-980): a busy macOS can refuse a send for a moment with ENOBUFS. asyncio
    takes each error but "not now" as the end of the connection and closes it with no log line, so
    a picture stopped in the middle and stayed black. Here ENOBUFS is "not now", as in Node: asyncio
    waits and sends the rest.
    """

    def accept(self) -> tuple[socket.socket, Any]:
        conn, address = super().accept()
        return PatientSocket(conn.family, conn.type, conn.proto, conn.detach()), address

    def send(self, *args: Any) -> int:
        return _not_now(super().send, *args)

    def sendmsg(self, *args: Any) -> int:
        return _not_now(super().sendmsg, *args)


def _not_now(send: Callable[..., int], *args: Any) -> int:
    try:
        return send(*args)
    except OSError as exc:
        if exc.errno == errno.ENOBUFS:
            raise BlockingIOError(exc.errno, exc.strerror) from exc
        raise

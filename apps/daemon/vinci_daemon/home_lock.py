"""Exclusive daemon lock per VINCI_HOME (local SQLite/CAS safety)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

_LOCK_FD: int | None = None

if sys.platform == "win32":
    import msvcrt

    def _lock(fd: int) -> None:
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)

    def _unlock(fd: int) -> None:
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
else:
    import fcntl

    def _lock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def _unlock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_UN)


def acquire_home_daemon_lock(home: Path) -> None:
    global _LOCK_FD
    if os.environ.get("VINCI_SKIP_HOME_LOCK", "") == "1":
        return
    home.mkdir(parents=True, exist_ok=True)
    lock_path = home / ".daemon.lock"
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        _lock(fd)
    except (BlockingIOError, PermissionError):  # Windows: PermissionError
        os.close(fd)
        raise SystemExit(
            f"another Vinci daemon already uses {home}: "
            "close it, or run `vinci stop`, then start again"
        ) from None
    _LOCK_FD = fd


def release_home_daemon_lock() -> None:
    global _LOCK_FD
    if _LOCK_FD is None:
        return
    try:
        _unlock(_LOCK_FD)
    finally:
        os.close(_LOCK_FD)
        _LOCK_FD = None

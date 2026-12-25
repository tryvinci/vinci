"""Desktop launcher hooks: parent watch, certificates on Windows and stdout readiness marker."""

from __future__ import annotations

import os
import sys
import threading
import time

import certifi


def configure_desktop(launch_nonce: str, parent_pid: int) -> None:
    os.environ["VINCI_DESKTOP"] = "1"
    if launch_nonce:
        os.environ["VINCI_LAUNCH_NONCE"] = launch_nonce
    if parent_pid > 0:
        start_parent_watch(parent_pid)
    if sys.platform == "win32":
        trust_certifi()


def trust_certifi() -> None:
    """Trust the authorities of ``certifi`` too, in this process only.

    On Windows, Python sees only the authorities that the store has already. A new computer has few,
    and Windows adds the others only for its own programs: GitHub and the providers can be missing.
    """
    if "SSL_CERT_FILE" not in os.environ:
        # Not os.environ: the person's agents get a copy of that, and keep their own certificates.
        os.putenv("SSL_CERT_FILE", certifi.where())
        # Else OpenSSL loses letters of this path: a user name in Hindi on an English Windows.
        os.putenv("OPENSSL_WIN32_UTF8", "1")


def start_parent_watch(parent_pid: int) -> None:
    def _watch() -> None:
        while True:
            if os.getppid() != parent_pid:
                os._exit(0)
            try:
                os.kill(parent_pid, 0)
            except OSError:
                os._exit(0)
            time.sleep(0.5)

    threading.Thread(target=_watch, name="vinci-parent-watch", daemon=True).start()


def emit_ready(port: int, launch_nonce: str) -> None:
    nonce = launch_nonce or os.environ.get("VINCI_LAUNCH_NONCE", "")
    print(f"READY {port} {nonce}", flush=True)

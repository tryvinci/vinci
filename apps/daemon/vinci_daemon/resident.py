"""Resident (warm) daemon helpers: build fingerprint, idle exit, launchd agent, probe.

A resident daemon stays up between Studio launches, so a warm start is one loopback
``/healthz`` call (~1 ms) and not a cold Python boot. Clients compare the daemon's
``fingerprint`` with their own to restart a daemon left over from an older build
(COREPRODUC-843). Wired into ``vinci_daemon.app`` (``/healthz`` fingerprint/busy,
idle-exit middleware), ``apps/cli``, and ``VinciStudio.swift`` (``VINCI_RESIDENT_DAEMON=1``).
"""

from __future__ import annotations

import hashlib
import importlib.metadata
import importlib.util
import json
import logging
import os
import plistlib
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

log = logging.getLogger("vinci.resident")

DEFAULT_LABEL = "com.tryvinci.vinci-daemon"
# Launcher-supplied build id (the Mac app sets it); wins over the computed fingerprint.
FINGERPRINT_ENV = "VINCI_DAEMON_FINGERPRINT"
# Idle seconds before a resident daemon exits; 0 or unset keeps it up.
IDLE_EXIT_ENV = "VINCI_IDLE_EXIT_SECONDS"
_FINGERPRINT_PACKAGES = ("vinci_daemon", "vinci_runtime")


def daemon_fingerprint() -> str:
    """Return a short build fingerprint for the installed daemon code.

    Uses ``VINCI_DAEMON_FINGERPRINT`` when the launcher sets it. Else hashes the
    ``vinci-daemon`` version and the name, size and mtime of every ``.py`` file in
    the daemon and runtime packages (stat only, no reads: about 1 ms). An upgrade
    changes the files, so a daemon that computed its value at boot shows as stale.

    Returns:
        A 16-character hex string, stable while the installed files do not change.
    """
    override = os.environ.get(FINGERPRINT_ENV, "").strip()
    if override:
        return override
    try:
        version = importlib.metadata.version("vinci-daemon")
    except importlib.metadata.PackageNotFoundError:
        version = "0+source"
    digest = hashlib.sha256(version.encode())
    for package in _FINGERPRINT_PACKAGES:
        spec = importlib.util.find_spec(package)  # finds the dir without importing it
        for root in (spec.submodule_search_locations or []) if spec else []:
            for path in sorted(Path(root).glob("*.py")):
                st = path.stat()
                digest.update(f"{package}/{path.name}:{st.st_size}:{st.st_mtime_ns}\n".encode())
    return digest.hexdigest()[:16]


def idle_seconds_from_env(default: float = 0.0) -> float:
    """Read ``VINCI_IDLE_EXIT_SECONDS``; a bad or negative value gives ``default``."""
    raw = os.environ.get(IDLE_EXIT_ENV, "").strip()
    try:
        value = float(raw) if raw else default
    except ValueError:
        log.warning("resident: ignoring bad %s=%r", IDLE_EXIT_ENV, raw)
        return default
    return value if value >= 0 else default


class IdleExitController:
    """Call ``on_idle`` once no request came for ``idle_seconds`` and no job runs.

    ``touch()`` is called on each HTTP request. While ``is_busy()`` is true the idle
    clock restarts, so a paid job is never cut off and the countdown begins when it ends.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._last = clock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.fired = False

    def touch(self) -> None:
        """Record activity now (thread safe)."""
        with self._lock:
            self._last = self._clock()

    def idle_for(self) -> float:
        """Return seconds since the last ``touch()``."""
        with self._lock:
            return self._clock() - self._last

    def should_exit(self, idle_seconds: float, is_busy: Callable[[], bool]) -> bool:
        """Return True when idle long enough and not busy; a busy check resets the clock.

        Args:
            idle_seconds: Idle limit in seconds; 0 or less never exits.
            is_busy: True while any job or run is in flight. An error counts as busy.
        """
        if idle_seconds <= 0:
            return False
        try:
            busy = bool(is_busy())
        except Exception:
            log.exception("resident: is_busy check failed; staying up")
            busy = True
        if busy:
            self.touch()
            return False
        return self.idle_for() >= idle_seconds

    def start(
        self,
        idle_seconds: float,
        on_idle: Callable[[], None],
        is_busy: Callable[[], bool] = lambda: False,
        poll_seconds: float | None = None,
    ) -> None:
        """Start the daemon watch thread (no-op when ``idle_seconds`` <= 0 or already started).

        Args:
            idle_seconds: Idle limit in seconds.
            on_idle: Clean shutdown hook, called at most once from the watch thread.
            is_busy: True while a job or run is in flight.
            poll_seconds: Check interval; defaults to min(5 s, idle_seconds / 4).
        """
        if idle_seconds <= 0 or self._thread is not None:
            return
        poll = poll_seconds if poll_seconds is not None else min(5.0, idle_seconds / 4)
        log.info("resident: idle exit after %.0fs without requests or jobs", idle_seconds)

        def _watch() -> None:
            while not self._stop.wait(poll):
                if self.should_exit(idle_seconds, is_busy):
                    log.info("resident: idle for %.0fs and no jobs; shutting down", self.idle_for())
                    self.fired = True
                    on_idle()
                    return

        self._thread = threading.Thread(target=_watch, name="vinci-idle-exit", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stop the watch thread without calling ``on_idle``."""
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
            self._thread = None


def render_launchd_plist(
    python_exe: str,
    port: int,
    home_dir: str | Path,
    log_dir: str | Path,
    label: str = DEFAULT_LABEL,
    extra_args: Sequence[str] = (),
) -> str:
    """Render a macOS LaunchAgent plist that starts the daemon on demand.

    The agent does not start at login or restart itself (``RunAtLoad`` and ``KeepAlive``
    are false): a client starts it with ``launchctl kickstart``, and it exits when idle.
    No bridge token goes in the plist (LaunchAgents files are world readable).

    Args:
        python_exe: Absolute path of the Python that has ``vinci_daemon`` installed.
        port: Loopback TCP port for the daemon.
        home_dir: ``VINCI_HOME`` for the daemon; also its working directory.
        log_dir: Directory for ``daemon.out.log`` and ``daemon.err.log``.
        label: launchd label.
        extra_args: More daemon CLI args (for example an idle-exit flag).

    Returns:
        The plist as XML text.
    """
    home, logs = str(Path(home_dir).expanduser()), str(Path(log_dir).expanduser())
    spec: dict[str, Any] = {
        "Label": label,
        "ProgramArguments": [
            python_exe, "-m", "vinci_daemon.app", "--host", "127.0.0.1", "--port", str(port),
            *extra_args,
        ],
        "EnvironmentVariables": {
            "VINCI_HOME": home,
            "VINCI_DAEMON_PORT": str(port),
            "PYTHONDONTWRITEBYTECODE": "1",
        },
        "WorkingDirectory": home,
        "RunAtLoad": False,
        "KeepAlive": False,
        "ProcessType": "Interactive",  # no background throttling: a warm start must stay fast
        "StandardOutPath": str(Path(logs) / "daemon.out.log"),
        "StandardErrorPath": str(Path(logs) / "daemon.err.log"),
    }
    return plistlib.dumps(spec, fmt=plistlib.FMT_XML).decode()


def _launch_agents_dir(launch_agents_dir: str | Path | None) -> Path:
    return Path(launch_agents_dir or Path.home() / "Library" / "LaunchAgents").expanduser()


def _launchctl(*args: str) -> None:
    """Run launchctl and log the result; failures are logged, not raised."""
    cmd = ["launchctl", *args]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    log.info("resident: %s -> rc=%s %s", " ".join(cmd), proc.returncode, proc.stderr.strip())


def install_launchd_agent(
    python_exe: str,
    port: int,
    home_dir: str | Path,
    log_dir: str | Path,
    label: str = DEFAULT_LABEL,
    launch_agents_dir: str | Path | None = None,
    extra_args: Sequence[str] = (),
    dry_run: bool = False,
    use_launchctl: bool = False,
) -> Path:
    """Write the LaunchAgent plist and optionally (re)load it into the GUI domain.

    Args:
        python_exe: See ``render_launchd_plist``.
        port: See ``render_launchd_plist``.
        home_dir: See ``render_launchd_plist``.
        log_dir: See ``render_launchd_plist``; created when missing.
        label: launchd label; the file is ``<label>.plist``.
        launch_agents_dir: Target directory; defaults to ``~/Library/LaunchAgents``.
        extra_args: See ``render_launchd_plist``.
        dry_run: Log what would happen and write nothing.
        use_launchctl: Also ``bootout`` + ``bootstrap`` the agent in ``gui/<uid>``.

    Returns:
        The plist path (written unless ``dry_run``).
    """
    path = _launch_agents_dir(launch_agents_dir) / f"{label}.plist"
    xml = render_launchd_plist(python_exe, port, home_dir, log_dir, label, extra_args)
    if dry_run:
        log.info("resident: dry run, would write %s (%d bytes)", path, len(xml))
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    Path(log_dir).expanduser().mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".plist.tmp")
    tmp.write_text(xml, encoding="utf-8")
    tmp.chmod(0o644)
    tmp.replace(path)
    log.info("resident: wrote LaunchAgent %s (port %d)", path, port)
    if use_launchctl:
        domain = f"gui/{os.getuid()}"
        _launchctl("bootout", f"{domain}/{label}")  # drop an older copy; fails when absent
        _launchctl("bootstrap", domain, str(path))
    return path


def uninstall_launchd_agent(
    label: str = DEFAULT_LABEL,
    launch_agents_dir: str | Path | None = None,
    dry_run: bool = False,
    use_launchctl: bool = False,
) -> bool:
    """Unload (optional) and delete the LaunchAgent plist.

    Returns:
        True when a plist was there (and was removed unless ``dry_run``).
    """
    path = _launch_agents_dir(launch_agents_dir) / f"{label}.plist"
    existed = path.exists()
    if dry_run:
        log.info("resident: dry run, would remove %s (exists=%s)", path, existed)
        return existed
    if use_launchctl:
        _launchctl("bootout", f"gui/{os.getuid()}/{label}")
    path.unlink(missing_ok=True)
    log.info("resident: removed LaunchAgent %s (existed=%s)", path, existed)
    return existed


def probe_resident(
    url: str, expected_fingerprint: str, timeout: float = 0.2
) -> tuple[str, dict[str, Any]]:
    """Check a resident daemon by its ``/healthz``.

    Args:
        url: Daemon base URL, for example ``http://127.0.0.1:4311``.
        expected_fingerprint: The caller's ``daemon_fingerprint()``.
        timeout: Socket timeout in seconds.

    Returns:
        ``("ready", payload)`` on 200 with a matching ``fingerprint``;
        ``("stale", payload)`` on 200 with another or no fingerprint;
        ``("down", {})`` when it does not answer 200 with a JSON object.
    """
    health = url.rstrip("/") + "/healthz"
    try:
        with urllib.request.urlopen(health, timeout=timeout) as resp:  # noqa: S310 (loopback)
            payload = json.loads(resp.read().decode() or "{}")
            status = resp.status
    except (urllib.error.URLError, OSError, ValueError) as exc:
        log.debug("resident: probe %s down: %s", health, exc)
        return "down", {}
    if status != 200 or not isinstance(payload, dict):
        log.info("resident: probe %s down: status=%s", health, status)
        return "down", {}
    state = "ready" if payload.get("fingerprint") == expected_fingerprint else "stale"
    if state == "stale":
        log.info(
            "resident: probe %s stale: running=%s expected=%s",
            health, payload.get("fingerprint"), expected_fingerprint,
        )
    return state, payload

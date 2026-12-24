#!/usr/bin/env python3
"""Fail if Mach-O binaries link outside Apple system libs or @rpath/@loader_path."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ALLOWED_PREFIXES = (
    "/usr/lib/",
    "/System/Library/",
    "/Library/Apple/",
    "@rpath/",
    "@loader_path/",
    "@executable_path/",
)


def is_macho(path: Path) -> bool:
    """True for a 64-bit or universal Mach-O file (its first 4 bytes; ``file`` took 40 s here)."""
    with path.open("rb") as source:
        return source.read(4) in (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf")


def otool_deps(path: Path) -> list[str]:
    """Return what the arm64 part of a Mach-O file loads, without the file's own install name.

    A wheel's library keeps the install name of its build machine (``/DLC/PIL/...``). That is a
    label, not a link: the files that load it use ``@loader_path``.
    """

    def lines(flag: str) -> list[str]:
        cmd = ["otool", "-arch", "arm64", flag, str(path)]
        return subprocess.check_output(cmd, text=True, errors="replace").splitlines()[1:]

    own = {line.strip() for line in lines("-D")}
    deps = [line.split(" (compat")[0].strip() for line in lines("-L") if line.strip()]
    return [dep for dep in deps if dep not in own]


def forbidden_dep(dep: str) -> bool:
    if dep.startswith("/opt/homebrew") or dep.startswith("/usr/local/"):
        return True
    if dep.startswith("/"):
        absolute = (prefix for prefix in ALLOWED_PREFIXES if prefix.startswith("/"))
        return not any(dep.startswith(prefix) for prefix in absolute)
    return not dep.startswith("@")


def audit_tree(root: Path) -> int:
    bad = 0
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        if path.suffix in {".png", ".jpg", ".json", ".js", ".mjs", ".cjs", ".txt", ".md", ".html"}:
            continue
        if not is_macho(path):
            continue
        for dep in otool_deps(path):
            if forbidden_dep(dep):
                rel = path.relative_to(root)
                print(f"forbidden link {rel}: {dep}", file=sys.stderr)
                bad += 1
    if bad:
        return 1
    print(f"macho audit ok: {root}")
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: verify-macho.py <path>", file=sys.stderr)
        return 2
    root = Path(sys.argv[1])
    if not root.exists():
        print(f"missing: {root}", file=sys.stderr)
        return 2
    if sys.platform != "darwin":
        print("verify-macho.py: skipped (not macOS)")
        return 0
    return audit_tree(root)


if __name__ == "__main__":
    raise SystemExit(main())

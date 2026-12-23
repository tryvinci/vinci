#!/usr/bin/env python3
"""Check or set the one release version that all Vinci OSS packages share.

Usage:
    python3 scripts/release_version.py 0.2.0          # exit 1 and list the files that differ
    python3 scripts/release_version.py 0.2.0 --write  # version bump: write it to those files

Skill versions and ``PROTOCOL_VERSION`` have their own semver, so this script does not touch them.
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# X.Y.Z only: Python and npm spell a pre-release in different ways.
VERSION = re.compile(r"\d+\.\d+\.\d+")

# glob -> pattern of the text before the version. Each file must match at least once.
PLACES = {
    "pyproject.toml": r'^version = "',
    "packages/*/pyproject.toml": r'^version = "|"vinci-[a-z-]+==',
    "apps/daemon/pyproject.toml": r'^version = "|"vinci-[a-z-]+==',
    "packages/protocol/package.json": r'"version": "',
    "apps/*/package.json": r'"version": "',
    "package-lock.json": r'"name": "@tryvinci/[a-z]+",\s+"version": "',
    "packages/harness/vinci_harness/__init__.py": r'__version__ = "',
    "packages/runtime/vinci_runtime/engine.py": r'"daemon_version": "',
    "packages/mcp/vinci_mcp/server.py": r'"serverInfo": \{"name": "vinci", "version": "',
    "apps/mac/Info.plist": r"<key>CFBundle(?:ShortVersionString|Version)</key>\s+<string>",
    "apps/daemon/vinci_daemon/app.py": r'title="vinci-daemon", version="',
}


def stale_files(version: str, root: Path = ROOT, write: bool = False) -> list[str]:
    """Return the files whose release version is not ``version``.

    Args:
        version: The release version, without the ``v`` of the tag.
        root: The OSS tree.
        write: Also write ``version`` to these files.

    Returns:
        Paths relative to ``root``. A place that no longer holds a version is in the list too.
    """
    stale = []
    for glob, before in PLACES.items():
        for path in sorted(root.glob(glob)) or [root / glob]:
            text = path.read_text(encoding="utf-8") if path.is_file() else ""
            new, count = re.subn(rf'({before})[^"<]+', rf"\g<1>{version}", text, flags=re.M)
            if count and new == text:
                continue
            stale.append(str(path.relative_to(root)))
            if write and count:
                path.write_text(new, encoding="utf-8")
    return stale


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    if not VERSION.fullmatch(args.version):
        parser.error("the version must look like 0.2.0")
    stale = stale_files(args.version, write=args.write)
    if args.write:
        print("\n".join(f"wrote {args.version}: {path}" for path in stale))
        stale = stale_files(args.version)
    if stale:
        print(f"release version is not {args.version} in:", *stale, sep="\n  ")
        return 1
    print(f"release version ok: {args.version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

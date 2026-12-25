#!/usr/bin/env python3
"""Fail if a desktop app (Mac or Windows) contains banned paths or license markers."""

from __future__ import annotations

import re
import sys
from pathlib import Path

# __editable__: an editable install points at the build checkout (COREPRODUC-520).
BANNED_NAME = re.compile(r"vinci[-_]?clips|\.env$|id_rsa|__editable__", re.I)
# Each pattern has a lower-case word that is part of every match. The scan decodes only a file with
# such a word: to decode every file took 14 s of the release (COREPRODUC-956).
BANNED_CONTENT = {
    b"agpl-": re.compile(r"AGPL-3\.0"),
    # Only URLs that carry credentials (user:pass@); pydantic documents bare Mongo host URLs.
    b"mongodb": re.compile(r"mongodb(\+srv)?:\/\/[^\s/@:]+:[^\s/@]+@", re.I),
    b"clerk": re.compile(r"\bClerk\b"),
}
# SPDX license-ID tables list every license name (AGPL included); they are data, not AGPL code.
LICENSE_ID_TABLES = ("packaging/licenses/_spdx.py",)


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: scan_bundle.py <Vinci Studio.app>", file=sys.stderr)
        return 2
    root = Path(sys.argv[1])
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2
    bad = 0
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        if BANNED_NAME.search(path.name):
            print(f"banned name: {rel}")
            bad += 1
            continue
        if path.suffix in {
            *(".png", ".jpg", ".mp4", ".zip", ".gz"),
            *(".so", ".dylib", ".dll", ".pyd"),
        }:
            continue
        try:
            data = path.read_bytes()
        except OSError:
            continue
        # Without the non-ASCII bytes, because the decoding below also drops broken ones.
        lower = data.translate(None, bytes(range(128, 256))).lower()
        patterns = [pat for word, pat in BANNED_CONTENT.items() if word in lower]
        if not patterns:
            continue
        text = data.decode("utf-8", errors="ignore")
        # A precompiled .pyc holds its .py's strings: check it under its source name.
        src = re.sub(r"__pycache__/(\w+)\.[\w-]+\.pyc$", r"\1.py", rel.as_posix())
        for pat in patterns:
            if pat.pattern == r"AGPL-3\.0" and src.endswith(LICENSE_ID_TABLES):
                continue
            if pat.search(text):
                print(f"banned content in {rel}: {pat.pattern}")
                bad += 1
                break
    if bad:
        return 1
    print(f"scan ok: {root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

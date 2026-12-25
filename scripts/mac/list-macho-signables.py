#!/usr/bin/env python3
"""Print each Mach-O file of a Mac app, for codesign."""

from __future__ import annotations

import sys
from importlib import import_module
from pathlib import Path

is_macho = import_module("verify-macho").is_macho


def main() -> int:
    root = Path(sys.argv[1])
    for path in sorted(root.rglob("*")):
        if path.is_file() and is_macho(path):
            print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

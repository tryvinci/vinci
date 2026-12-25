#!/usr/bin/env bash
# Build the wheels of our Python packages, 4 at a time. pip builds them one after the other and gets
# a setuptools for each one, which takes 10 times as long (COREPRODUC-961).
# Usage: scripts/build-wheels.sh <python that has setuptools> <output folder> <package folder>...
set -euo pipefail
PY="${1:?python}"
OUT="${2:?output folder}"
shift 2
# setuptools builds in place: an old build/ would put deleted modules in the wheel.
clean() { for tree in "$@"; do rm -rf "${tree:?}/build"; done; }
trap 'clean "$@"' EXIT
clean "$@"
rm -rf "$OUT"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
printf '%s\0' "$@" | WHEELS="$OUT" xargs -0 -n 1 -P 4 "$PY" -c '
import os, sys
from setuptools.build_meta import build_wheel
os.chdir(sys.argv.pop())
build_wheel(os.environ["WHEELS"])' > /dev/null

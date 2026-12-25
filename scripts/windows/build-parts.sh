#!/usr/bin/env bash
# Build the parts of the Windows app that need no release file (Git Bash on Windows x64): Python with
# its locked packages, node.exe and the shell. build-app.sh adds the rest.
# It is a script of its own, so that release.yml runs it while another job makes the release files.
# Usage: scripts/windows/build-parts.sh
# Output: dist/windows/app/runtime, dist/windows/work/node and dist/windows/work/shell
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' pyproject.toml | tr -d '\r')"
OUT="$PWD/dist/windows"; APP="$OUT/app"; WORK="$OUT/work"
rm -rf "$OUT"; mkdir -p "$APP/runtime" "$WORK/node"

fetch() { # <name in deps.lock.json> <file>
  local url sha
  read -r url sha < <(python -c 'import json,sys
f = json.load(open("scripts/windows/deps.lock.json"))[sys.argv[1]]; print(f["url"], f["sha256"])' "$1" | tr -d '\r')
  curl -fsSL --retry 3 "$url" -o "$2"
  echo "$sha *$2" | sha256sum --check -
}

# .NET needs nothing of the other parts, so the shell builds next to them.
dotnet publish apps/windows/VinciStudio.csproj -c Release -o "$WORK/shell" -p:Version="$VERSION" --nologo -v quiet \
  > "$WORK/shell.log" 2>&1 & shell=$!

echo "build-parts: Python and Node"
fetch python_build_standalone "$WORK/python.tar.gz"
fetch node "$WORK/node.zip"
tar -xzf "$WORK/python.tar.gz" -C "$APP/runtime" --strip-components=1
# Git Bash has no unzip. The tar of Windows reads zip files.
/c/Windows/System32/tar.exe -xf "$(cygpath -w "$WORK/node.zip")" -C "$(cygpath -w "$WORK/node")" --strip-components=1 \
  '*/node.exe' 'node-*/LICENSE'

echo "build-parts: Python packages (hashed lock)"
PY="$APP/runtime/python.exe"
export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1 PYTHONUTF8=1 PIP_DISABLE_PIP_VERSION_CHECK=1
"$PY" -m pip install --quiet --no-warn-script-location --no-compile --only-binary :all: --require-hashes -r scripts/mac/python-bundle-runtime.lock.txt
rm -rf "$APP/runtime/tcl" "$APP/runtime/Lib/"{tkinter,idlelib,turtledemo} "$APP/runtime/DLLs/"{_tkinter,tcl,tk}* # no window toolkit
"$PY" -m compileall -q -j 0 -x '[/\\]tests?[/\\]' -s "$(cygpath -w "$APP/runtime")" --invalidation-mode unchecked-hash "$APP/runtime/Lib"

wait "$shell" || { cat "$WORK/shell.log"; echo "build-parts: the shell build failed" >&2; exit 1; }
echo "build-parts: ready"

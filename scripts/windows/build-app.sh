#!/usr/bin/env bash
# Build the Windows app and its setup file (Git Bash on Windows x64).
# The release tarball gives the Vinci wheels, the built Studio and the skills, so this needs no npm.
# Usage: scripts/windows/build-app.sh <vinci-X.Y.Z.tar.gz> <folder with ffmpeg.exe and ffprobe.exe>
# Output: dist/windows/app and dist/windows/Vinci-Studio-X.Y.Z-x64-unsigned-setup.exe
set -euo pipefail
TARBALL="$(realpath "${1:?release tarball}")"
FFMPEG="$(realpath "${2:?ffmpeg folder}")"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
VERSION="$(basename "$TARBALL" .tar.gz)"; VERSION="${VERSION#vinci-}"
OUT="$ROOT/dist/windows"; APP="$OUT/app"; WORK="$OUT/work"
rm -rf "$OUT"; mkdir -p "$APP/bin" "$APP/legal" "$WORK/release" "$WORK/node" "$APP/runtime"

fetch() { # <name in deps.lock.json> <file>
  local url sha
  read -r url sha < <(python -c 'import json,sys
f = json.load(open("scripts/windows/deps.lock.json"))[sys.argv[1]]; print(f["url"], f["sha256"])' "$1" | tr -d '\r')
  curl -fsSL --retry 3 "$url" -o "$2"
  echo "$sha *$2" | sha256sum --check -
}

echo "build-app: inputs"
fetch python_build_standalone "$WORK/python.tar.gz"
fetch node "$WORK/node.zip"
tar -xzf "$TARBALL" -C "$WORK/release" --strip-components=1
tar -xzf "$WORK/python.tar.gz" -C "$APP/runtime" --strip-components=1
# Git Bash has no unzip. The tar of Windows reads zip files.
/c/Windows/System32/tar.exe -xf "$(cygpath -w "$WORK/node.zip")" -C "$(cygpath -w "$WORK/node")" --strip-components=1

echo "build-app: Python packages (hashed lock, then the wheels of this release)"
PY="$APP/runtime/python.exe"
export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1 PYTHONUTF8=1 PIP_DISABLE_PIP_VERSION_CHECK=1
"$PY" -m pip install --quiet --no-warn-script-location --no-compile --only-binary :all: --require-hashes -r scripts/mac/python-bundle-runtime.lock.txt
"$PY" -m pip install --quiet --no-warn-script-location --no-compile --no-deps "$WORK"/release/wheels/*.whl
"$PY" -m pip check
"$PY" -c "import vinci_daemon.app, vinci_media.ops, vinci_daemon.olf_routes, mcp.client.streamable_http, PIL.Image, c2pa"
rm -rf "$APP/runtime/Scripts" # launchers with the path of this build
rm -rf "$APP/runtime/tcl" "$APP/runtime/Lib/"{tkinter,idlelib,turtledemo} "$APP/runtime/DLLs/"{_tkinter,tcl,tk}* # no window toolkit
"$PY" -m compileall -q -j 0 -x '[/\\]tests?[/\\]' -s "$(cygpath -w "$APP/runtime")" --invalidation-mode unchecked-hash "$APP/runtime/Lib"

echo "build-app: Studio, FFmpeg, skills, licenses"
cp -R "$WORK/release/dist/studio-bundle" "$APP/studio"
cp "$WORK/node/node.exe" "$APP/studio/"
cp "$FFMPEG"/{ffmpeg,ffprobe}.exe "$APP/bin/"
cp -R "$WORK/release/skills" "$APP/skills"
cp -R "$WORK/release/legal/." "$WORK/release/LICENSE" "$APP/legal/"
cp "$WORK/node/LICENSE" "$APP/legal/node-LICENSE.txt"
cp "$FFMPEG"/ffmpeg-*.txt scripts/mac/python-bundle-notices.json "$APP/legal/"

echo "build-app: shell and setup"
dotnet publish apps/windows/VinciStudio.csproj -c Release -o "$WORK/shell" -p:Version="$VERSION" --nologo -v quiet
cp "$WORK/shell/"*.exe "$WORK/shell/"*.dll "$APP/"
[[ -f "$APP/WebView2Loader.dll" ]] || cp "$(find "$WORK/shell" -path '*win-x64*' -name WebView2Loader.dll | head -1)" "$APP/"
python scripts/mac/scan_bundle.py "$APP"
ISCC="${ISCC:-/c/Program Files (x86)/Inno Setup 6/ISCC.exe}"
MSYS2_ARG_CONV_EXCL='*' "$ISCC" /Qp "/DVersion=$VERSION" "$(cygpath -w scripts/windows/setup.iss)"
ls -l "$OUT"/*.exe

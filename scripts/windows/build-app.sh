#!/usr/bin/env bash
# Build the Windows app and its setup file (Git Bash on Windows x64), after build-parts.sh.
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
if [[ ! -d "$WORK/shell" || -e "$WORK/release" ]]; then
  echo "build-app: run scripts/windows/build-parts.sh first (each time)" >&2
  exit 1
fi
mkdir -p "$APP/bin" "$APP/legal" "$WORK/release"
tar -xzf "$TARBALL" -C "$WORK/release" --strip-components=1

echo "build-app: the wheels of this release"
PY="$APP/runtime/python.exe"
export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1 PYTHONUTF8=1 PIP_DISABLE_PIP_VERSION_CHECK=1
"$PY" -m pip install --quiet --no-warn-script-location --no-compile --no-deps "$WORK"/release/wheels/*.whl
"$PY" -m pip check
rm -rf "$APP/runtime/Scripts" # launchers with the path of this build
# build-parts.sh compiled the other packages.
"$PY" -m compileall -q -j 0 -x '[/\\]tests?[/\\]' -s "$(cygpath -w "$APP/runtime")" --invalidation-mode unchecked-hash "$APP/runtime/Lib/site-packages/"vinci_*

echo "build-app: Studio, FFmpeg, skills, licenses, shell"
cp -R "$WORK/release/dist/studio-bundle" "$APP/studio"
cp "$WORK/node/node.exe" "$APP/studio/"
cp "$FFMPEG"/{ffmpeg,ffprobe}.exe "$APP/bin/"
cp -R "$WORK/release/skills" "$APP/skills"
cp -R "$WORK/release/legal/." "$WORK/release/LICENSE" "$APP/legal/"
cp "$WORK/node/LICENSE" "$APP/legal/node-LICENSE.txt"
cp "$FFMPEG"/ffmpeg-*.txt scripts/mac/python-bundle-notices.json "$APP/legal/"
cp "$WORK/shell/"*.exe "$WORK/shell/"*.dll "$APP/"
[[ -f "$APP/WebView2Loader.dll" ]] || cp "$(find "$WORK/shell" -path '*win-x64*' -name WebView2Loader.dll | head -1)" "$APP/"

echo "build-app: setup file, next to the two checks of the same files"
"$PY" -c "import vinci_daemon.app, vinci_media.ops, vinci_daemon.olf_routes, mcp.client.streamable_http, PIL.Image, c2pa" & modules=$!
python scripts/mac/scan_bundle.py "$APP" & scan=$!
ISCC="${ISCC:-/c/Program Files (x86)/Inno Setup 6/ISCC.exe}"
MSYS2_ARG_CONV_EXCL='*' "$ISCC" /Qp "/DVersion=$VERSION" "$(cygpath -w scripts/windows/setup.iss)"
wait "$modules"
wait "$scan"
ls -l "$OUT"/*.exe

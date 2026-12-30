#!/usr/bin/env bash
# Build Vinci Studio.app (macOS arm64). Fails closed if inputs or bundle paths are missing.
set -euo pipefail
if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "build-app.sh requires macOS arm64 (host: $(uname -s)/$(uname -m))" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIST="$ROOT/dist"
APP="$DIST/Vinci Studio.app"
CACHE="$ROOT/.mac-bundle-cache"
MAC="$ROOT/apps/mac"
PY_PREFIX="$CACHE/python-prefix"
STUDIO_BUNDLE="$ROOT/dist/studio-bundle"
NODE_TAR="$(python3 -c 'import json;print(json.load(open("'"$ROOT/scripts/mac/deps.lock.json"'"))["node"]["url"].split("/")[-1])')"

python3 "$ROOT/scripts/mac/verify-inputs.py" --require-cache --require-ffmpeg-bin
# The Studio, the Swift program and the Python runtime do not need each other: they build at the same time.
bash "$ROOT/scripts/mac/prepare-studio-bundle.sh" > "$CACHE/studio-build.log" 2>&1 & studio=$!
swiftc -parse-as-library -O -target arm64-apple-macos13.0 \
  -framework Cocoa -framework WebKit -framework AVFoundation -framework Photos -framework UserNotifications \
  "$MAC/VinciStudio.swift" "$MAC/SmokeRunner.swift" "$MAC/NativeBridge.swift" \
  -o "$CACHE/VinciStudio" > "$CACHE/swift-build.log" 2>&1 & swift=$!
bash "$ROOT/scripts/mac/build-python-runtime.sh" || { wait; exit 1; }
wait "$studio" || { cat "$CACHE/studio-build.log"; echo "build-app.sh: the Studio build failed" >&2; exit 1; }
wait "$swift" || { cat "$CACHE/swift-build.log"; echo "build-app.sh: the Swift build failed" >&2; exit 1; }
tail -n 3 "$CACHE/studio-build.log"
bash "$ROOT/scripts/mac/generate-notices-sbom.sh"
python3 "$ROOT/scripts/mac/verify-packaging-paths.py" --prebuild

for req in \
  "$PY_PREFIX/bin/python3" \
  "$CACHE/ffmpeg-arm64/bin/ffmpeg" \
  "$CACHE/ffmpeg-arm64/bin/ffprobe" \
  "$STUDIO_BUNDLE/server.js" \
  "$STUDIO_BUNDLE/node_modules/next/package.json" \
  "$MAC/Info.plist"; do
  if [[ ! -e "$req" ]]; then
    echo "missing required build input: $req" >&2
    exit 1
  fi
done

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/runtime" "$APP/Contents/Resources/studio" "$APP/Contents/Resources/bin" "$APP/Contents/Resources/legal"

cp "$MAC/Info.plist" "$APP/Contents/Info.plist"
cp "$MAC/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cp "$CACHE/VinciStudio" "$APP/Contents/MacOS/VinciStudio"
# -c: clones need no time and no space.
cp -cR "$PY_PREFIX/." "$APP/Contents/Resources/runtime/"
cp -cR "$STUDIO_BUNDLE/." "$APP/Contents/Resources/studio/"
tar -xzqf "$CACHE/$NODE_TAR" -C "$APP/Contents/Resources/studio" --strip-components=2 '*/bin/node'
cp "$CACHE/ffmpeg-arm64/bin/ffmpeg" "$APP/Contents/Resources/bin/ffmpeg"
cp "$CACHE/ffmpeg-arm64/bin/ffprobe" "$APP/Contents/Resources/bin/ffprobe"
# Built-in skills: the daemon reads them via VINCI_SKILLS_ROOT (set in VinciStudio.swift).
cp -R "$ROOT/skills" "$APP/Contents/Resources/skills"
# generate-notices-sbom.sh wrote these to dist/legal (build output, not in git).
cp "$DIST/legal/THIRD_PARTY_NOTICES.md" "$APP/Contents/Resources/legal/THIRD_PARTY_NOTICES.md"
cp "$DIST/legal/provenance.json" "$APP/Contents/Resources/legal/provenance.json"

python3 "$ROOT/scripts/mac/verify-packaging-paths.py" --app "$APP"
python3 "$ROOT/scripts/mac/verify-macho.py" "$APP"

while IFS= read -r bin; do
  [[ -z "$bin" ]] && continue
  codesign --force -s - --timestamp=none "$bin"
done < <(python3 "$ROOT/scripts/mac/list-macho-signables.py" "$APP")

codesign --force -s - --timestamp=none "$APP/Contents/MacOS/VinciStudio"
codesign --force -s - --timestamp=none "$APP"
codesign --verify --strict --deep "$APP"

# The ZIP is for build-local.sh. The release ships only the DMG and sets VINCI_MAC_ZIP=0.
if [[ "${VINCI_MAC_ZIP:-1}" == 1 ]]; then
  ZIP="Vinci-Studio-0.1.0-alpha-arm64.zip"
  rm -f "$DIST/$ZIP"
  ( cd "$DIST" && ditto -c -k --keepParent "Vinci Studio.app" "$ZIP" && shasum -a 256 "$ZIP" > SHA256SUMS )
fi
bash "$ROOT/scripts/mac/scan-bundle.sh" "$APP"
echo "Built $APP"
echo "Optional DMG: bash scripts/mac/build-dmg.sh"

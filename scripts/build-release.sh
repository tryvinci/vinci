#!/usr/bin/env bash
# Build the release files into dist/release: vinci-<version>.tar.gz, SHA256SUMS and notes.md.
# The tarball holds the Python wheels, the built CLI, the built Studio and the skills, so a person
# needs no npm and no build step. Usage: scripts/build-release.sh 0.2.0 (after `npm ci`)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
VERSION="${1:?usage: scripts/build-release.sh <version>}"
OUT="$ROOT/dist/release"
APP="$OUT/vinci-$VERSION"

python3 scripts/release_version.py "$VERSION"
make proprietary-scan secret-scan
rm -rf "$OUT"
mkdir -p "$APP/scripts" "$APP/apps/cli" "$APP/dist" "$APP/legal/npm"

packages=(packages/*/pyproject.toml apps/daemon/pyproject.toml)
# The wheels do not need the CLI or the Studio, so both build at the same time.
echo "build-release: wheels, CLI and Studio"
{
  npm run build --workspace @tryvinci/cli && FORCE_STUDIO_REBUILD=1 bash scripts/mac/prepare-studio-bundle.sh
} > "$OUT/studio.log" 2>&1 & studio=$!
{
  python3 -m pip install --quiet --target "$OUT/setuptools" setuptools &&
    PYTHONPATH="$OUT/setuptools" bash scripts/build-wheels.sh python3 "$APP/wheels" "${packages[@]%/pyproject.toml}"
} || { wait "$studio"; exit 1; }
rm -rf "$OUT/setuptools"
# File paths, not names: pip never looks for a vinci-* name on PyPI, where we publish nothing.
# [c2pa]: provenance in Shows exports, as `make install` has it.
(cd "$APP" && printf './%s\n' wheels/*.whl | sed '/vinci_olf-/s/$/[c2pa]/') > "$APP/requirements.txt"

wait "$studio" || { cat "$OUT/studio.log"; echo "build-release: the CLI or the Studio build failed" >&2; exit 1; }
rm "$OUT/studio.log"
cp -R apps/cli/dist apps/cli/package.json "$APP/apps/cli/"
cp -R dist/studio-bundle "$APP/dist/"
# sharp has one binary for each OS. The Studio does not use next/image, so it never loads sharp.
rm -rf "$APP/dist/studio-bundle/node_modules/"{sharp,@img}
if find "$APP" -name '*.node' | grep .; then
  echo "build-release: a native binary would tie the Studio to this OS" >&2
  exit 1
fi

cp scripts/vinci "$APP/scripts/"
cp -R skills LICENSE "$APP/"
cp packages/olf/LICENSE "$APP/legal/vinci-olf-LICENSE"
# three is compiled into the Studio pages, so it is not in the bundle's node_modules.
for dir in node_modules/three "$APP"/dist/studio-bundle/node_modules/{*,@*/*}; do
  name="${dir##*node_modules/}"
  for file in "node_modules/$name"/[Ll][Ii][Cc][Ee][Nn][SsCc][Ee]*; do
    [[ ! -f "$file" ]] || cp "$file" "$APP/legal/npm/${name//\//__}-$(basename "$file")"
  done
done

cat > "$OUT/notes.md" <<EOF
## Install on macOS or Linux

You need Python 3.12 or newer, Node 20 or newer, and \`ffmpeg\`.

\`\`\`bash
tar -xzf vinci-$VERSION.tar.gz && cd vinci-$VERSION
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
./scripts/vinci init --demo
./scripts/vinci studio
\`\`\`

The Studio opens at http://127.0.0.1:4311. Demo mode is free and needs no account. \`./scripts/vinci stop\` stops it.

## Mac app (alpha, not signed)

\`Vinci-Studio-$VERSION-arm64-unsigned.dmg\` is for a Mac with Apple silicon and macOS 13 or newer (tested on macOS 26). It has Python, Node and FFmpeg inside. Apple did not check it, so macOS blocks the first start. Move the app to Applications, then run:

\`\`\`bash
xattr -dr com.apple.quarantine "/Applications/Vinci Studio.app"
\`\`\`

## Windows app (alpha, not signed)

\`Vinci-Studio-$VERSION-x64-unsigned-setup.exe\` is for 64-bit Windows 10 (1903 or newer) and Windows 11. It has Python, Node and FFmpeg inside, and it needs no administrator. Microsoft does not know the file, so SmartScreen stops the first start: select **More info**, then **Run anyway**.

## Real pictures and videos

Both apps start with free test models. To make real pictures and videos, open **Settings** (the gear), then **Connect**, and paste the key of a provider, or sign in. The provider bills you. The Studio shows the price before each run.

## New versions of the apps

When a newer version is out, **Update** shows above **Settings** in both apps. Press it, then **Restart**. Your work and your keys stay. Version 0.3.0 and older cannot do this: install this version over the old one.

## Good to know

- Check the download: \`sha256sum --check SHA256SUMS\` (on a Mac: \`shasum -a 256 --check SHA256SUMS\`).
- The files are not signed. The checksums find a damaged download, not a changed one.
- What changed: https://docs.tryvinci.com/changelog
EOF
sed '/^## Mac app/,/^## Good/{/^## Good/!d;}' "$OUT/notes.md" > "$APP/INSTALL.md"

if find "$APP" -name '.env*' | grep .; then
  echo "build-release: an env file must not ship" >&2
  exit 1
fi
tar -czf "$OUT/vinci-$VERSION.tar.gz" -C "$OUT" "vinci-$VERSION"
rm -rf "$APP"
(cd "$OUT" && sha256sum ./*.tar.gz | sed 's|\./||' | tee SHA256SUMS)
echo "build-release: ready in $OUT"

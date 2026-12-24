#!/usr/bin/env bash
# Install a release tarball in an empty folder and use it as a person does: $0 image run, Studio, stop.
# Usage: scripts/release-smoke.sh dist/release/vinci-0.2.0.tar.gz
# Ports: VINCI_SMOKE_PORT (default 14410, the daemon) and the next one (the Studio). Never uses ~/.vinci.
set -euo pipefail
TARBALL="${1:?usage: scripts/release-smoke.sh <vinci-X.Y.Z.tar.gz>}"
VERSION="$(basename "$TARBALL" .tar.gz)"; VERSION="${VERSION#vinci-}"
DEST="$(mktemp -d "${TMPDIR:-/tmp}/vinci-release-smoke.XXXX")"
PORT="${VINCI_SMOKE_PORT:-14410}"
export VINCI_HOME="$DEST/home" VINCI_DAEMON_PORT="$PORT" VINCI_STUDIO_PORT="$((PORT + 1))"
export VINCI_DAEMON_URL="http://127.0.0.1:$PORT"
STUDIO="http://127.0.0.1:$VINCI_STUDIO_PORT"
unset VINCI_ALLOW_LIVE_SPEND VINCI_SKILLS_ROOT PYTHONPATH

# A server that already answers would make the checks pass without the download.
for url in "$VINCI_DAEMON_URL/healthz" "$STUDIO"; do
  if curl -s -o /dev/null "$url"; then echo "release-smoke: $url is in use; set VINCI_SMOKE_PORT" >&2; exit 1; fi
done

tar -xzf "$TARBALL" -C "$DEST"
cd "$DEST/vinci-$VERSION"
cleanup() { ./scripts/vinci stop --force >/dev/null 2>&1 || true; rm -rf "$DEST"; }
trap cleanup EXIT

python3 -m venv .venv
.venv/bin/pip install --quiet --disable-pip-version-check -r requirements.txt
.venv/bin/pip check
./scripts/vinci studio --no-open | tee "$DEST/studio.txt"
grep -q "(bundle" "$DEST/studio.txt" # the built Studio, not `next dev`
./scripts/vinci init --demo >/dev/null

# Expect: the daemon has this version, a run costs $0, and the Studio page reaches the daemon.
# (No `grep -q` after curl: it closes the pipe early, and pipefail then fails the check.)
curl -sf "$VINCI_DAEMON_URL/healthz" | grep "\"daemon_version\":\"$VERSION\""
./scripts/vinci run @tryvinci/image-generate --input '{"prompt":"release smoke"}' > "$DEST/run.txt"
grep -E '^(this run|vinci://)' "$DEST/run.txt"
asset="$(sed -n 's|^vinci://assets/||p' "$DEST/run.txt" | head -1)"
receipt="$(sed -n 's|^vinci://receipts/||p' "$DEST/run.txt" | head -1)"
curl -sf "$STUDIO" | grep -o "<title>[^<]*"
curl -sf "$STUDIO/vinci-api/assets/$asset/file" -o "$DEST/asset.png"
[[ "$(head -c 4 "$DEST/asset.png" | tail -c 3)" == PNG ]]
curl -sf "$STUDIO/vinci-api/receipts/$receipt" |
  python3 -c 'import json,sys; assert json.load(sys.stdin)["computed_cost"] == 0'
curl -sf -X POST "$STUDIO/vinci-api/olf/sample" >/dev/null # Shows: the engine and the sample show are installed
./scripts/vinci stop
echo "release-smoke ok: vinci $VERSION on $(uname -sm)"

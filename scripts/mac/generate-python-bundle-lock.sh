#!/usr/bin/env bash
# Regenerate hashed PyPI lock and Python notice inputs; check the local tree list (Python 3.12+).
# prepare-studio-bundle.sh writes the npm notices (build output in dist/notices).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
IN="$ROOT/scripts/mac/python-bundle-requirements.in"
FULL="$ROOT/scripts/mac/python-bundle-runtime.full.lock.txt"
OUT="$ROOT/scripts/mac/python-bundle-runtime.lock.txt"
# --universal: one lock for the Mac and the Windows app (pywin32 has a win32 marker). The committed
# lock is the start, so only new or removed packages change.
cp "$OUT" "$FULL"
python3 -m pip install -q uv
python3 -m uv pip compile --universal --python-version 3.12 --generate-hashes --quiet \
  --custom-compile-command scripts/mac/generate-python-bundle-lock.sh \
  --output-file "$FULL" "$IN"
python3 "$ROOT/scripts/mac/split-python-bundle-lock.py" "$FULL" "$OUT"
python3 "$ROOT/scripts/mac/verify-python-bundle-lock.py" "$OUT"
python3 "$ROOT/scripts/mac/verify-python-local-manifest.py"
make install
python3 "$ROOT/scripts/mac/collect-python-notices.py"
echo "lock + notices regenerated"

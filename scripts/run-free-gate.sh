#!/usr/bin/env bash
# Bounded free acceptance gate for vinci-oss (logs under ci-artifacts/free-gate/<git-head>/).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

HEAD="$(git rev-parse HEAD)"
OUT="$ROOT/ci-artifacts/free-gate/$HEAD"
mkdir -p "$OUT"

echo "$HEAD" > "$OUT/HEAD.txt"
date -u +"%Y-%m-%dT%H:%M:%SZ" > "$OUT/timestamp.txt"

FAIL=0
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"

run_gate() {
  local name="$1"
  shift
  local log="$OUT/${name}.log"
  local ecfile="$OUT/${name}.exit"
  set +e
  "$@" >"$log" 2>&1
  local ec=$?
  set -e
  echo "$ec" >"$ecfile"
  echo "${name} exit=${ec}" | tee -a "$SUMMARY"
  if [[ "$ec" -ne 0 ]]; then
    FAIL=1
  fi
  return 0
}

# The same checks as CI (.github/workflows/ci.yml), one after the other. `make lint` has the scans.
run_gate make-test make test
run_gate make-lint make lint
run_gate clone-smoke make clone-smoke
run_gate selfhost-dry-run make selfhost-dry-run

if [[ -f "$OUT/make-test.log" ]]; then
  tail -n 3 "$OUT/make-test.log" >>"$SUMMARY"
fi

MANIFEST="$OUT/logs-manifest.txt"
{
  echo "git_head=$HEAD"
  echo "artifact_dir=ci-artifacts/free-gate/$HEAD"
  for f in "$OUT"/*.log; do
    [[ -f "$f" ]] || continue
    base="$(basename "$f")"
    ecfile="${f%.log}.exit"
    ec="?"
    [[ -f "$ecfile" ]] && ec="$(cat "$ecfile")"
    bytes="$(wc -c <"$f" | tr -d ' ')"
    echo "log $base exit=$ec bytes=$bytes"
  done
} >"$MANIFEST"
cat "$MANIFEST" >>"$SUMMARY"

GATE_REPORT="$OUT/gate-report.txt"
{
  echo "vinci-oss free-gate report"
  echo "git_head=$HEAD"
  echo "overall_fail=$FAIL"
  echo "--- summary ---"
  cat "$SUMMARY"
} >"$GATE_REPORT"

ARTIFACTS_ROOT="${VINCI_GATE_ARTIFACT_EXPORT:-/opt/cursor/artifacts/vinci-oss-free-gate}"
EXPORT="$ARTIFACTS_ROOT/$HEAD"
mkdir -p "$EXPORT"
cp "$SUMMARY" "$MANIFEST" "$GATE_REPORT" "$EXPORT/"
for f in "$OUT"/*.log; do
  [[ -f "$f" ]] && cp "$f" "$EXPORT/"
done

echo "overall_fail=$FAIL" | tee -a "$SUMMARY"
echo "gate_artifacts_export=$EXPORT" | tee -a "$SUMMARY"
exit "$FAIL"

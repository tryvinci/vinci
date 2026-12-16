"""Studio boot telemetry lifecycle ping: apps/studio/lib/boot-telemetry.ts.

When Studio runs embedded inside a same-origin parent frame, live boot emits a single
`vinci:studio_boot_ready` postMessage with sanitized timings and counts. Standalone tabs
no-op, and postMessage errors never escape.
"""

from __future__ import annotations

from ts_module import run_ts

NAMES = ["STUDIO_BOOT_EVENT", "emitStudioBootReady"]
SETUP = """
function eq(got, want, what) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": " + JSON.stringify(got));
}
console.warn = () => {};
const sample = (extra = {}) => ({
  boot_ms: 420,
  cache_hit: true,
  cache_paint_ms: 35,
  source: "bootstrap",
  eager_bootstrap: true,
  runs_count: 12,
  assets_count: 24,
  ...extra,
});
"""


def _check(body: str) -> None:
    result = run_ts("apps/studio/lib/boot-telemetry.ts", NAMES, SETUP + body)
    assert result.returncode == 0, result.stderr or result.stdout


def test_standalone_window_returns_false_without_posting() -> None:
    _check("""
const calls = [];
const standalone = { location: { origin: "https://studio.example.com" }, postMessage: (...a) => calls.push(a) };
standalone.parent = standalone;
eq(emitStudioBootReady(sample(), standalone), false, "standalone tab");
eq(calls.length, 0, "postMessage not called");
eq(emitStudioBootReady(sample(), undefined), false, "no window (SSR)");
eq(emitStudioBootReady(sample(), { parent: null, location: { origin: "https://studio.example.com" } }), false, "no parent");
""")


def test_embedded_iframe_posts_exact_payload_to_same_origin() -> None:
    _check("""
const calls = [];
const parent = { postMessage: (msg, origin) => calls.push({ msg, origin }) };
const win = { parent, location: { origin: "https://app.example.com" } };
eq(emitStudioBootReady(sample(), win), true, "embedded returns true");
eq(calls.length, 1, "posted once");
eq(calls[0].origin, "https://app.example.com", "same-origin target");
eq(calls[0].msg, {
  type: STUDIO_BOOT_EVENT,
  boot_ms: 420,
  cache_hit: true,
  cache_paint_ms: 35,
  source: "bootstrap",
  eager_bootstrap: true,
  runs_count: 12,
  assets_count: 24,
}, "exact payload");
eq(STUDIO_BOOT_EVENT, "vinci:studio_boot_ready", "event name");
""")


def test_timings_and_counts_are_rounded_and_clamped() -> None:
    _check("""
const calls = [];
const win = {
  parent: { postMessage: (msg, origin) => calls.push({ msg, origin }) },
  location: { origin: "https://app.example.com" },
};
eq(emitStudioBootReady(sample({
  boot_ms: 312.6,
  cache_hit: false,
  cache_paint_ms: null,
  source: "parallel",
  eager_bootstrap: false,
  runs_count: -5,
  assets_count: 7.4,
}), win), true, "null cache_paint_ms and clamped counts");
eq(calls[0].msg, {
  type: "vinci:studio_boot_ready",
  boot_ms: 313,
  cache_hit: false,
  cache_paint_ms: null,
  source: "parallel",
  eager_bootstrap: false,
  runs_count: 0,
  assets_count: 7,
}, "rounded and clamped");

eq(emitStudioBootReady(sample({
  boot_ms: -42.3,
  cache_paint_ms: -0.4,
  runs_count: Number.NaN,
  assets_count: Number.POSITIVE_INFINITY,
}), win), true, "negative and non-finite numbers");
eq(calls[1].msg.boot_ms, 0, "negative boot_ms clamped");
eq(calls[1].msg.cache_paint_ms, 0, "negative cache_paint_ms clamped");
eq(calls[1].msg.runs_count, 0, "NaN clamped to 0");
eq(calls[1].msg.assets_count, 0, "Infinity clamped to 0");
""")


def test_post_message_error_never_escapes() -> None:
    _check("""
const win = {
  parent: { postMessage: () => { throw new Error("blocked"); } },
  location: { origin: "https://app.example.com" },
};
eq(emitStudioBootReady(sample(), win), false, "postMessage error returns false");
""")

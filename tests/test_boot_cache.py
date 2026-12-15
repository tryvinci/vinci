"""Studio boot cache (COREPRODUC-845): apps/studio/lib/boot-cache.ts.

A repeat load paints the last snapshot from localStorage, then the live fetches replace it. The
snapshot is versioned, per user, 24 h old at most, capped in size, free of secrets, and storage
errors never escape.
"""

from __future__ import annotations

from ts_module import run_ts

NAMES = [
    "BOOT_CACHE_PREFIX",
    "MAX_AGE_MS",
    "MAX_BYTES",
    "bootCacheKey",
    "readBootCache",
    "writeBootCache",
    "clearBootCache",
    "isCacheForUser",
    "bootUserKey",
]
SETUP = """
function eq(got, want, what) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": " + JSON.stringify(got));
}
console.info = console.warn = () => {};
class Mem {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
const ann = { host: { name: "Vinci", user: { email: "Ann@Example.com", name: "Ann" } } };
const base = (extra = {}) => ({ userKey: bootUserKey(ann), doctor: ann, models: [{ id: "m1" }], templates: [], projects: [{ id: "p" }], pickedProjectId: "p", ...extra });
"""


def _check(body: str) -> None:
    result = run_ts("apps/studio/lib/boot-cache.ts", NAMES, SETUP + body)
    assert result.returncode == 0, result.stderr or result.stdout


def test_a_written_snapshot_reads_back_with_newest_runs_and_assets_only() -> None:
    _check("""
const s = new Mem();
const runs = Array.from({ length: 50 }, (_, i) => ({ id: "r" + i }));
const assets = Array.from({ length: 90 }, (_, i) => ({ id: "a" + i }));
eq(writeBootCache(base({ runs, assets }), s), true, "stored");
const got = readBootCache(s);
eq(got.userKey, "ann@example.com", "user key from the email, lowercased");
eq(got.models, [{ id: "m1" }], "models");
eq(got.pickedProjectId, "p", "picked project");
eq(got.runs.length, 30, "30 runs");
eq(got.runs[0].id, "r0", "newest first kept");
eq(got.assets.length, 60, "60 assets");
eq(typeof got.savedAt, "number", "savedAt");
eq(readBootCache(s, "other"), null, "another scope is empty");
eq(bootCacheKey("h").startsWith(BOOT_CACHE_PREFIX), true, "prefixed key");
""")


def test_secret_fields_are_never_stored() -> None:
    _check("""
const s = new Mem();
const doctor = { host: { user: { email: "a@b.c" }, keys: ["wavespeed"] },
  providers: { ws: { secret_name: "WAVESPEED_API_KEY", api_key: "sk-1", token: "t" } } };
writeBootCache({ userKey: "a@b.c", doctor, models: [{ id: "m", own_key: "ws", apiKey: "x" }] }, s);
const raw = s.getItem(bootCacheKey());
for (const leak of ["sk-1", '"token"', '"apiKey"']) if (raw.includes(leak)) throw new Error("leaked " + leak);
const got = readBootCache(s);
eq(got.doctor.providers.ws.secret_name, "WAVESPEED_API_KEY", "a secret's name stays");
eq(got.doctor.host.keys, ["wavespeed"], "provider names stay");
eq(got.models[0].own_key, "ws", "own_key stays");
""")


def test_an_old_snapshot_is_purged_and_another_version_is_ignored() -> None:
    _check("""
const s = new Mem();
writeBootCache(base(), s);
const key = bootCacheKey();
const snap = JSON.parse(s.getItem(key));
s.setItem(key, JSON.stringify({ ...snap, savedAt: Date.now() - MAX_AGE_MS - 1 }));
eq(readBootCache(s), null, "expired");
eq(s.getItem(key), null, "expired entry purged");
s.setItem(key, JSON.stringify({ ...snap, v: 2 }));
eq(readBootCache(s), null, "other version");
s.setItem(key, "{not json");
eq(readBootCache(s), null, "corrupt");
eq(readBootCache(new Mem()), null, "missing");
""")


def test_an_oversized_snapshot_sheds_runs_and_assets_then_models() -> None:
    _check("""
const s = new Mem();
const big = "x".repeat(MAX_BYTES / 4);
const runs = Array.from({ length: 10 }, (_, i) => ({ id: "r" + i, prompt: big }));
eq(writeBootCache(base({ runs, assets: [{ id: "a" }] }), s), true, "stored without lists");
let got = readBootCache(s);
eq([got.runs, got.assets, got.models.length, got.projects.length], [undefined, undefined, 1, 1], "runs/assets dropped, shell kept");
const models = [{ id: "m", blurb: "x".repeat(MAX_BYTES) }];
eq(writeBootCache(base({ models, runs }), s), true, "stored without models");
got = readBootCache(s);
eq([got.models, got.runs, got.projects.length], [undefined, undefined, 1], "models dropped too");
eq(writeBootCache(base({ doctor: { note: "x".repeat(MAX_BYTES) } }), s), false, "still too big: not stored");
""")


def test_clear_removes_every_boot_key_and_nothing_else() -> None:
    _check("""
const s = new Mem();
writeBootCache(base(), s);
writeBootCache(base(), s, "host");
s.setItem(BOOT_CACHE_PREFIX + "https://other.test", "{}");
s.setItem("vinci-last-project-v1", "p");
clearBootCache(s);
eq(s.length, 1, "only the boot keys went");
eq(s.getItem("vinci-last-project-v1"), "p", "other keys kept");
""")


def test_a_different_signed_in_user_rejects_the_cache() -> None:
    _check("""
const s = new Mem();
writeBootCache(base(), s);
const got = readBootCache(s);
eq(isCacheForUser(got, ann), true, "same user");
eq(isCacheForUser(got, { host: { user: { email: " ANN@example.com " } } }), true, "case and spaces ignored");
eq(isCacheForUser(got, { host: { user: { email: "bob@example.com" } } }), false, "account switch");
eq(isCacheForUser(got, {}), false, "signed-in cache vs local daemon");
eq(isCacheForUser(got, null), true, "unknown yet: keep");
eq(isCacheForUser({ ...got, userKey: "local" }, {}), true, "local daemon");
""")


def test_a_failing_store_never_throws() -> None:
    _check("""
const boom = () => { const e = new Error("full"); e.name = "QuotaExceededError"; throw e; };
const bad = { get length() { boom(); }, key: boom, getItem: boom, setItem: boom, removeItem: boom };
eq(writeBootCache(base(), bad), false, "quota on write");
eq(readBootCache(bad), null, "read error");
clearBootCache(bad);
eq(readBootCache(null), null, "no storage (SSR)");
eq(writeBootCache(base(), null), false, "no storage write");
clearBootCache(null);
""")

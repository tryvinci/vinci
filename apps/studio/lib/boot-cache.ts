/**
 * Stale-while-revalidate boot cache for the Studio (COREPRODUC-845).
 *
 * A repeat load paints the last known doctor, models, templates, projects, runs and assets from
 * localStorage at once (target < 50 ms), then the live fetches replace them. The snapshot is keyed
 * by origin (and an optional scope), tagged with the signed-in user, kept for 24 hours and capped at
 * 512 KB. It never holds a secret: fields named like keys or tokens are dropped before a write.
 * Every storage call is guarded, so private browsing, a disabled store or a full quota only skips
 * the cache and never breaks boot.
 */

export const BOOT_CACHE_VERSION = 1;
export const BOOT_CACHE_PREFIX = `vinci-studio-boot-v${BOOT_CACHE_VERSION}:`;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_BYTES = 512 * 1024;
export const MAX_RUNS = 30;
export const MAX_ASSETS = 60;

/** One cached boot of the Studio. Arrays hold the same rows the live endpoints return. */
export type BootSnapshot = {
  v?: number;
  savedAt: number;
  userKey: string;
  doctor?: unknown;
  models?: unknown[];
  templates?: unknown[];
  projects?: unknown[];
  pickedProjectId?: string | null;
  runs?: unknown[];
  assets?: unknown[];
};

/** The doctor fields `isCacheForUser` reads. */
export type DoctorUser = { host?: { user?: { email?: string; name?: string } } } | null | undefined;

// Exact field names that hold credentials. `secret_name` / `own_key` / `host.keys` only name a provider, so they stay.
const SECRET_FIELD = /^(api_?key|apikey|key_value|token|access_token|refresh_token|id_token|secret|client_secret|password|authorization|cookie|session_token)$/i;

/**
 * The cache key for this origin and scope.
 *
 * Args:
 *   scope: Optional extra scope (e.g. a host name), so two Studios on one origin keep apart.
 *
 * Returns:
 *   `vinci-studio-boot-v1:<origin>[:<scope>]`.
 */
export function bootCacheKey(scope = ""): string {
  const origin = typeof location === "undefined" ? "local" : location.origin;
  return BOOT_CACHE_PREFIX + origin + (scope ? `:${scope}` : "");
}

/** The default store, or null where there is none (SSR) or reading it throws (blocked storage). */
function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The cache owner for a doctor body: the host user's email (lowercased), else "local".
 *
 * Args:
 *   doctor: A doctor body, or null.
 *
 * Returns:
 *   The user key stored in and compared against a snapshot.
 */
export function bootUserKey(doctor: DoctorUser): string {
  return doctor?.host?.user?.email?.trim().toLowerCase() || "local";
}

/**
 * Whether a cached snapshot belongs to the user the fresh doctor names.
 *
 * Args:
 *   cached: The snapshot `readBootCache` returned.
 *   freshDoctor: The live doctor body; null while unknown (then the cache is kept).
 *
 * Returns:
 *   false on an account switch: the caller then drops the painted state and calls `clearBootCache`.
 */
export function isCacheForUser(cached: BootSnapshot, freshDoctor: DoctorUser): boolean {
  if (!freshDoctor) return true;
  return cached.userKey === bootUserKey(freshDoctor);
}

/** A deep copy of `value` without credential-named fields. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (!SECRET_FIELD.test(k)) out[k] = scrub(v);
  return out;
}

/**
 * Remove every boot cache key (all origins and scopes). Call on a 401, Sign out or a user switch.
 *
 * Args:
 *   storage: The store; localStorage by default.
 */
export function clearBootCache(storage: Storage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(BOOT_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch (err) {
    console.warn("[boot-cache] clear failed", err);
  }
}

/**
 * Read the snapshot for this origin and scope.
 *
 * Args:
 *   storage: The store; localStorage by default.
 *   scope: The scope `writeBootCache` used.
 *
 * Returns:
 *   The snapshot, or null when missing, corrupt, of another version, expired (then purged) or unreadable.
 */
export function readBootCache(storage: Storage | null = defaultStorage(), scope = ""): BootSnapshot | null {
  if (!storage) return null;
  const key = bootCacheKey(scope);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const snap = JSON.parse(raw) as BootSnapshot;
    if (!snap || snap.v !== BOOT_CACHE_VERSION || typeof snap.savedAt !== "number" || typeof snap.userKey !== "string") {
      storage.removeItem(key);
      return null;
    }
    const age = Date.now() - snap.savedAt;
    if (age > MAX_AGE_MS || age < -MAX_AGE_MS) {
      console.info("[boot-cache] expired, purged", { ageMs: age });
      storage.removeItem(key);
      return null;
    }
    return snap;
  } catch (err) {
    console.warn("[boot-cache] read failed", err);
    return null;
  }
}

/**
 * Write a snapshot: newest runs/assets only, no secrets, at most MAX_BYTES.
 *
 * Over the cap it drops `runs` and `assets`, then `models`; still over, it writes nothing.
 *
 * Args:
 *   snapshot: The boot state without `savedAt`.
 *   storage: The store; localStorage by default.
 *   scope: Optional extra key scope.
 *
 * Returns:
 *   true when the snapshot was stored.
 */
export function writeBootCache(
  snapshot: Omit<BootSnapshot, "savedAt" | "v">,
  storage: Storage | null = defaultStorage(),
  scope = "",
): boolean {
  if (!storage) return false;
  try {
    const snap = scrub({
      ...snapshot,
      v: BOOT_CACHE_VERSION,
      savedAt: Date.now(),
      runs: snapshot.runs?.slice(0, MAX_RUNS),
      assets: snapshot.assets?.slice(0, MAX_ASSETS),
    }) as BootSnapshot;
    let raw = JSON.stringify(snap);
    // Shed the largest, least needed lists first so the shell (doctor, templates, projects) still paints.
    for (const drop of [["runs", "assets"], ["models"]] as const) {
      if (raw.length <= MAX_BYTES) break;
      for (const field of drop) delete snap[field];
      raw = JSON.stringify(snap);
      console.info("[boot-cache] over cap, dropped", drop.join(", "), { bytes: raw.length });
    }
    if (raw.length > MAX_BYTES) {
      console.warn("[boot-cache] snapshot over cap, not stored", { bytes: raw.length });
      return false;
    }
    storage.setItem(bootCacheKey(scope), raw);
    return true;
  } catch (err) {
    console.warn("[boot-cache] write failed", err); // QuotaExceededError or disabled storage
    return false;
  }
}

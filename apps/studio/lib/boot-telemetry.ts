/**
 * Same-origin parent-frame boot lifecycle ping for embedded Studio instances.
 *
 * When Studio runs inside an iframe on the same origin as a host app, it posts a single
 * `vinci:studio_boot_ready` message once live boot finishes so the host can observe boot timings
 * and cache hits. Standalone tabs (where `window.parent === window`) are a no-op.
 */

export const STUDIO_BOOT_EVENT = "vinci:studio_boot_ready" as const;

/** Structured timing and boot-path summary posted to an embedding parent frame. */
export type StudioBootTelemetry = {
  type: typeof STUDIO_BOOT_EVENT;
  boot_ms: number;
  cache_hit: boolean;
  cache_paint_ms: number | null;
  source: "bootstrap" | "parallel";
  eager_bootstrap: boolean;
  runs_count: number;
  assets_count: number;
};

/** Clamp a timing or count to a non-negative integer. */
function clampInt(n: number): number {
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

/**
 * Notify a same-origin embedding parent window that Studio finished live boot.
 *
 * Args:
 *   payload: Boot timing and source fields (everything except `type`).
 *   win: Target window; defaults to the global `window` in browser environments.
 *
 * Returns:
 *   True when `postMessage` succeeded; false when standalone, missing origin, or an error occurred.
 */
export function emitStudioBootReady(
  payload: Omit<StudioBootTelemetry, "type">,
  win: Window | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  try {
    if (!win || !win.parent || win.parent === win) return false;
    const origin = win.location?.origin;
    if (!origin) return false;
    const message: StudioBootTelemetry = {
      type: STUDIO_BOOT_EVENT,
      boot_ms: clampInt(payload.boot_ms),
      cache_hit: Boolean(payload.cache_hit),
      cache_paint_ms: payload.cache_paint_ms == null ? null : clampInt(payload.cache_paint_ms),
      source: payload.source,
      eager_bootstrap: Boolean(payload.eager_bootstrap),
      runs_count: clampInt(payload.runs_count),
      assets_count: clampInt(payload.assets_count),
    };
    win.parent.postMessage(message, origin);
    return true;
  } catch (err) {
    console.warn("[boot-telemetry] postMessage failed", err);
    return false;
  }
}

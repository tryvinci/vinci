/**
 * The Shows price unit, in its own module: the Studio shell sets it from `GET /doctor` without
 * loading lib/shows.ts (about 40 KB), which only the Shows page needs.
 */

/** True on a host that bills in credits (Vinci Platform): every Shows price is in credits. */
let inCredits = false;

/** Set from `host.currency` in `GET /doctor`, as `setPriceUnit` does for the other pages. */
export function setShowsCredits(on: boolean): void {
  inCredits = on;
}

/** True when Shows prices are in host credits, not dollars. */
export function showsInCredits(): boolean {
  return inCredits;
}

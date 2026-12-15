/**
 * Display URLs of Studio assets.
 *
 * A host (Vinci Platform) may add `media_url` to a row of `GET /assets`: the public file itself.
 * An <img> or <video> then loads it directly, not through `/vinci-api/assets/{id}/file`, which
 * answers each thumbnail with a 302 to the same file (one more request per tile). The local
 * daemon sends no `media_url`, so its URLs stay as they are.
 *
 * Downloads (`download` needs a same-origin URL to keep the file name) and `fetch()` (a public
 * bucket sends no CORS headers) keep the `/vinci-api` URL.
 */

const mediaUrls = new Map<string, string>();

/**
 * Remember the direct file URLs of `GET /assets` rows.
 *
 * Args:
 *   assets: Rows of `GET /assets`. Rows without `media_url` are skipped.
 */
export function registerAssetMediaUrls(assets: ReadonlyArray<{ id?: string; sha256?: string; media_url?: string }>): void {
  let added = 0;
  for (const row of assets) {
    const id = row.id || row.sha256;
    if (!id || !row.media_url) continue;
    mediaUrls.set(id, row.media_url);
    added += 1;
  }
  if (added) console.info("[asset-urls] direct file URLs", { added, total: mediaUrls.size });
}

/**
 * The URL an <img>, <video> or <audio> shows for an asset.
 *
 * Args:
 *   assetId: The asset id (its sha256).
 *   apiBase: Studio API prefix, usually `/vinci-api`.
 * Returns:
 *   The host's direct `media_url` when `GET /assets` gave one, else the Studio API file URL.
 */
export function assetMediaSrc(assetId: string, apiBase = "/vinci-api"): string {
  return mediaUrls.get(assetId) || `${apiBase}/assets/${encodeURIComponent(assetId)}/file`;
}

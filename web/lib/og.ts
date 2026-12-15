export function ogImage(type: "conf" | "inst" | "jel" | "author" | "site", id: string): string {
  const base = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "https://econ-conf-api.economicsconferences-app.workers.dev").replace(/\/$/, "");
  return `${base}/functions/v1/og-image?type=${type}&id=${encodeURIComponent(id)}`;
}

/**
 * Absolute URL of the 1800×1200 (2×) Conference Wrapped card PNG. `version`
 * (the edition's `last_updated`) is appended as a cache-buster so a fresh
 * programme index resolves a new card immediately, while the CDN still caches
 * for a day. `RENDER_VERSION` is bumped whenever the card's rendering changes
 * (e.g. resolution) so stale CDN entries are bypassed without waiting for the
 * 24h TTL.
 */
const RENDER_VERSION = "r3-inst-bars";
export function wrappedCardUrl(series: string, year: number, version?: string | null): string {
  const base = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "https://econ-conf-api.economicsconferences-app.workers.dev").replace(/\/$/, "");
  const params = new URLSearchParams({ series, year: String(year), r: RENDER_VERSION });
  if (version) params.set("v", version.replace(/[^0-9A-Za-z:+.-]/g, ""));
  return `${base}/functions/v1/wrapped-card?${params.toString()}`;
}

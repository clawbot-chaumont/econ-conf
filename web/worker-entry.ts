import handler from "vinext/server/fetch-handler";
import { runWithDiag } from "@/lib/diag";

/**
 * Custom Cloudflare Worker entrypoint:
 *  - delegates to vinext's standard fetch handler
 *  - caches repeated GET API/search responses in caches.default
 *  - caches near-static listing HTML (`/jel/*`, `/institution/*`, `/author/*`,
 *    `/conferences/*` edition pages, etc.) in caches.default so repeat views
 *    never reach the Worker render or D1. The cache key is the full request URL
 *    (path + query string, so pagination/filter state is part of the key) plus
 *    the publish namespace `PAYLOAD_PUBLISH_ID`; re-ingesting the corpus bumps
 *    that id, which invalidates every cached entry.
 *  - when D1_DIAGNOSTICS=1 adds per-request D1 headers
 *    (`x-d1-queries`, `x-d1-rows`, `x-d1-bytes`, `x-d1-ms`)
 *  - enforces the single canonical origin `https://econwip.eu` with a 301
 *    redirect for any other zone hostname (www, legacy .com) / plain HTTP.
 */
type WorkerEnv = {
  D1_DIAGNOSTICS?: string;
  PAYLOAD_PUBLISH_ID?: string;
} & Record<string, unknown>;

const API_CACHEABLE_PREFIXES = ["/api/papers", "/api/search", "/api/suggest", "/search"];

// Listing HTML routes whose data changes only on a corpus publish. Query
// strings (filters, paging, sort) are included in the cache key below.
const LISTING_CACHEABLE_PREFIXES = [
  "/jel",
  "/institution",
  "/institutions",
  "/author",
  "/conference",
  "/conferences",
  "/deadlines",
  "/sitemap",
];

const SHORT_PAGE_CACHE = "public, s-maxage=600, stale-while-revalidate=86400";
const LONG_PAGE_CACHE = "public, s-maxage=86400, stale-while-revalidate=604800";

function matchesPrefix(pathname: string, prefix: string): boolean {
  if (prefix === "/conference" && pathname.startsWith("/conferences")) return false;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isApiCacheable(request: Request, url: URL): boolean {
  if (request.method !== "GET") return false;
  if (request.headers.get("authorization") || request.headers.get("cookie")) return false;
  return API_CACHEABLE_PREFIXES.some((prefix) => matchesPrefix(url.pathname, prefix));
}

function isListingCacheable(request: Request, url: URL): boolean {
  if (request.method !== "GET") return false;
  if (request.headers.get("authorization") || request.headers.get("cookie")) return false;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/payloads/")) return false;
  if (url.pathname === "/sitemap.xml" || url.pathname.startsWith("/sitemap-")) return true;
  return LISTING_CACHEABLE_PREFIXES.some((prefix) => matchesPrefix(url.pathname, prefix));
}

function cacheKey(request: Request, url: URL, publishId: string): Request {
  const key = new URL(url.toString());
  // Full URL includes path + pagination/filter query string.
  key.searchParams.set("__pv", publishId);
  key.hash = "";
  return new Request(key.toString(), { method: "GET" });
}

function listingCacheControl(pathname: string): string {
  // Series hubs / edition pages are effectively immutable; JEL, institution
  // and author listings use the 10-minute ISR-style window.
  if (pathname.startsWith("/conference/") || pathname.startsWith("/conferences/") || pathname === "/conferences") {
    return LONG_PAGE_CACHE;
  }
  if (pathname === "/sitemap.xml" || pathname.startsWith("/sitemap-")) {
    return "public, s-maxage=3600, stale-while-revalidate=86400";
  }
  return SHORT_PAGE_CACHE;
}

const CANONICAL_HOST = "econwip.eu";
const CANONICAL_ORIGIN = `https://${CANONICAL_HOST}`;

function canonicalRedirect(url: URL): Response | null {
  const host = url.hostname.toLowerCase();
  const isZoneHost =
    host === CANONICAL_HOST ||
    host.endsWith(`.${CANONICAL_HOST}`) ||
    host === "econwip.com" ||
    host === "www.econwip.com";
  if (!isZoneHost) return null;
  if (url.protocol === "https:" && host === CANONICAL_HOST) return null;
  const target = new URL(url.toString());
  target.protocol = "https:";
  target.hostname = CANONICAL_HOST;
  target.port = "";
  return new Response(null, {
    status: 301,
    headers: {
      Location: target.toString(),
      "Cache-Control": "public, max-age=3600",
    },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const redirect = canonicalRedirect(url);
    if (redirect) return redirect;
    const publishId = env.PAYLOAD_PUBLISH_ID ?? "v2";
    const defaultCache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
    const apiCacheable = isApiCacheable(request, url);
    const listingCacheable = !apiCacheable && isListingCacheable(request, url);
    const useCache = Boolean(defaultCache && (apiCacheable || listingCacheable));
    const cache = useCache ? defaultCache! : null;
    const key = useCache ? cacheKey(request, url, publishId) : null;

    if (cache && key) {
      const hit = await cache.match(key);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set("x-edge-cache", "HIT");
        headers.set("x-d1-queries", "0");
        headers.set("x-d1-rows", "0");
        headers.set("x-d1-rows-read", "0");
        headers.set("x-d1-bytes", "0");
        headers.set("x-d1-ms", "0");
        return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
      }
    }

    const run = () => handler.fetch(request, env as never, ctx);
    let response: Response;
    let stats = { queries: 0, rows: 0, rowsRead: 0, bytes: 0, ms: 0 };
    if (env.D1_DIAGNOSTICS === "1") {
      const out = await runWithDiag(run);
      response = out.result as Response;
      stats = out.stats;
    } else {
      response = (await run()) as Response;
    }

    // Cache successful cacheable responses (miss path). For API responses the
    // route's own public Cache-Control is kept; rendered listing HTML normally
    // carries Next's `private, max-age=0, must-revalidate`, so override it for
    // the stored edge copy only. The versioned cache key means a new publish
    // deploy automatically starts from a clean namespace.
    if (cache && key && response.status === 200) {
      const cc = (response.headers.get("cache-control") ?? "").toLowerCase();
      const alreadyPublic = cc.includes("public") && !cc.includes("no-store") && !cc.includes("private");
      if (!response.headers.has("set-cookie") && (apiCacheable ? !cc.includes("no-store") && !cc.includes("private") : true)) {
        const toCache = response.clone();
        const headers = new Headers(toCache.headers);
        if (listingCacheable) {
          headers.set("cache-control", listingCacheControl(url.pathname));
          headers.set("x-edge-cache", "MISS");
        } else if (!alreadyPublic) {
          headers.set("x-edge-cache", "MISS");
        } else {
          headers.set("x-edge-cache", "MISS");
        }
        ctx.waitUntil(cache.put(key, new Response(toCache.body, { status: toCache.status, statusText: toCache.statusText, headers })).catch(() => undefined));
      }
    }

    if (env.D1_DIAGNOSTICS !== "1") return response;
    try {
      const headers = new Headers(response.headers);
      headers.set("x-d1-queries", String(stats.queries));
      headers.set("x-d1-rows", String(stats.rows));
      headers.set("x-d1-rows-read", String(stats.rowsRead));
      headers.set("x-d1-bytes", String(stats.bytes));
      headers.set("x-d1-ms", String(Math.round(stats.ms * 100) / 100));
      headers.set("x-edge-cache", "MISS");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch {
      return response;
    }
  },
};

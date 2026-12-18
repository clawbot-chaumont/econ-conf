import handler from "vinext/server/fetch-handler";
import { cacheKeyUrl, isCacheable, storedCacheControl } from "@/lib/cachePolicy";
import { runWithDiag } from "@/lib/diag";

/**
 * Custom Cloudflare Worker entrypoint:
 *  - delegates to vinext's standard fetch handler
 *  - caches repeated GET API/search responses in caches.default
 *  - caches near-static listing HTML (`/jel/*`, `/institution/*`, `/author/*`,
 *    `/conferences/*` edition pages, etc.) in caches.default so repeat views
 *    never reach the Worker render or D1. The cache key is the full request URL
 *    (path + query string, so pagination/filter state is part of the key) plus
 *    `PAYLOAD_PUBLISH_ID` and `DATA_VERSION`; bump `DATA_VERSION` after every
 *    corpus update to invalidate cached entries (rules: lib/cachePolicy.ts)
 *  - never caches a response if a D1 statement failed while producing it
 *  - when D1_DIAGNOSTICS=1 adds per-request D1 headers
 *    (`x-d1-queries`, `x-d1-rows`, `x-d1-bytes`, `x-d1-ms`)
 *  - enforces the single canonical origin `https://econwip.eu` with a 301
 *    redirect for any other zone hostname (www, legacy .com) / plain HTTP.
 */
type WorkerEnv = {
  D1_DIAGNOSTICS?: string;
  PAYLOAD_PUBLISH_ID?: string;
  DATA_VERSION?: string;
} & Record<string, unknown>;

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
    const publishId = env.PAYLOAD_PUBLISH_ID ?? "v3";
    const defaultCache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
    const cacheable =
      request.method === "GET" &&
      !request.headers.get("authorization") &&
      !request.headers.get("cookie") &&
      !url.pathname.startsWith("/payloads/") &&
      isCacheable(url.pathname);
    const cache = cacheable ? defaultCache ?? null : null;
    const key = cache ? new Request(cacheKeyUrl(url, publishId, env.DATA_VERSION ?? ""), { method: "GET" }) : null;

    if (cache && key) {
      const hit = await cache.match(key);
      if (hit) {
        const headers = new Headers(hit.headers);
        // The stored copy carries the long edge TTL; callers get the route's own header.
        headers.set("cache-control", headers.get("x-origin-cache-control") ?? "public, max-age=0, must-revalidate");
        headers.delete("x-origin-cache-control");
        headers.set("x-edge-cache", "HIT");
        headers.set("x-d1-queries", "0");
        headers.set("x-d1-rows", "0");
        headers.set("x-d1-rows-read", "0");
        headers.set("x-d1-bytes", "0");
        headers.set("x-d1-ms", "0");
        return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
      }
    }

    const { result: response, stats } = await runWithDiag(async () => {
      const out = (await handler.fetch(request, env as never, ctx)) as Response;
      // Read cacheable bodies inside the request scope: a streamed page can
      // still query D1 (and fail) after its headers are ready.
      return cache && out.status === 200 ? new Response(await out.arrayBuffer(), out) : out;
    });

    const headers = new Headers(response.headers);
    const cacheControl = headers.get("cache-control") ?? "";
    const isApi = url.pathname.startsWith("/api/") || url.pathname.startsWith("/search");
    const storable =
      cache !== null &&
      key !== null &&
      response.status === 200 &&
      !stats.failed &&
      !headers.has("set-cookie") &&
      !(isApi && /no-store|private/i.test(cacheControl));

    if (stats.failed) headers.set("cache-control", "no-store");
    if (env.D1_DIAGNOSTICS === "1") {
      headers.set("x-d1-queries", String(stats.queries));
      headers.set("x-d1-rows", String(stats.rows));
      headers.set("x-d1-rows-read", String(stats.rowsRead));
      headers.set("x-d1-bytes", String(stats.bytes));
      headers.set("x-d1-ms", String(Math.round(stats.ms * 100) / 100));
    }
    if (cache) headers.set("x-edge-cache", "MISS");
    const out = new Response(response.body, { status: response.status, statusText: response.statusText, headers });

    if (storable) {
      const stored = new Headers(headers);
      stored.set("x-origin-cache-control", cacheControl);
      stored.set("cache-control", storedCacheControl(url.pathname));
      const copy = out.clone();
      ctx.waitUntil(cache.put(key, new Response(copy.body, { status: copy.status, headers: stored })).catch(() => undefined));
    }
    return out;
  },
};

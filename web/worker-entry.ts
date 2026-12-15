import handler from "vinext/server/fetch-handler";
import { runWithDiag } from "@/lib/diag";

/**
 * Custom Cloudflare Worker entrypoint:
 *  - delegates to vinext's standard fetch handler
 *  - caches repeated GET API/search responses in caches.default (PUBLISH_ID
 *    namespaced; 0 D1 rowsRead on hits)
 *  - when D1_DIAGNOSTICS=1 adds per-request D1 headers
 *    (`x-d1-queries`, `x-d1-rows`, `x-d1-bytes`, `x-d1-ms`)
 */
type WorkerEnv = {
  D1_DIAGNOSTICS?: string;
  PAYLOAD_PUBLISH_ID?: string;
} & Record<string, unknown>;

const CACHEABLE_PREFIXES = ["/api/papers", "/api/search", "/api/suggest", "/search"];

function isCacheable(request: Request, url: URL): boolean {
  if (request.method !== "GET") return false;
  if (request.headers.get("authorization") || request.headers.get("cookie")) return false;
  return CACHEABLE_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
}

function cacheKey(request: Request, url: URL, publishId: string): Request {
  const key = new URL(url.toString());
  key.searchParams.set("__pv", publishId);
  key.hash = "";
  return new Request(key.toString(), { method: "GET" });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const publishId = env.PAYLOAD_PUBLISH_ID ?? "v1";
    const defaultCache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
    const useCache = Boolean(defaultCache && isCacheable(request, url));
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

    // Cache successful cacheable responses (miss path). Versioned cache key
    // means a new publish deploy automatically starts from a clean namespace.
    if (cache && key && response.status === 200) {
      const cc = (response.headers.get("cache-control") ?? "").toLowerCase();
      if (!cc.includes("no-store") && !cc.includes("private") && !response.headers.has("set-cookie")) {
        const toCache = response.clone();
        const headers = new Headers(toCache.headers);
        headers.set("x-edge-cache", "MISS");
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

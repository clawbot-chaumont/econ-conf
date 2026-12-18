/**
 * Edge-cache rules for `worker-entry.ts`. Corpus data changes only when it is
 * published, so paper pages are kept until `DATA_VERSION` changes. Pages that
 * show deadline countdowns depend on today's date and still expire.
 */
const CACHEABLE_PREFIXES = [
  "/api/papers", "/api/search", "/api/suggest", "/search",
  "/jel", "/institution", "/institutions", "/author", "/conference", "/conferences", "/deadlines", "/sitemap",
];

const UNTIL_PUBLISH = "public, s-maxage=604800, stale-while-revalidate=604800";
const ONE_DAY = "public, s-maxage=86400, stale-while-revalidate=604800";
const DEADLINES = "public, s-maxage=600, stale-while-revalidate=86400";
const SITEMAP = "public, s-maxage=3600, stale-while-revalidate=86400";

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isCacheable(pathname: string): boolean {
  if (pathname === "/sitemap.xml" || pathname.startsWith("/sitemap-")) return true;
  return CACHEABLE_PREFIXES.some((prefix) => under(pathname, prefix));
}

export function storedCacheControl(pathname: string): string {
  if (pathname === "/sitemap.xml" || pathname.startsWith("/sitemap")) return SITEMAP;
  if (under(pathname, "/deadlines")) return DEADLINES;
  // Topic pages list deadlines; the conference index shows which calls are open.
  if (under(pathname, "/jel") || pathname === "/conferences" || pathname === "/conferences/") return ONE_DAY;
  return UNTIL_PUBLISH;
}

/** Cache key: full URL (filters and paging included) plus both publish ids. */
export function cacheKeyUrl(url: URL, publishId: string, dataVersion: string): string {
  const key = new URL(url.toString());
  key.searchParams.set("__pv", publishId);
  key.searchParams.set("__dv", dataVersion);
  key.hash = "";
  return key.toString();
}

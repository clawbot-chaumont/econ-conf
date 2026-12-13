import type { NextConfig } from "next";

// Content pages mostly render dynamically, but their underlying data is cached
// per filter tuple via `unstable_cache` / ISR. These rules put the *rendered
// page* in Vercel's CDN cache so repeated and bot-driven loads are answered at
// the edge without reaching the origin. Published conference editions barely
// change, so their s-maxage is long with a very long stale-while-revalidate
// window; new data is picked up via revalidateTag("conference-pages").
//
// `Vercel-CDN-Cache-Control` is edge-only: it overrides Next's `no-store` for
// the CDN without forcing browsers to cache, and is not forwarded downstream.
// Vercel keys the cache on the full URL, so each variant is cached separately.
// Pages whose rendered HTML is cached at the Vercel edge via
// Vercel-CDN-Cache-Control. That CDN cache is NOT purged by Next's
// revalidateTag/revalidatePath (those clear the Data Cache and ISR pages), so we
// also tag these responses with Vercel-Cache-Tag and call invalidateByTag() from
// /api/revalidate — otherwise a data refresh could serve stale edge HTML for up
// to s-maxage (1h). The tag value is shared with the revalidate route.
const EDGE_CACHE_TAG = "econwip-edge";

const EDGE_CACHE = "public, s-maxage=3600, stale-while-revalidate=604800";
const EDGE_CACHE_IMMUTABLE = "public, s-maxage=86400, stale-while-revalidate=604800";

const EDGE_CACHED_PATHS = [
  "/conferences",
  "/institutions",
  "/conference/:editionId",
  "/institution/:slug/:id",
  "/institution/:id",
  "/jel/:code",
  "/author/:slug",
  "/deadlines",
  "/deadlines/:slug",
];

// Series hubs and edition pages are the most-visited conference surfaces.
const EDGE_CACHED_EDITION_PATHS = ["/conferences/:series", "/conferences/:series/:year"];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Canonical URLs carry a trailing slash (`/conferences/`). Next 308-redirects
  // `/conferences` → `/conferences/`, so links, sitemaps and canonicals all
  // agree on one shape instead of splitting link equity across both.
  trailingSlash: true,
  turbopack: { root: process.cwd() },
  experimental: {
    // Static generation spawns one worker per CPU by default; with ~30 series
    // hubs + editions prerendering concurrently that saturates Supabase's
    // connection pool and trips `statement timeout`. Cap the workers so the
    // SSG prebuild stays within the pool.
    cpus: 2,
  },
  async redirects() {
    // The apex host must not compete with the canonical www origin: every
    // canonical tag, sitemap URL and OG URL is built on https://www.econwip.eu,
    // so a request to econwip.eu is sent to the same path on www (one hop,
    // query preserved). A legacy host (econwip.com) maps page-for-page too.
    const hosts = ["econwip.eu", "econwip.com", "www.econwip.com"];
    return hosts.map((host) => ({
      source: "/:path*",
      has: [{ type: "host" as const, value: host }],
      destination: "https://www.econwip.eu/:path*",
      permanent: true,
    }));
  },
  async rewrites() {
    // `generateSitemaps` does not emit a parent `/sitemap.xml` index, and a route
    // folder named `sitemap.xml` collides with the sitemap metadata convention.
    // Serve the index from a neutral path instead.
    return [{ source: "/sitemap.xml", destination: "/sitemap-index" }];
  },
  async headers() {
    return [
      ...EDGE_CACHED_PATHS.map((source) => ({
        source,
        headers: [
          { key: "Vercel-CDN-Cache-Control", value: EDGE_CACHE },
          { key: "Vercel-Cache-Tag", value: EDGE_CACHE_TAG },
        ],
      })),
      ...EDGE_CACHED_EDITION_PATHS.map((source) => ({
        source,
        headers: [
          { key: "Vercel-CDN-Cache-Control", value: EDGE_CACHE_IMMUTABLE },
          { key: "Vercel-Cache-Tag", value: EDGE_CACHE_TAG },
        ],
      })),
      {
        source: "/api/suggest",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=600, stale-while-revalidate=86400",
          },
        ],
      },
    ];
  },
};

export default nextConfig;

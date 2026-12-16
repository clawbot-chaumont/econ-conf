import type { NextConfig } from "next";

// Content pages mostly render dynamically, but their underlying data is cached
// per filter tuple via `unstable_cache` / ISR. These rules put the *rendered
// page* in Cloudflare's shared response cache (vinext Workers Response Store)
// so repeated and bot-driven loads are answered at the edge without reaching
// the origin. Published conference editions barely change, so their s-maxage is
// long with a very long stale-while-revalidate window; new data is picked up
// via revalidateTag("conference-pages"), which also purges the tagged edge
// entries through the Response Store cache adapter.
//
// `Cloudflare-CDN-Cache-Control` is the Cloudflare provider policy: the
// Response Store gateway consumes it for the shared cache policy while the
// response's browser policy stays untouched.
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
  // Canonical URLs carry a trailing slash (`/conferences/`). Pinned: canonical
  // tags, sitemap entries, internal links, router.push and client fetches all
  // use this exact shape so no request needs a trailing-slash 308.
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
    // Single canonical origin: https://econwip.eu. Every other hostname that
    // reaches the app (www.econwip.eu, legacy econwip.com) is permanently
    // redirected (HTTP 301) to the same path + query on the apex. Host-level
    // redirects also live in the Cloudflare zone Single Redirect Rule and in
    // worker-entry.ts, so CDN/server/Next all agree on the same 301.
    const hosts = ["www.econwip.eu", "econwip.com", "www.econwip.com"];
    return [
      ...hosts.map((host) => ({
        source: "/:path*",
        has: [{ type: "host" as const, value: host }],
        destination: "https://econwip.eu/:path*",
        statusCode: 301,
      })),
      // Old Next metadata-sitemap paths (`/sitemap/<id>.xml`) moved to
      // root-level children to obey the sitemaps.org directory scoping rule.
      {
        source: "/sitemap/:name.xml",
        destination: "/sitemap-:name.xml",
        statusCode: 301,
      },
    ];
  },
  async rewrites() {
    // The sitemap index and root-level children are served from neutral route
    // paths (a route folder named `sitemap.xml` and dot-suffixed folders collide
    // with Next's sitemap metadata convention).
    return [
      { source: "/sitemap.xml", destination: "/sitemap-index" },
      { source: "/sitemap-:name.xml", destination: "/sitemap-data/:name" },
    ];
  },
  async headers() {
    return [
      ...EDGE_CACHED_PATHS.map((source) => ({
        source,
        headers: [{ key: "Cloudflare-CDN-Cache-Control", value: EDGE_CACHE }],
      })),
      ...EDGE_CACHED_EDITION_PATHS.map((source) => ({
        source,
        headers: [{ key: "Cloudflare-CDN-Cache-Control", value: EDGE_CACHE_IMMUTABLE }],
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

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
    // The apex host must not compete with the canonical www origin: every
    // canonical tag, sitemap URL and OG URL is built on https://www.econwip.eu,
    // so a request to econwip.eu is sent to the same path on www (one hop,
    // query preserved). A legacy host (econwip.com) maps page-for-page too.
    // NOTE: this apex→www hop belongs in a zone-level Single Redirect Rule
    // (which runs before Workers and does not consume Worker requests). It is
    // intentionally left in code here; do not change zone settings from this
    // repository. Internal links/canonicals/fetches now target the canonical
    // https://www.econwip.eu + trailing-slash URL directly.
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

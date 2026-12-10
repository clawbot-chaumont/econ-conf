import type { NextConfig } from "next";

// Content pages read `searchParams`, so they render dynamically (no ISR
// `s-maxage`). Their data is already cached per filter tuple via
// `unstable_cache`, but the rendered HTML still reaches the origin on every
// request. These rules put the *rendered page* in Vercel's CDN cache with a
// short TTL plus a long stale-while-revalidate window, so repeated and
// bot-driven loads are answered at the edge. Vercel keys the cache on the full
// URL (including the query string), so each filter/pagination variant is cached
// separately and never served to a different view.
//
// `Vercel-CDN-Cache-Control` is edge-only: it overrides Next's `no-store` for
// the CDN without forcing browsers to cache, and is not forwarded downstream.
const EDGE_CACHE = "public, s-maxage=300, stale-while-revalidate=86400";

const EDGE_CACHED_PATHS = [
  "/conferences",
  "/institutions",
  "/conference/:editionId",
  "/institution/:id",
  "/jel/:code",
  "/author/:name",
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  turbopack: { root: process.cwd() },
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
        headers: [{ key: "Vercel-CDN-Cache-Control", value: EDGE_CACHE }],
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

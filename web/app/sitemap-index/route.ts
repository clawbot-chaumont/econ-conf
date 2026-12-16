import { buildSitemapIndex, SITEMAP_CACHE_CONTROL, SITEMAP_REVALIDATE_SECONDS } from "@/lib/sitemap";

/**
 * Sitemap INDEX served at `/sitemap.xml` (via the rewrite in next.config.ts).
 *
 * Lists only non-empty root-level child sitemaps (`/sitemap-<id>.xml`, or
 * `-1.xml`, `-2.xml`, ... when a child exceeds 50k URLs) with each child's
 * lastmod equal to the maximum lastmod of its URLs.
 *
 * A route folder literally named `sitemap.xml` collides with Next's sitemap
 * metadata convention, hence the neutral `sitemap-index` path + rewrite.
 */
export const revalidate = SITEMAP_REVALIDATE_SECONDS;

export async function GET() {
  const body = await buildSitemapIndex();
  return new Response(body, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": SITEMAP_CACHE_CONTROL,
    },
  });
}

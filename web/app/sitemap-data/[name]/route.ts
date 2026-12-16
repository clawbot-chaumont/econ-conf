import {
  renderChildSitemap,
  SITEMAP_CACHE_CONTROL,
  SITEMAP_REVALIDATE_SECONDS,
} from "@/lib/sitemap";

/**
 * Internal handler for the root-level child sitemaps. `next.config.ts`
 * rewrites `/sitemap-<id>.xml` (and split `-<n>.xml` chunks) to
 * `/sitemap-data/<id>` so the public URLs live at the root, satisfying the
 * sitemaps.org same-directory scoping rule.
 */
export const revalidate = SITEMAP_REVALIDATE_SECONDS;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  const { name } = await params;
  const body = await renderChildSitemap(name);
  if (body === null) {
    return new Response("Sitemap not found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(body, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": SITEMAP_CACHE_CONTROL,
    },
  });
}

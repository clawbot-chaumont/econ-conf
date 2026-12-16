/**
 * Pure XML helpers for the sitemap routes. Kept free of server/data imports so
 * the XML contract can be unit-tested directly (no Next runtime required).
 */

export const SITEMAP_NAMESPACE = "http://www.sitemaps.org/schemas/sitemap/0.9";
export const MAX_URLS_PER_SITEMAP = 50_000;

export type SitemapEntry = {
  loc: string;
  /** W3C Datetime (ISO 8601), already validated. Omit when unknown. */
  lastmod?: string | null;
};

export type SitemapChild = {
  loc: string;
  lastmod?: string | null;
};

/** Accept only real dates from data/build content — never "now". */
export function normalizeLastmod(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00Z` : trimmed);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

/** Maximum valid lastmod inside a set of entries (null when none carry one). */
export function maxLastmod(entries: { lastmod?: string | null }[]): string | null {
  let max: string | null = null;
  let maxMs = -Infinity;
  for (const entry of entries) {
    const value = normalizeLastmod(entry.lastmod);
    if (!value) continue;
    const ms = Date.parse(value);
    if (ms > maxMs) {
      maxMs = ms;
      max = value;
    }
  }
  return max;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function renderUrlset(entries: SitemapEntry[]): string {
  const rows = entries.map((entry) => {
    const lastmod = normalizeLastmod(entry.lastmod);
    return (
      `  <url><loc>${escapeXml(entry.loc)}</loc>` +
      `${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ""}` +
      `</url>`
    );
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="${SITEMAP_NAMESPACE}">\n` +
    `${rows.join("\n")}${rows.length ? "\n" : ""}` +
    `</urlset>\n`
  );
}

export function renderSitemapIndex(children: SitemapChild[]): string {
  const rows = children.map((child) => {
    const lastmod = normalizeLastmod(child.lastmod);
    return (
      `  <sitemap><loc>${escapeXml(child.loc)}</loc>` +
      `${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ""}` +
      `</sitemap>`
    );
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="${SITEMAP_NAMESPACE}">\n` +
    `${rows.join("\n")}${rows.length ? "\n" : ""}` +
    `</sitemapindex>\n`
  );
}

/** Split into <=50k-URL chunks (returns [] for an empty sitemap). */
export function splitSitemapEntries(entries: SitemapEntry[]): SitemapEntry[][] {
  const chunks: SitemapEntry[][] = [];
  for (let start = 0; start < entries.length; start += MAX_URLS_PER_SITEMAP) {
    chunks.push(entries.slice(start, start + MAX_URLS_PER_SITEMAP));
  }
  return chunks;
}

/** Root-level child filename; multi-chunk sitemaps become `-1.xml`, `-2.xml`. */
export function sitemapFilename(id: string, chunkIndex = 0, totalChunks = 1): string {
  return totalChunks > 1 ? `sitemap-${id}-${chunkIndex + 1}.xml` : `sitemap-${id}.xml`;
}

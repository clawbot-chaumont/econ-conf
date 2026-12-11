/**
 * URL slugs for the programmatic-SEO hubs. Slugs are deterministic and derived
 * from human names so URLs are stable, readable and keyword-bearing:
 *
 *   - JEL:   "/jel/e5-monetary-policy-and-central-bank-issues"  (code + name)
 *   - Series: "/conferences/weai"                              (short_name)
 *
 * The canonical lookup is always by the stable id (JEL code, series_id); slugs
 * are cosmetic. Parsing accepts a bare code/id too, so old URLs and hand-typed
 * links keep working (and are 308-redirected to the slug form).
 */

const STOPWORD_MAX = 60;

/** Lowercase, strip diacritics/punctuation, collapse to kebab-case. */
export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

/** `E5` + "Monetary Policy and Central Bank Issues" → "e5-monetary-policy-...". */
export function jelSlug(code: string, name?: string | null): string {
  const base = code.trim().toLowerCase();
  if (!name) return base;
  const suffix = slugify(name).slice(0, STOPWORD_MAX).replace(/[^a-z0-9]+$/g, "");
  return suffix ? `${base}-${suffix}` : base;
}

/** Extract the JEL code (first path segment, uppercased) from a slug or bare code. */
export function parseJelSlug(value: string): string {
  const first = decodeURIComponent(value).split("-")[0].trim();
  return first.toUpperCase();
}

/** Series hub slug: prefer the short acronym, then the full name. */
export function seriesSlug(shortName: string | null | undefined, name: string, seriesId: string): string {
  const source = (shortName?.trim() || name.trim() || seriesId).slice(0, 80);
  return slugify(source) || slugify(seriesId);
}

/** Parse the leading series token from a series slug (the whole path is the slug). */
export function parseSeriesSlug(value: string): string {
  return slugify(decodeURIComponent(value));
}

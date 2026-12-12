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

/**
 * Cut a slug at `maxLen` without splitting a word. A plain `slice` can land
 * mid-word ("…-fin-instit"), which reads as broken in a SERP; this only ever
 * ends on a complete `-`-delimited token. If the cut lands inside a word (the
 * char at `maxLen` is not a separator), that trailing partial token is dropped.
 * Falls back to the hard slice only when the first token already exceeds `maxLen`.
 */
export function truncateOnWordBoundary(slug: string, maxLen: number): string {
  if (slug.length <= maxLen) return slug;
  const cut = slug.slice(0, maxLen);
  const continuesWord = /[a-z0-9]/.test(slug.charAt(maxLen));
  const base = continuesWord ? cut.slice(0, cut.lastIndexOf("-")) : cut;
  const trimmed = base.replace(/[^a-z0-9]+$/g, "");
  return trimmed || cut.replace(/[^a-z0-9]+$/g, "");
}

/** `E5` + "Monetary Policy and Central Bank Issues" → "e5-monetary-policy-…". */
export function jelSlug(code: string, name?: string | null): string {
  const base = code.trim().toLowerCase();
  if (!name) return base;
  const suffix = truncateOnWordBoundary(slugify(name), STOPWORD_MAX);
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

/**
 * Truncate a human phrase to `maxLen` on a word boundary, without an ellipsis
 * (for titles/snippets where "…" would read badly). Never leaves a partial word.
 */
export function truncatePhrase(phrase: string, maxLen: number): string {
  const trimmed = phrase.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const cut = trimmed.slice(0, maxLen + 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > 0 ? cut.slice(0, lastSpace) : trimmed.slice(0, maxLen);
  return base.replace(/[\s,;:•|—-]+$/g, "").trim();
}

/**
 * Base URL slug for an institution (`/institution/<slug>`). Keyword-bearing and
 * truncated on a word boundary. A colliding base is disambiguated by
 * {@link assignSlugs} with the ROR-derived short id.
 */
export function institutionSlug(name: string): string {
  return truncateOnWordBoundary(slugify(name), 60);
}

/** Base URL slug for an author (`/author/<slug>`); see {@link institutionSlug}. */
export function authorSlug(name: string): string {
  return truncateOnWordBoundary(slugify(name), 60);
}

/** One entry in a collision-aware slug space. */
export type SlugEntry = { key: string; base: string; weight: number };

/**
 * Assign a unique URL slug to every entity in a namespace. Each entity's clean
 * `base` slug is kept by the highest-weight claimant (papers/appearances), so
 * the most important page gets the readable URL. Any remaining collision
 * (rare — a shared name, or a truncated base that collides) is suffixed with a
 * short, stable id so the slug stays unique without an ugly bare id URL.
 *
 * `shortId` must be deterministic per `key`; callers pass e.g. the ROR suffix
 * for institutions or a hash for authors.
 */
export function assignSlugs(
  entries: SlugEntry[],
  shortId: (key: string) => string,
): Map<string, string> {
  const byBase = new Map<string, SlugEntry[]>();
  for (const entry of entries) {
    const base = entry.base || slugify(entry.key);
    const list = byBase.get(base);
    if (list) list.push(entry);
    else byBase.set(base, [entry]);
  }
  const out = new Map<string, string>();
  for (const [base, group] of byBase) {
    if (group.length === 1) {
      out.set(group[0].key, base);
      continue;
    }
    // Winner keeps the clean slug; ties broken by key for determinism.
    const ordered = [...group].sort(
      (a, b) => b.weight - a.weight || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    out.set(ordered[0].key, base);
    const used = new Set<string>();
    for (const entry of ordered.slice(1)) {
      let candidate = `${base}-${shortId(entry.key)}`;
      let n = 2;
      while (used.has(candidate) || candidate === base) {
        candidate = `${base}-${shortId(entry.key)}-${n}`;
        n += 1;
      }
      used.add(candidate);
      out.set(entry.key, candidate);
    }
  }
  return out;
}

/**
 * Deterministic short stable id from an arbitrary key (e.g. an author's folded
 * raw name). FNV-1a 32-bit rendered base36 — short, URL-safe and collision-safe
 * enough for the handful of disambiguated slugs, with a per-entry fallback.
 */
export function shortHash(key: string, length = 5): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(length, "0").slice(-length);
}

/** Short stable id for an institution: the ROR suffix, else a hash of the id. */
export function institutionShortId(institutionId: string): string {
  const suffix = institutionId.replace(/^https?:\/\/ror\.org\//, "").replace(/^ror_/i, "").replace(/[^a-z0-9]/gi, "");
  return slugify(suffix).replace(/-/g, "") || shortHash(institutionId);
}

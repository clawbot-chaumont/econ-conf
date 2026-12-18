import "server-only";
import {
  getAllConferenceEditions,
  getAllInstitutions,
  getEditionPapersCounts,
  getJelBaseline,
} from "@/lib/data";
import { getInstitutionSlugMap } from "@/lib/entitySlugs";
import { getJelSlugIndex, getSeriesSlugIndex } from "@/lib/slugs";
import { unstable_cache } from "@/lib/unstableCache";
import {
  isEditionIndexable,
  isInstitutionIndexable,
  isJelIndexable,
} from "@/lib/seo";
import { getTable } from "@/lib/payloads";
import { assignSlugs, authorSlug, shortHash } from "@/lib/slug";
import { authorPath, canonicalUrl, conferenceEditionPath, institutionPath } from "@/lib/urls";
import {
  maxLastmod,
  normalizeLastmod,
  renderSitemapIndex,
  renderUrlset,
  sitemapFilename,
  splitSitemapEntries,
  type SitemapChild,
  type SitemapEntry,
} from "./sitemap-xml";

/**
 * Entity-split, root-level child sitemaps:
 *
 *   /sitemap-static.xml        public overview/landing pages only
 *   /sitemap-series.xml        standalone `/conferences/<slug>/` hub pages
 *   /sitemap-editions.xml      substantive `/conferences/<slug>/<year>/` pages
 *   /sitemap-institutions.xml  indexable `/institution/<slug>/` pages
 *   /sitemap-jel.xml           indexable `/jel/<code-slug>/` research hubs
 *   /sitemap-deadlines.xml     `/deadlines/<code-slug>/` field hubs
 *   /sitemap-authors.xml       `/author/<slug>/` author pages (ADR-040)
 *
 * Every URL is canonical (trailing slash, primary https://econwip.eu origin),
 * 200-OK and self-canonical; pages excluded here carry `noindex` or are
 * utility/query views.
 */
export const SITEMAP_IDS = [
  "static",
  "series",
  "editions",
  "institutions",
  "jel",
  "deadlines",
  "authors",
] as const;
export type SitemapId = (typeof SITEMAP_IDS)[number];

export const SITEMAP_REVALIDATE_SECONDS = 3600;
export const SITEMAP_CACHE_CONTROL =
  "public, s-maxage=3600, stale-while-revalidate=86400";

// Core public pages only. Forms/utility/auth/error/query pages (submit, search,
// newsletter signup, preferences, alerts, confirmed, unsubscribed) are omitted.
const STATIC_PATHS = [
  "/",
  "/conferences",
  "/institutions",
  "/jel",
  "/deadlines",
  "/methodology",
] as const;

function withLastmod(loc: string, value: string | null): SitemapEntry {
  const lastmod = normalizeLastmod(value);
  return lastmod ? { loc, lastmod } : { loc };
}

function sortByLoc(entries: SitemapEntry[]): SitemapEntry[] {
  return entries.sort((a, b) => a.loc.localeCompare(b.loc));
}

/**
 * Author page URLs (ADR-040). The static `all_authors` table holds every raw name
 * with its appearance count. Slugs are re-derived with the same collision-aware
 * `assignSlugs` call the seed uses (`web/scripts/d1_make_seed.py`), so each URL
 * matches the slug its author page resolves to. Empty slugs are skipped.
 */
async function getAuthorSitemapEntries(): Promise<SitemapEntry[]> {
  const rows =
    (await getTable<{ author_name_raw: string; appearances: number }[]>("all_authors")) ?? [];
  const named = rows.filter((row) => row.author_name_raw && row.author_name_raw.trim());
  const slugs = assignSlugs(
    named.map((row) => ({
      key: row.author_name_raw,
      base: authorSlug(row.author_name_raw),
      weight: Number(row.appearances) || 0,
    })),
    (raw) => shortHash(raw.toLowerCase().trim()),
  );
  const unique = new Set<string>();
  for (const slug of slugs.values()) {
    if (slug) unique.add(slug);
  }
  return sortByLoc([...unique].map((slug) => ({ loc: canonicalUrl(authorPath(slug)) })));
}

async function getSitemapEntriesUncached(id: SitemapId): Promise<SitemapEntry[]> {
  if (id === "static") {
    return STATIC_PATHS.map((path) => ({ loc: canonicalUrl(path) }));
  }

  if (id === "series") {
    const [series, editions] = await Promise.all([getSeriesSlugIndex(), getAllConferenceEditions()]);
    const maxBySeries = new Map<string, string | null>();
    for (const edition of editions) {
      const current = maxBySeries.get(edition.series_id) ?? null;
      maxBySeries.set(edition.series_id, maxLastmod([{ lastmod: current }, { lastmod: edition.last_updated }]));
    }
    return sortByLoc(
      series
        .filter((row) => maxBySeries.has(row.series_id))
        .map((row) =>
          withLastmod(canonicalUrl(`/conferences/${row.slug}`), maxBySeries.get(row.series_id) ?? null),
        ),
    );
  }

  if (id === "editions") {
    const [editions, slugs] = await Promise.all([getAllConferenceEditions(), getSeriesSlugIndex()]);
    const slugBySeries = new Map(slugs.map((row) => [row.series_id, row.slug]));
    const counts = await getEditionPapersCounts(editions.map((row) => row.edition_id));
    const papersByEdition = new Map(counts.map((row) => [row.edition_id, Number(row.papers ?? 0)]));
    return sortByLoc(
      editions
        .filter((row) => slugBySeries.has(row.series_id))
        .filter((row) =>
          isEditionIndexable({
            papers: papersByEdition.get(row.edition_id) ?? 0,
            startDate: row.start_date,
            cfpDeadline: row.cfp_deadline,
            cfpStatus: row.cfp_status,
            cfpVerifiedAt: row.cfp_verified_at,
          }),
        )
        .map((row) =>
          withLastmod(
            canonicalUrl(conferenceEditionPath(slugBySeries.get(row.series_id)!, row.year)),
            row.last_updated,
          ),
        ),
    );
  }

  if (id === "institutions") {
    const [institutions, slugById] = await Promise.all([getAllInstitutions(), getInstitutionSlugMap()]);
    return sortByLoc(
      institutions
        .filter((row) => isInstitutionIndexable(Number(row.papers), Number(row.editions)))
        .filter((row) => Boolean(slugById[row.institution_id]))
        .map((row) => ({ loc: canonicalUrl(institutionPath(slugById[row.institution_id]!)) })),
    );
  }

  if (id === "jel") {
    const [baseline, slugs] = await Promise.all([getJelBaseline(), getJelSlugIndex()]);
    const slugByCode = new Map(slugs.map((row) => [row.code, row.slug]));
    const codes = new Set<string>();
    for (const row of baseline) {
      if (row.level === "level1" && row.code && isJelIndexable(Number(row.papers))) codes.add(row.code);
      if (row.level === "level2" && row.level2 && isJelIndexable(Number(row.papers))) codes.add(row.level2);
    }
    return sortByLoc(
      [...codes]
        .filter((code) => slugByCode.has(code))
        .map((code) => ({ loc: canonicalUrl(`/jel/${slugByCode.get(code)}`) })),
    );
  }

  if (id === "authors") {
    return getAuthorSitemapEntries();
  }

  // deadlines — level-1 and level-2 JEL deadline hubs. These are the same slugs
  // the page resolves/self-canonicalises to and never redirect away.
  const jelSlugs = await getJelSlugIndex();
  return sortByLoc(
    jelSlugs
      .filter((row) => row.code.length <= 2)
      .map((row) => ({ loc: canonicalUrl(`/deadlines/${row.slug}`) })),
  );
}

const getSitemapEntriesCached = unstable_cache(
  getSitemapEntriesUncached,
  ["sitemap-entries"],
  { revalidate: SITEMAP_REVALIDATE_SECONDS, tags: ["conference-pages", "series-pages", "institutions", "jel"] },
);

export async function getSitemapEntries(id: SitemapId): Promise<SitemapEntry[]> {
  return getSitemapEntriesCached(id);
}

/** Parse `/sitemap-<id>[-<chunk>].xml` (or the internal route segment name). */
export function parseSitemapSegment(
  segment: string,
): { id: SitemapId; chunk: number | null } | null {
  const match = /^(static|series|editions|institutions|jel|deadlines|authors)(?:-(\d+))?$/.exec(segment);
  if (!match) return null;
  const chunk = match[2] ? Number.parseInt(match[2], 10) : null;
  if (chunk !== null && chunk < 1) return null;
  return { id: match[1] as SitemapId, chunk };
}

async function renderChildSitemapUncached(segment: string): Promise<string | null> {
  const parsed = parseSitemapSegment(segment);
  if (!parsed) return null;
  const entries = await getSitemapEntries(parsed.id);
  if (entries.length === 0) {
    return parsed.chunk === null || parsed.chunk === 1 ? renderUrlset([]) : null;
  }
  const chunks = splitSitemapEntries(entries);
  const index = parsed.chunk === null ? 0 : parsed.chunk - 1;
  const chunk = chunks[index];
  if (!chunk) return null;
  // A bare `/sitemap-<id>.xml` only exists for single-chunk sitemaps; when a
  // sitemap is split, its URLs live at `-1.xml`, `-2.xml`, ...
  if (parsed.chunk === null && chunks.length > 1) return null;
  return renderUrlset(chunk);
}

const renderChildSitemapCached = unstable_cache(
  renderChildSitemapUncached,
  ["sitemap-child-xml"],
  { revalidate: SITEMAP_REVALIDATE_SECONDS, tags: ["conference-pages", "series-pages", "institutions", "jel"] },
);

export async function renderChildSitemap(segment: string): Promise<string | null> {
  return renderChildSitemapCached(segment);
}

async function buildSitemapIndexUncached(): Promise<string> {
  const base = canonicalUrl("/").replace(/\/$/, "");
  const resolved = await Promise.all(
    SITEMAP_IDS.map(async (id) => ({ id, entries: await getSitemapEntries(id) })),
  );
  const children: SitemapChild[] = [];
  for (const { id, entries } of resolved) {
    if (entries.length === 0) continue;
    const chunks = splitSitemapEntries(entries);
    for (let i = 0; i < chunks.length; i += 1) {
      children.push({
        loc: `${base}/${sitemapFilename(id, i, chunks.length)}`,
        lastmod: maxLastmod(chunks[i]),
      });
    }
  }
  return renderSitemapIndex(children);
}

const buildSitemapIndexCached = unstable_cache(
  buildSitemapIndexUncached,
  ["sitemap-index-xml"],
  { revalidate: SITEMAP_REVALIDATE_SECONDS, tags: ["conference-pages", "series-pages", "institutions", "jel"] },
);

export async function buildSitemapIndex(): Promise<string> {
  return buildSitemapIndexCached();
}

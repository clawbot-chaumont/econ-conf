import "server-only";
import { cache } from "react";
import { unstable_cache } from "@/lib/unstableCache";
import { getAuthorPayloadBySlug, getTable } from "@/lib/payloads";
import { authorSlug, institutionShortId, institutionSlug } from "@/lib/slug";
import type { PaperSearchRow } from "@/lib/types";

/**
 * Collision-aware slug resolution for the single-segment entity URLs:
 *
 *   - institutions: `/institution/<slug>`   → institution_id
 *   - authors:      `/author/<slug>`         → raw name
 *
 * Slugs are computed ONCE in `lib/slug.ts` and persisted to
 * `entity_slug_author` / `entity_slug_institution` by
 * `scripts/backfill_entity_slugs.ts` (migration 0062). Everything here reads a
 * single indexed lookup — the old approach loaded the whole ~24k-author / ~2k-
 * institution index on every request to resolve a handful of rows, which is what
 * made every page slow. Programme rows now carry their slugs from the paper RPCs
 * (migration 0063), so page renders do no slug queries at all.
 */

export type InstitutionSlugEntry = { id: string; name: string; papers: number; slug: string };

/**
 * Full id → slug map, for the few surfaces that genuinely list every institution
 * (the sitemap and the institutions index). It is small (~2k rows) and persisted
 * in the Data Cache, so it is read at most once per revalidate window — never
 * rebuilt in JS per request.
 */
const institutionSlugMapData = unstable_cache(
  async (): Promise<Record<string, string>> => {
    const rows = (await getTable<{ institution_id: string; slug: string }[]>("slug_institution")) ?? [];
    const map: Record<string, string> = {};
    for (const row of rows) map[row.institution_id] = row.slug;
    return map;
  },
  ["institution-slug-map"],
  { revalidate: 86400, tags: ["institutions"] },
);

/** Every institution id → canonical slug (sitemap / institutions index). */
export const getInstitutionSlugMap = cache(institutionSlugMapData);

/**
 * Back-compat array view of {@link getInstitutionSlugMap} for the surfaces that
 * map `id → slug` from a list (deadlines, alerts, suggest, search, sitemap,
 * institutions index). It materialises the whole map into rows — avoid it in
 * hot render paths; prefer {@link getInstitutionSlugMap} or
 * {@link getInstitutionSlugIndexOf} for single-id lookups.
 */
export const getInstitutionSlugIndex = cache(async (): Promise<InstitutionSlugEntry[]> => {
  const map = await getInstitutionSlugMap();
  return Object.entries(map).map(([id, slug]) => ({ id, name: "", papers: 0, slug }));
});

/**
 * A `id → slug` lookup for the given ids, answered from the cached map without
 * materialising the whole index. Use this in page/render paths that resolve a
 * handful of institutions; it is a plain closure over the cached record.
 */
export const getInstitutionSlugIndexOf = cache(async (): Promise<(id: string) => string | undefined> => {
  const map = await getInstitutionSlugMap();
  return (id: string) => map[id];
});

/** Resolve an institution slug (or id/ror) to its entry from the static map. */
export const resolveInstitutionSlug = cache(
  async (slugOrId: string): Promise<InstitutionSlugEntry | null> => {
    const raw = decodeURIComponent(slugOrId);
    const map = await getInstitutionSlugMap();
    for (const [id, slug] of Object.entries(map)) {
      if (slug === raw) return { id, name: "", papers: 0, slug };
    }
    if (map[raw]) return { id: raw, name: "", papers: 0, slug: map[raw] };
    return null;
  },
);

/** Canonical slug for an institution id (deterministic fallback if unseen). */
export const institutionSlugForId = cache(async (id: string): Promise<string> => {
  const map = await getInstitutionSlugMap();
  return map[id] ?? `${institutionSlug(id)}-${institutionShortId(id)}`;
});

export type AuthorSlugEntry = { raw: string; key: string; appearances: number; slug: string };

/** Resolve an author slug to its raw name from the static author bucket. */
export const resolveAuthorSlug = cache(async (slug: string): Promise<AuthorSlugEntry | null> => {
  const raw = decodeURIComponent(slug);
  const entry = await getAuthorPayloadBySlug(raw);
  if (!entry) return null;
  return { raw: entry.raw, key: entry.raw.trim().toLowerCase(), appearances: entry.appearances.length, slug: entry.slug };
});

/**
 * Slug lookups for the rows of one paper list, serialisable to a client
 * component: author raw name → slug, institution id → slug. Both are already
 * embedded in the paper rows by the RPCs (migration 0063), so this is a pure
 * in-memory reshape — no database round-trip, no full-index build.
 */
export type ProgrammeSlugMaps = {
  institutions: Record<string, string>;
  authors: Record<string, string>;
};

export function buildProgrammeSlugs(papers: PaperSearchRow[]): ProgrammeSlugMaps {
  const institutions: Record<string, string> = {};
  const authors: Record<string, string> = {};
  for (const paper of papers) {
    for (const [id, slug] of Object.entries(paper.institution_slugs ?? {})) {
      institutions[id] = slug;
    }
    for (const author of paper.authors_detail ?? []) {
      const slug = author.slug ?? authorSlug(author.name);
      authors[author.name] = slug;
      for (const inst of author.institutions ?? []) {
        if (inst.slug) institutions[inst.id] = inst.slug;
      }
    }
    // Rows without authors_detail (the compact payload) still expose author
    // names; give them the deterministic base slug (the route 308s to canonical
    // only if a collision made it non-canonical, which is rare).
    if (!paper.authors_detail?.length && paper.authors) {
      for (const name of paper.authors.split(";").map((s) => s.trim()).filter(Boolean)) {
        authors[name] = authors[name] ?? authorSlug(name);
      }
    }
  }
  return { institutions, authors };
}

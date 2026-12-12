import "server-only";
import { cache } from "react";
import { getAllAuthors, getAllInstitutions } from "@/lib/data";
import {
  assignSlugs,
  authorSlug,
  institutionShortId,
  institutionSlug,
  shortHash,
} from "@/lib/slug";

/**
 * Collision-aware slug indexes for the single-segment entity URLs:
 *
 *   - institutions: `/institution/<slug>`   → institution_id
 *   - authors:      `/author/<slug>`         → raw name (ADR-024 occurrence)
 *
 * The slug is the readable, keyword-bearing key the page resolves by. When two
 * entities map to the same clean slug, the most prolific one keeps it and the
 * others get a short stable suffix (`…-<ror suffix>` / `…-<hash>`), so every URL
 * is unique without falling back to an opaque bare id.
 */

export type InstitutionSlugEntry = { id: string; name: string; papers: number; slug: string };

const institutionSlugIndexData = cache(async () => {
  const rows = await getAllInstitutions();
  const slugs = assignSlugs(
    rows.map((row) => ({
      key: row.institution_id,
      base: institutionSlug(row.canonical_name),
      weight: Number(row.papers) || 0,
    })),
    institutionShortId,
  );
  const byId = new Map<string, InstitutionSlugEntry>();
  const bySlug = new Map<string, InstitutionSlugEntry>();
  for (const row of rows) {
    const slug = slugs.get(row.institution_id) ?? institutionShortId(row.institution_id);
    const entry: InstitutionSlugEntry = {
      id: row.institution_id,
      name: row.canonical_name,
      papers: Number(row.papers) || 0,
      slug,
    };
    byId.set(entry.id, entry);
    bySlug.set(slug, entry);
  }
  return { byId, bySlug };
});

/** Every institution with its canonical single-segment slug. */
export const getInstitutionSlugIndex = cache(async (): Promise<InstitutionSlugEntry[]> => {
  const { byId } = await institutionSlugIndexData();
  return [...byId.values()];
});

/** Resolve an institution slug to its entry (id + canonical name). */
export const resolveInstitutionSlug = cache(
  async (slugOrId: string): Promise<InstitutionSlugEntry | null> => {
    const key = decodeURIComponent(slugOrId).toLowerCase();
    const { byId, bySlug } = await institutionSlugIndexData();
    return bySlug.get(key) ?? byId.get(slugOrId) ?? null;
  },
);

/** Canonical slug for an institution id (falls back to a hashed slug if unseen). */
export const institutionSlugForId = cache(async (id: string): Promise<string> => {
  const { byId } = await institutionSlugIndexData();
  return byId.get(id)?.slug ?? `${institutionSlug(id)}-${institutionShortId(id)}`;
});

export type AuthorSlugEntry = { raw: string; key: string; appearances: number; slug: string };

const authorSlugIndexData = cache(async () => {
  const rows = await getAllAuthors();
  const slugs = assignSlugs(
    rows.map((row) => ({
      key: row.author_name_raw,
      base: authorSlug(row.author_name_raw),
      weight: Number(row.appearances) || 0,
    })),
    (raw) => shortHash(raw.toLowerCase().trim()),
  );
  const bySlug = new Map<string, AuthorSlugEntry>();
  for (const row of rows) {
    const slug = slugs.get(row.author_name_raw);
    if (!slug) continue;
    bySlug.set(slug, {
      raw: row.author_name_raw,
      key: row.author_name_raw.toLowerCase().trim(),
      appearances: Number(row.appearances) || 0,
      slug,
    });
  }
  return bySlug;
});

/** Resolve an author slug to its raw name (single indexed lookup, no RPC). */
export const resolveAuthorSlug = cache(async (slug: string): Promise<AuthorSlugEntry | null> => {
  const key = decodeURIComponent(slug).toLowerCase();
  const bySlug = await authorSlugIndexData();
  return bySlug.get(key) ?? null;
});

/**
 * Slug lookups for the rows of one paper list, serialisable to a client
 * component: author raw name → slug, institution id → slug. Authors come from
 * the visible rows' `authors`/`authors_detail`; institutions from the shared
 * index. Both fall back to a computed base slug (which the page 308s to
 * canonical) for names not yet loaded.
 */
export type ProgrammeSlugMaps = {
  institutions: Record<string, string>;
  authors: Record<string, string>;
};

export async function buildProgrammeSlugs(
  papers: { authors?: string | null; authors_detail?: { name: string; institutions?: { id: string; name: string }[] | null }[] | null }[],
): Promise<ProgrammeSlugMaps> {
  const authorNames = new Set<string>();
  const institutionIds = new Set<string>();
  for (const paper of papers) {
    if (paper.authors) for (const name of paper.authors.split(";").map((s) => s.trim()).filter(Boolean)) authorNames.add(name);
    for (const author of paper.authors_detail ?? []) {
      authorNames.add(author.name);
      for (const inst of author.institutions ?? []) institutionIds.add(inst.id);
    }
  }
  const [authors, institutionEntries] = await Promise.all([
    authorSlugMap(authorNames),
    getInstitutionSlugIndex(),
  ]);
  const institutionById = new Map(institutionEntries.map((row) => [row.id, row.slug]));
  const institutions: Record<string, string> = {};
  for (const id of institutionIds) institutions[id] = institutionById.get(id) ?? id;
  return { institutions, authors };
}

/**
 * Raw name → canonical slug for the given author names, for serialising into a
 * client component so paper lists link with collision-aware slugs. Names that
 * are not (yet) in the index fall back to their computed base slug, which the
 * author page redirects to the canonical form.
 */
export async function authorSlugMap(names: Iterable<string>): Promise<Record<string, string>> {
  const bySlug = await authorSlugIndexData();
  const baseByName = new Map<string, string>();
  for (const entry of bySlug.values()) baseByName.set(entry.raw, entry.slug);
  // Secondary index by folded name so case/whitespace variants still resolve.
  const byKey = new Map<string, string>();
  for (const entry of bySlug.values()) byKey.set(entry.key, entry.slug);
  const out: Record<string, string> = {};
  for (const name of names) {
    const slug = baseByName.get(name) ?? byKey.get(name.toLowerCase().trim()) ?? authorSlug(name);
    out[name] = slug;
  }
  return out;
}

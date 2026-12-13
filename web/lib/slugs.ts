import "server-only";
import { cache } from "react";
import { getJelBaseline, getJelDescriptions, getSeriesIndex } from "@/lib/data";
import { createJelNamer } from "@/lib/jel";
import { jelSlug, parseJelSlug, seriesSlug } from "@/lib/slug";

/**
 * Slug ↔ id indexes built from the existing data caches. The canonical key is
 * always the stable id (series_id / JEL code); the slug is a cosmetic,
 * keyword-bearing form used in URLs. These let a route resolve a slug (or a
 * bare legacy id) back to the id whose page it should render.
 */

export type SeriesSlugRow = { series_id: string; name: string; short_name: string; slug: string };

/** Every series with its hub slug. */
export const getSeriesSlugIndex = cache(async (): Promise<SeriesSlugRow[]> => {
  const rows = await getSeriesIndex();
  return rows.map((row) => ({
    ...row,
    slug: seriesSlug(row.short_name, row.name, row.series_id),
  }));
});

/**
 * Series_id → canonical hub slug. Built once per request from the cached index
 * and shared, so callers that resolve many editions (home cards, edition links)
 * do not re-scan the slug index per lookup.
 */
export const getSeriesSlugById = cache(async (): Promise<Map<string, string>> => {
  const rows = await getSeriesSlugIndex();
  return new Map(rows.map((row) => [row.series_id, row.slug]));
});

/** Resolve a series slug (or a bare series_id) to the canonical series row. */
export const resolveSeriesSlug = cache(async (slugOrId: string): Promise<SeriesSlugRow | null> => {
  const key = decodeURIComponent(slugOrId).toLowerCase();
  const rows = await getSeriesSlugIndex();
  return (
    rows.find((row) => row.slug === key) ??
    rows.find((row) => row.series_id.toLowerCase() === key) ??
    null
  );
});

/**
 * JEL code → human name namer, shared by `getJelSlugIndex` and page renders so a
 * chip and the route it points to derive the same slug. Exposed as an async
 * lookup (not a sync helper) so every caller awaits the same cached index.
 */
export const getJelSlugNamer = cache(async (): Promise<(code: string) => string | null> => {
  const descriptions = await getJelDescriptions();
  return createJelNamer(descriptions);
});

export type JelSlugRow = { code: string; name: string | null; slug: string };

/** Build the canonical row (code, human name, slug) for a code. */
async function jelSlugRow(code: string): Promise<JelSlugRow> {
  const nameFor = await getJelSlugNamer();
  const name = nameFor(code);
  return { code, name, slug: jelSlug(code, name) };
}

/**
 * Every JEL code a slug can resolve to. The global baseline is the widest
 * source (every letter and every level-2 code with papers), but it is not the
 * taxonomy: a slug for a known taxonomy code that the baseline omits (e.g. C15)
 * must still resolve. Callers pass the code parsed from the request so it can be
 * validated against the description taxonomy.
 */
export const getJelSlugIndex = cache(async (): Promise<JelSlugRow[]> => {
  const [baseline, nameFor] = await Promise.all([getJelBaseline(), getJelSlugNamer()]);
  const seen = new Set<string>();
  const rows: JelSlugRow[] = [];
  for (const row of baseline) {
    const code = row.level === "level1" ? row.code : row.level === "level2" ? row.level2 : null;
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const name = nameFor(code);
    rows.push({ code, name, slug: jelSlug(code, name) });
  }
  return rows;
});

/**
 * Resolve a JEL slug (or a bare code) to the canonical row. Unknown slugs fall
 * back to the code in their leading token when the taxonomy knows that code, so
 * a live page whose code the baseline missed (papers but no baseline row) wins
 * over 404ing. Rendering still gates on live counts, so bogus slugs stay 404.
 */
export const resolveJelSlug = cache(async (slugOrCode: string): Promise<JelSlugRow | null> => {
  const key = decodeURIComponent(slugOrCode).toLowerCase();
  const rows = await getJelSlugIndex();
  const hit =
    rows.find((row) => row.slug === key) ??
    rows.find((row) => row.code.toLowerCase() === key);
  if (hit) return hit;

  const parsed = parseJelSlug(slugOrCode);
  if (!parsed) return null;
  // A bare level-2 code like "c1" must not stand in for the verbosely-named C1
  // slug; only an otherwise-unmatched code (e.g. "c15") is recovered here.
  if (parsed.length === 2 && key === parsed.toLowerCase()) return null;
  const nameFor = await getJelSlugNamer();
  return nameFor(parsed) ? jelSlugRow(parsed) : null;
});

import "server-only";
import { cache } from "react";
import { getJelBaseline, getJelDescriptions, getSeriesIndex } from "@/lib/data";
import { createJelNamer } from "@/lib/jel";
import { jelSlug, seriesSlug } from "@/lib/slug";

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

export type JelSlugRow = { code: string; name: string | null; slug: string };

/** Every level-1/level-2 JEL code with its slug and human name. */
export const getJelSlugIndex = cache(async (): Promise<JelSlugRow[]> => {
  const [baseline, descriptions] = await Promise.all([getJelBaseline(), getJelDescriptions()]);
  const nameFor = createJelNamer(descriptions);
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

/** Resolve a JEL slug (or a bare code) to the canonical row. */
export const resolveJelSlug = cache(async (slugOrCode: string): Promise<JelSlugRow | null> => {
  const key = decodeURIComponent(slugOrCode).toLowerCase();
  const rows = await getJelSlugIndex();
  return (
    rows.find((row) => row.slug === key) ??
    rows.find((row) => row.code.toLowerCase() === key) ??
    null
  );
});

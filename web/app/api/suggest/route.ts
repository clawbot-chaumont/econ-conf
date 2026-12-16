import { NextResponse } from "next/server";
import { repository } from "@/lib/repository";
import { createJelNamer } from "@/lib/jel";
import { getAllConferenceEditions, getJelDescriptions } from "@/lib/data";
import { getSeriesSlugIndex } from "@/lib/slugs";
import { authorSlug, jelSlug } from "@/lib/slug";
import { getInstitutionSlugIndexOf } from "@/lib/entitySlugs";
import { authorPath, conferenceEditionPath, institutionPath } from "@/lib/urls";
import type { Suggestion } from "@/lib/types";

// Keep the handler cacheable so the CDN (and Next's relative revalidation) can
// answer repeated identical queries without reaching Supabase. Dropping
// `force-dynamic` lets the response-level Cache-Control below take effect; the
// query string is part of the cache key, so each distinct search is cached
// separately.
export const revalidate = 600;

// Autocomplete is read-only and deterministic per query; let the CDN answer
// repeated identical requests so they never reach Supabase (logging/egress).
const SUGGEST_CACHE = "public, s-maxage=600, stale-while-revalidate=86400";

type Mode = "all" | "jel" | "institution" | "conference" | "author";

type EntityRow = {
  entity_type: "conference" | "institution" | "jel" | "author";
  entity_id: string;
  label: string;
  sublabel: string;
  aliases?: string[] | null;
};

const MODE_TYPES: Record<Exclude<Mode, "all">, EntityRow["entity_type"][]> = {
  jel: ["jel"],
  institution: ["institution"],
  conference: ["conference"],
  author: ["author"],
};

function displayLabel(row: EntityRow): string {
  if (row.entity_type === "author") {
    // Author keys are stored lowercased; capitalise the first letter of each word
    // without touching the rest so diacritics survive (e.g. "schönenberger").
    return row.label.replace(/(^|[\s'\-.])(\p{L})/gu, (_, lead: string, ch: string) => lead + ch.toUpperCase());
  }
  return row.label;
}

/**
 * Conference mv labels are "<series name> <year>", optionally repeated when the
 * stored name also ends with the year. Split the year off so the UI can render
 * the series name as the label and the year as the sublabel, regardless of
 * whether the stored name still carries it.
 */
function conferenceParts(label: string): { label: string; year?: number } {
  const match = label.match(/^(.*?)\s+(\d{4})(?:\s+\2)?$/);
  if (!match) return { label };
  return { label: match[1].trim(), year: Number(match[2]) };
}

function hrefFor(
  row: EntityRow,
  slugById: (id: string) => string | undefined,
  editionHrefById: Map<string, string>,
  nameFor: (code: string) => string | null,
): string {
  if (row.entity_type === "conference")
    return editionHrefById.get(row.entity_id) ?? `/conferences/${row.entity_id}/`;
  if (row.entity_type === "institution")
    return institutionPath(slugById(row.entity_id) ?? row.entity_id);
  if (row.entity_type === "jel")
    return `/jel/${jelSlug(row.entity_id, nameFor(row.entity_id))}/`;
  // Author: readable slug; the page resolves it back to one raw name.
  return authorPath(authorSlug(displayLabel(row)));
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const mode = (url.searchParams.get("mode") ?? "all") as Mode;

  if (q.length < 2) {
    return NextResponse.json(
      { suggestions: [] as Suggestion[] },
      { headers: { "Cache-Control": SUGGEST_CACHE } },
    );
  }

  const allowed = mode === "all" ? null : new Set(MODE_TYPES[mode] ?? []);
  const limit = Math.min(12, Math.max(4, Number(url.searchParams.get("limit") ?? 8) || 8));

  // Newsletter picker: follow a conference series, not one edition. Match the
  // series index directly so the suggestion id is the series_id and the label is
  // the full conference name (no year, no acronym).
  if (mode === "conference") {
    const series = await getSeriesSlugIndex();
    const lower = q.toLowerCase();
    const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wordStart = new RegExp(`(^|[\\s\\-'(&])${escaped}`);
    const tokens = lower.split(/\s+/).filter(Boolean);
    const ranked = series
      .map((row) => {
        const name = row.name.toLowerCase();
        const short = row.short_name.toLowerCase();
        const id = row.series_id.toLowerCase();
        let rank = 0;
        if (name === lower || short === lower || id === lower) rank = 6;
        else if (short.startsWith(lower) || name.startsWith(lower) || id.startsWith(lower)) rank = 5;
        else if (wordStart.test(name) || wordStart.test(short)) rank = 4;
        else if (name.includes(lower) || short.includes(lower) || id.includes(lower)) rank = 2;
        else if (tokens.length && tokens.every((token) => name.includes(token) || short.includes(token))) rank = 3;
        return rank > 0 ? { row, rank } : null;
      })
      .filter((entry): entry is { row: (typeof series)[number]; rank: number } => entry !== null)
      .sort((a, b) => b.rank - a.rank || a.row.name.localeCompare(b.row.name))
      .slice(0, limit);
    const suggestions: Suggestion[] = ranked.map(({ row }) => ({
      type: "conference",
      id: row.series_id,
      label: row.name,
      sublabel: "Conference",
      href: `/conferences/${row.slug}/`,
    }));
    return NextResponse.json({ suggestions }, { headers: { "Cache-Control": SUGGEST_CACHE } });
  }

  const wantsInstitutions = mode === "all" || mode === "institution";
  const lower = q.toLowerCase();

  const [entitiesResult, aliasResult] = await Promise.all([
    repository().rpc("search_entities", { p_q: q, p_limit: 100 }),
    // The entity RPC caps and scores by name similarity, which can push strong
    // alias matches (e.g. "MIT") out. Pull institution name/alias hits directly.
    wantsInstitutions
      ? repository()
          .rpc<{ entity_id: string; label: string; sublabel: string; aliases: string[] }[]>(
            "search_institutions",
            { p_q: q, p_limit: 60 },
          )
          .then((res) =>
            (res.data ?? []).map(
              (row): EntityRow => ({ entity_type: "institution", ...row }),
            ),
          )
      : Promise.resolve([] as EntityRow[]),
  ]);

  if (entitiesResult.error) {
    console.error("search_entities failed", entitiesResult.error.message);
    return NextResponse.json(
      { suggestions: [] as Suggestion[], error: "search unavailable" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  const merged = new Map<string, EntityRow>();
  for (const row of [
    ...((entitiesResult.data ?? []) as EntityRow[]),
    ...aliasResult,
  ]) {
    const key = `${row.entity_type}:${row.entity_id}`;
    if (!merged.has(key)) merged.set(key, row);
    else if (row.entity_type === "institution") merged.set(key, { ...merged.get(key)!, aliases: row.aliases });
  }

  const wordStart = new RegExp(`(^|[\\s\\-'(&])${lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

  // Keep substring hits but score them: word-boundary and prefix matches first,
  // mid-word incidental hits (e.g. "NBER" inside "Tinbergen") last.
  const ranked = ([...merged.values()] as EntityRow[])
    .filter((row) => !allowed || allowed.has(row.entity_type))
    .filter((row) => row.entity_type !== "jel")
    .map((row) => {
      const label = row.label.toLowerCase();
      const isNamed = row.entity_type === "institution" || row.entity_type === "conference";
      if (!isNamed) return { row, rank: allowed ? 1 : 0, keep: true };
      // Institutions may match through an alias (e.g. "LSE"), which should rank
      // just below a direct name match.
      const aliases = row.entity_type === "institution" ? (row.aliases ?? []).map((alias) => alias.toLowerCase()) : [];
      let aliasRank = 0;
      for (const alias of aliases) {
        if (alias === lower) aliasRank = Math.max(aliasRank, 4);
        else if (alias.startsWith(lower)) aliasRank = Math.max(aliasRank, 3);
        else if (wordStart.test(alias)) aliasRank = Math.max(aliasRank, 2);
        else if (alias.includes(lower)) aliasRank = Math.max(aliasRank, 1);
      }
      // Named entities must match at a word boundary, not mid-word, so "lse"
      // does not surface "…styrelsen" or "NBER" surface "Tinbergen"; alias hits
      // (e.g. "MIT") compete but never outrank a direct name prefix.
      if (label.startsWith(lower)) return { row, rank: 5, keep: true };
      if (wordStart.test(label)) return { row, rank: 4.5, keep: true };
      if (aliasRank > 0) return { row, rank: aliasRank, keep: true };
      return { row, rank: -1, keep: false };
    })
    .filter((entry) => entry.keep)
    .sort((a, b) => b.rank - a.rank);

  // Drop weak mid-substring alias hits (rank 1) when stronger matches exist,
  // so "mit" shows MIT rather than every "…smith…" alias.
  const hasStrong = ranked.some((entry) => entry.rank >= 2);
  const rows = ranked.filter((entry) => !(hasStrong && entry.rank < 2)).map((entry) => entry.row);

  const seen = new Set<string>();
  const suggestions: Suggestion[] = [];
  const [slugById, seriesSlugs, editions, descriptions] = await Promise.all([
    getInstitutionSlugIndexOf(),
    getSeriesSlugIndex(),
    getAllConferenceEditions(),
    getJelDescriptions(),
  ]);
  const slugBySeries = new Map(seriesSlugs.map((row) => [row.series_id, row.slug]));
  const editionHrefById = new Map(
    editions.map((row) => {
      const slug = slugBySeries.get(row.series_id);
      return [
        row.edition_id,
        slug
          ? conferenceEditionPath(slug, row.year)
          : `/conferences/${row.series_id}/${row.year}/`,
      ];
    }),
  );
  const nameFor = createJelNamer(descriptions);
  for (const row of rows) {
    const key = `${row.entity_type}:${row.entity_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const conference = row.entity_type === "conference" ? conferenceParts(row.label) : null;
    suggestions.push({
      type: row.entity_type,
      id: row.entity_id,
      label: conference ? conference.label : displayLabel(row),
      sublabel: row.entity_type === "conference" ? "Conference" : row.sublabel,
      href: hrefFor(row, slugById, editionHrefById, nameFor),
      ...(conference?.year ? { year: conference.year } : {}),
    });
    if (suggestions.length >= limit) break;
  }

  // JEL suggestions: level 1 (letter) and level 2 (letter+digit) only. Level-3
  // sub-sub codes are reached by drilling from a level-2 page, not search.
  if (mode === "all" || mode === "jel") {
    const codes = new Set<string>();
    for (const row of descriptions) {
      const code = row.code.toUpperCase();
      if (/^[A-Z]\d{2}$/.test(code)) {
        codes.add(code.slice(0, 1));
        codes.add(code.slice(0, 2));
      }
    }
    const jelHits = [...codes]
      .map((code) => {
        const name = nameFor(code) ?? "";
        const haystack = `${code} ${name}`.toLowerCase();
        if (!haystack.includes(lower)) return null;
        const rank = code.toLowerCase() === lower ? 3 : code.toLowerCase().startsWith(lower) ? 2 : name.toLowerCase().startsWith(lower) ? 1 : 0.5;
        return { code, name, rank };
      })
      .filter((hit): hit is { code: string; name: string; rank: number } => hit !== null)
      .sort((a, b) => b.rank - a.rank || a.code.length - b.code.length || a.code.localeCompare(b.code));

    const existing = new Set(suggestions.map((s) => `${s.type}:${s.id}`));
    const jelSuggestions: Suggestion[] = [];
    for (const hit of jelHits) {
      const key = `jel:${hit.code}`;
      if (existing.has(key)) continue;
      existing.add(key);
      jelSuggestions.push({
        type: "jel",
        id: hit.code,
        label: hit.name ? `${hit.code} · ${hit.name}` : hit.code,
        sublabel: hit.code.length === 1 ? "JEL field" : "JEL sub-field",
        href: `/jel/${jelSlug(hit.code, hit.name || null)}/`,
      });
      if (jelSuggestions.length >= limit) break;
    }
    // JEL matches are the most specific intent here, so put them first.
    suggestions.unshift(...jelSuggestions);
    suggestions.splice(limit);
  }

  return NextResponse.json({ suggestions }, { headers: { "Cache-Control": SUGGEST_CACHE } });
}

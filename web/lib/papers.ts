import "server-only";
import { unstable_cache } from "next/cache";
import { supabase } from "@/lib/supabase";
import {
  getInstitutionPapers,
  getJelPapers,
  getJelDescriptions,
  getConferencePapersFiltered,
} from "@/lib/data";
import { isJelCode, normalizeJel, createJelNamer } from "@/lib/jel";
import type { PaperScope, PaperScopeParams } from "@/lib/paperScope";
import type { PaperSearchRow } from "@/lib/types";

/**
 * Shared paper-row loader for the ProgrammeSheet toolbar (Apply/Reset). The page
 * and the `/api/papers` loader route both read the same `unstable_cache` entries,
 * so a load resolves from the persisted cache and always covers the full corpus
 * (not just the current page). The page passes the unfiltered rows to the client
 * so the first Apply/Reset needs no extra query.
 */

const PAGE_SIZE = 40;
const NAME_SECONDS = 86400;

const institutionName = unstable_cache(
  async (id: string): Promise<string | null> => {
    const { data } = await supabase()
      .from("institution")
      .select("canonical_name")
      .eq("institution_id", id)
      .maybeSingle();
    return (data as { canonical_name?: string } | null)?.canonical_name ?? null;
  },
  ["papers-institution-name"],
  { revalidate: NAME_SECONDS, tags: ["institutions"] },
);

const jelDescription = unstable_cache(
  async (code: string): Promise<string | null> => {
    // Leaf rows carry every ancestor's name, so the namer resolves "J", "J2", …
    const rows = await getJelDescriptions();
    return createJelNamer(rows)(code);
  },
  ["papers-jel-description"],
  { revalidate: NAME_SECONDS, tags: ["jel-descriptions"] },
);

/**
 * Fetch every matching row: probe the total with one page, then re-request at
 * that width so filtering runs over the full corpus rather than the first page.
 * Both calls hit `unstable_cache`, so this is two cheap reads, not two queries.
 */
async function loadAll(
  fetchPage: (offset: number, limit: number) => Promise<PaperSearchRow[]>,
): Promise<PaperSearchRow[]> {
  const first = await fetchPage(0, PAGE_SIZE);
  const total = first.length ? Number(first[0].total) : 0;
  return total > PAGE_SIZE ? fetchPage(0, total) : first;
}

export type PaperRowsPayload = { title: string; papers: PaperSearchRow[] };

/** Title + full rows for one scope and filter tuple. */
export async function loadPapers(scope: PaperScope, params: PaperScopeParams): Promise<PaperRowsPayload> {
  if (scope.kind === "institution") {
    const jel = params.jel && /^[A-Za-z]$/.test(params.jel) ? params.jel.toUpperCase() : null;
    const series = params.series?.trim() || null;
    const q = params.q?.trim() || null;
    const [papers, title] = await Promise.all([
      loadAll((offset, limit) => getInstitutionPapers(scope.id, jel, series, q, offset, limit)),
      institutionName(scope.id),
    ]);
    return { title: title ?? "Institution", papers };
  }

  if (scope.kind === "conference") {
    const institution = params.institution?.trim() || null;
    const jel = params.jel?.trim() || null;
    const q = params.q?.trim() || null;
    // The whole edition (filtered) is loaded by the data layer, so no page
    // probe is needed here; one call returns every matching row.
    const papers = await getConferencePapersFiltered(scope.editionId, institution, jel, q);
    return { title: "Papers", papers };
  }

  const code = normalizeJel(scope.code);
  if (!isJelCode(code)) return { title: "Papers", papers: [] };
  const conference = params.conference?.trim() || null;
  const institution = params.institution?.trim() || null;
  const q = params.q?.trim() || null;
  const [papers, description] = await Promise.all([
    loadAll((offset, limit) => getJelPapers(code, conference, institution, q, offset, limit)),
    jelDescription(code),
  ]);
  return { title: description ? `${code} · ${description}` : code, papers };
}

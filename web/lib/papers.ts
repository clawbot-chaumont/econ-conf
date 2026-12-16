import "server-only";
import { unstable_cache } from "@/lib/unstableCache";
import { repository } from "@/lib/repository";
import {
  getInstitutionPapers,
  getJelPapers,
  getJelDescriptions,
  getConferencePapersFiltered,
  getConferencePapersPage,
} from "@/lib/data";
import { isJelCode, normalizeJel, createJelNamer } from "@/lib/jel";
import type { PaperScope, PaperScopeParams } from "@/lib/paperScope";
import { PAPERS_PAGE_SIZE } from "@/lib/paperScope";
import type { PaperSearchRow } from "@/lib/types";

/**
 * Shared paper-row loader for the ProgrammeSheet toolbar (Apply/Reset). The page
 * and the `/api/papers` loader route both read the same `unstable_cache` entries,
 * so a load resolves from the persisted cache and always covers the full corpus
 * (not just the current page). The page passes the unfiltered rows to the client
 * so the first Apply/Reset needs no extra query.
 */

const PAGE_SIZE = PAPERS_PAGE_SIZE;
const BATCH_CHUNK = 500;
const NAME_SECONDS = 86400;

const institutionName = unstable_cache(
  async (id: string): Promise<string | null> => {
    const row = await repository().getInstitutionBasic(id);
    return row?.canonical_name ?? null;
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
 * Both calls resolve from `unstable_cache`, so the probe is a cache hit, not a
 * second database round-trip; the wide read is the only cold query.
 */
async function loadAll(
  fetchPage: (offset: number, limit: number) => Promise<PaperSearchRow[]>,
): Promise<PaperSearchRow[]> {
  const first = await fetchPage(0, PAGE_SIZE);
  const total = first.length ? Number(first[0].total) : 0;
  if (total <= PAGE_SIZE) return first;
  const rows = [...first];
  for (let offset = PAGE_SIZE; offset < total; offset += BATCH_CHUNK) {
    const page = await fetchPage(offset, BATCH_CHUNK);
    if (!page.length) break;
    rows.push(...page);
  }
  return rows.slice(0, Math.max(total, rows.length));
}

export type PaperRowsPayload = { title: string; papers: PaperSearchRow[] };

/** One server-paginated page of rows plus the full match count. */
export type PaperPagePayload = { title: string; papers: PaperSearchRow[]; total: number };

/** Rows per page for the programme listing; re-exported from the shared contract. */
export { PAPERS_PAGE_SIZE };
/** Hard cap so a caller cannot request an unbounded slice. */
const MAX_PAGE_LIMIT = 200;

/**
 * Load exactly one page (`offset`,`limit`) of a scope's filtered rows plus the
 * total match count. Unlike {@link loadPapers}, the payload is O(limit) — the
 * transfer, parse, and render cost of a programme page no longer scale with the
 * edition's paper count (AEA has ~2.2k rows). The underlying reads are cached
 * per (scope, filter, offset) so subsequent pages are cheap.
 */
export async function loadPapersPage(
  scope: PaperScope,
  params: PaperScopeParams,
  offset: number,
  limit: number,
): Promise<PaperPagePayload> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(limit)));

  if (scope.kind === "institution") {
    const jel = params.jel && /^[A-Za-z]$/.test(params.jel) ? params.jel.toUpperCase() : null;
    const series = params.series?.trim() || null;
    const q = params.q?.trim() || null;
    const [page, name] = await Promise.all([
      getInstitutionPapers(scope.id, jel, series, q, safeOffset, safeLimit),
      institutionName(scope.id),
    ]);
    const total = page.length ? Number(page[0].total) : 0;
    return { title: name ?? "Institution", papers: page, total };
  }

  if (scope.kind === "conference") {
    const institution = params.institution?.trim() || null;
    const jel = params.jel?.trim() || null;
    const q = params.q?.trim() || null;
    const page = await getConferencePapersPage(scope.editionId, institution, jel, q, safeOffset, safeLimit);
    return { title: "Papers", papers: page.papers, total: page.total };
  }

  const code = normalizeJel(scope.code);
  if (!isJelCode(code)) return { title: "Papers", papers: [], total: 0 };
  const conference = params.conference?.trim() || null;
  const institution = params.institution?.trim() || null;
  const q = params.q?.trim() || null;
  const [page, description] = await Promise.all([
    getJelPapers(code, conference, institution, q, safeOffset, safeLimit),
    jelDescription(code),
  ]);
  const total = page.length ? Number(page[0].total) : 0;
  return { title: description ? `${code} · ${description}` : code, papers: page, total };
}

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

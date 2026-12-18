import { cache } from "react";
import { unstable_cache } from "@/lib/unstableCache";
import { repository } from "@/lib/repository";
import { rpcRowsOrThrow } from "@/lib/db";
import type {
  ConferencePageData,
  ConferenceWrapped,
  InstitutionPageBundle,
  InstitutionPageData,
  InstitutionOption,
  InstitutionSeriesCount,
  JelBaselineRow,
  JelOption,
  PaperSearchRow,
  PaperAuthorInstitutions,
  DeadlineRow,
  SeriesHubData,
  SeriesAggregates,
  ConferenceByJelRow,
  JelConferenceRow,
  JelInstitutionRow,
  InstitutionRelations,
  CommonPresenterConferenceRow,
} from "@/lib/types";
import { createJelNamer } from "@/lib/jel";
import { buildPapersFacets, EMPTY_PAPER_FACETS, PAPERS_PAGE_SIZE, type PapersFacets } from "@/lib/paperScope";

const REVALIDATE_SECONDS = 600;

/**
 * Published programmes are immutable once an edition is over; only in-flight
 * editions change. Keep the per-tuple data cache warm far longer and rely on
 * on-demand `revalidateTag("conference-pages")` when the pipeline writes new
 * data, instead of re-reading Supabase every 10 minutes.
 */
const LONG_REVALIDATE_SECONDS = 60 * 60 * 24 * 7;

/**
 * Max concurrent DB reads a single request may fan out. The origin is a
 * single-vCPU Postgres; letting a large edition open dozens of parallel batch
 * reads at once pins the pool and starves every other request (the cascade that
 * produces upstream 522s). Batching is sequential-ish instead: fast enough for a
 * cold cache, bounded enough that one render cannot saturate the database.
 */
const DB_FANOUT = 3;

/** Map over `items` running at most `limit` async calls at a time, preserving order. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);
  return results;
}

/** Fill `country` on top_institutions from mv_institution_summary when the
 * deployed get_conference_page predates migration 0046. Mutates and returns. */
async function fillTopInstitutionCountries(page: ConferencePageData): Promise<ConferencePageData> {
  const missing = page.top_institutions?.some((row) => row.country === undefined);
  if (missing && page.top_institutions.length) {
    const countries = await institutionCountries(page.top_institutions.map((row) => row.institution_id));
    page.top_institutions = page.top_institutions.map((row) => ({
      ...row,
      country: row.country ?? countries.get(row.institution_id) ?? null,
    }));
  }
  return page;
}

const conferencePageData = unstable_cache(
  async (editionId: string): Promise<ConferencePageData | null> => {
    const { data, error } = await repository().rpc<ConferencePageData>("get_conference_page", {
      p_edition_id: editionId,
    }, { timeout: "heavy" });
    if (error) {
      throw new Error(`get_conference_page failed (${error.code ?? "no code"}): ${error.message}`);
    }
    const page = (data as ConferencePageData | null) ?? null;
    if (!page) return null;
    return fillTopInstitutionCountries(page);
  },
  ["conference-page"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);

/**
 * Request-scoped cached data access. `generateMetadata` and the page render in
 * the same request, so these wrappers prevent the same RPC from running twice.
 */
export const getConferencePage = cache(conferencePageData);

/**
 * Everything the edition page renders, in ONE round-trip: page + similar
 * conferences + per-edition paper counts + share-card (wrapped) metadata.
 * The consolidated `get_conference_edition` RPC calls the same STABLE
 * functions server-side, removing the four sequential PostgREST awaits that
 * used to dominate TTFB.
 */
export type ConferenceEditionBundle = {
  page: ConferencePageData;
  similar: import("@/lib/types").SimilarConferenceRow[];
  editionCounts: { edition_id: string; papers: number }[];
  wrapped: ConferenceWrapped | null;
};

const conferenceEditionBundleData = unstable_cache(
  async (editionId: string): Promise<ConferenceEditionBundle | null> => {
    const { data, error } = await repository().rpc<ConferencePageData & {
      similar?: ConferenceEditionBundle["similar"];
      edition_counts?: ConferenceEditionBundle["editionCounts"];
      wrapped?: ConferenceWrapped | null;
    }>("get_conference_edition", {
      p_edition_id: editionId,
    }, { timeout: "heavy" });
    if (error) {
      // Fallback: the consolidated RPC may not be deployed yet. Degrade to the
      // page-only read (country fill included) so the page still renders.
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
        const page = await getConferencePage(editionId);
        return page ? { page, similar: [], editionCounts: [], wrapped: null } : null;
      }
      throw new Error(`get_conference_edition failed (${error.code ?? "no code"}): ${error.message}`);
    }
    if (!data) return null;
    const bundle = data as ConferencePageData & {
      similar?: ConferenceEditionBundle["similar"];
      edition_counts?: ConferenceEditionBundle["editionCounts"];
      wrapped?: ConferenceWrapped | null;
    };
    await fillTopInstitutionCountries(bundle);
    return {
      page: bundle,
      similar: bundle.similar ?? [],
      editionCounts: bundle.edition_counts ?? [],
      wrapped: bundle.wrapped ?? null,
    };
  },
  ["conference-edition-bundle"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferenceEdition = cache(conferenceEditionBundleData);

/**
 * Per-country paper counts for one edition (ROR-matched institutions), used by
 * the "Top presenting countries" bubble chart. Reads the materialised
 * country_breakdown directly so the edition page doesn't depend on the
 * stripped `openness` object from get_conference_page.
 */
const editionCountryBreakdownData = unstable_cache(
  async (editionId: string): Promise<{ country: string; papers: number }[]> => {
    const rows = await repository().getConferenceOpenness([editionId]);
    const breakdown = rows[0]?.country_breakdown ?? [];
    return breakdown
      .map((row) => ({ country: row.country, papers: Number(row.papers) }))
      .filter((row) => row.country && Number.isFinite(row.papers));
  },
  ["edition-country-breakdown"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getEditionCountryBreakdown = cache(editionCountryBreakdownData);

export const getInstitutionPage = cache(
  async (id: string): Promise<InstitutionPageData | null> => {
    const { data, error } = await repository().rpc<InstitutionPageData>("get_institution_page", { p_id: id }, { timeout: "heavy" });
    if (error) throw new Error(`get_institution_page failed (${error.code ?? "no code"}): ${error.message}`);
    return data ?? null;
  },
);

/**
 * Closest peer institutions (similar paper volume + JEL topic mix),
 * co-affiliated institutions (an author affiliated with both) and co-authoring
 * institutions (different authors of the same paper).
 * Optional enhancement: degrades to empty lists when the RPC is unavailable.
 */
const institutionRelationsData = unstable_cache(
  async (id: string): Promise<InstitutionRelations> => {
    const empty: InstitutionRelations = { peers: [], coaffiliation: [], coauthoring: [] };
    const { data, error } = await repository().rpc<InstitutionRelations>(
      "get_institution_relations",
      { p_id: id },
      { timeout: "heavy" },
    );
    if (error) {
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) return empty;
      console.error("institution relations failed", error.message);
      return empty;
    }
    const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
    return {
      peers: list(data?.peers),
      coaffiliation: list(data?.coaffiliation),
      coauthoring: list(data?.coauthoring),
    };
  },
  // v2: the cached payload gained `coaffiliation`; a stale v1 entry from a
  // previous deployment would lack the key and crash the page spread.
  ["institution-relations-v2"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);
export const getInstitutionRelations = cache(institutionRelationsData);

/** Other conference editions (other series) sharing presenters with an edition. */
const editionCommonPresentersData = unstable_cache(
  async (editionId: string): Promise<CommonPresenterConferenceRow[]> => {
    const { data, error } = await repository().rpc<CommonPresenterConferenceRow[]>(
      "get_edition_common_presenters",
      { p_edition_id: editionId, p_limit: 5 },
      { timeout: "heavy" },
    );
    if (error) {
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) return [];
      console.error("edition common presenters failed", error.message);
      return [];
    }
    return data ?? [];
  },
  ["edition-common-presenters"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getEditionCommonPresenters = cache(editionCommonPresentersData);

/** Read-only taxonomy lookups, reused across requests for a short window. */
/**
 * Taxonomy lookups are wrapped in `unstable_cache` but NOT in the request-level
 * `cache`, so client navigations stream them to the client once and reuse the
 * stable reference afterwards instead of re-sending the whole taxonomy with
 * every page payload.
 */
const jelDescriptionsData = unstable_cache(
  async (): Promise<{ code: string; description: string }[]> => {
    return rpcRowsOrThrow<{ code: string; description: string }>(
      "get_jel_descriptions",
      repository().rpc("get_jel_descriptions"),
    );
  },
  ["jel-descriptions"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["jel"] },
);

const jelBaselineData = unstable_cache(
  async (): Promise<JelBaselineRow[]> => {
    return repository().getJelBaseline();
  },
  ["jel-baseline"],
  { revalidate: REVALIDATE_SECONDS, tags: ["jel"] },
);

const seriesIndexData = unstable_cache(
  async (): Promise<{ series_id: string; name: string; short_name: string }[]> => {
    return repository().getSeriesIndex();
  },
  ["series-index"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["series"] },
);

export const getJelDescriptions = jelDescriptionsData;
export const getJelBaseline = jelBaselineData;
export const getSeriesIndex = seriesIndexData;

/**
 * Full conference names keyed by both series_id and edition_id, for newsletter
 * labels/email summaries. Selecting a conference follows the whole series, but
 * older saved rows may still carry an edition id, so resolve both.
 */
const conferenceLabelsData = unstable_cache(
  async (): Promise<Record<string, string>> => {
    const [series, editions] = await Promise.all([seriesIndexData(), allConferenceEditionsData()]);
    const nameBySeries = new Map(series.map((row) => [row.series_id, row.name]));
    const labels: Record<string, string> = {};
    for (const row of series) labels[row.series_id] = row.name;
    for (const edition of editions) {
      const name = nameBySeries.get(edition.series_id);
      if (name) labels[edition.edition_id] = name;
    }
    return labels;
  },
  ["conference-labels"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["series", "conference-pages"] },
);
export const getConferenceLabels = cache(conferenceLabelsData);

const jelLevel2OptionsData = unstable_cache(
  async (): Promise<JelOption[]> => {
    const [baseline, descriptions] = await Promise.all([
      jelBaselineData(),
      jelDescriptionsData(),
    ]);
    const nameFor = createJelNamer(descriptions);
    const seen = new Set<string>();
    const options: JelOption[] = [];
    for (const row of baseline) {
      if (row.level !== "level2" || !row.level2 || seen.has(row.level2)) continue;
      seen.add(row.level2);
      const level1Code = row.level2.slice(0, 1);
      options.push({
        code: row.level2,
        name: nameFor(row.level2) ?? row.level2,
        level1Code,
        level1Name: nameFor(level1Code),
        level2Name: nameFor(row.level2),
      });
    }
    return options.sort((a, b) => a.code.localeCompare(b.code));
  },
  ["jel-level2-options"],
  { revalidate: REVALIDATE_SECONDS, tags: ["jel"] },
);

const institutionOptionsData = unstable_cache(
  async (): Promise<InstitutionOption[]> => {
    const rows = await repository().getInstitutionOptions(200);
    return rows.map((row) => ({ id: row.institution_id, name: row.canonical_name }));
  },
  ["institution-options"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);

export const getJelLevel2Options = cache(jelLevel2OptionsData);
export const getInstitutionOptions = cache(institutionOptionsData);

/** {code → display name} for every JEL code a /conferences row can carry. */
export const getJelOptionNames = cache(async (): Promise<Record<string, string>> => {
  const options = await jelLevel2OptionsData();
  const names: Record<string, string> = {};
  for (const option of options) {
    names[option.code] = option.name;
    names[option.level1Code] = option.level1Name ?? option.level1Code;
  }
  return names;
});

/**
 * The 20 top-level JEL categories (single letters A–Z) with their names, for the
 * alert JEL pill grid. Derived from the taxonomy so names always match the pages.
 */
const jelLettersData = unstable_cache(
  async (): Promise<{ code: string; name: string }[]> => {
    const descriptions = await jelDescriptionsData();
    const nameFor = createJelNamer(descriptions);
    const letters: { code: string; name: string }[] = [];
    for (let i = 0; i < 26; i += 1) {
      const code = String.fromCharCode(65 + i);
      const name = nameFor(code);
      if (name) letters.push({ code, name });
    }
    return letters;
  },
  ["jel-letters"],
  { revalidate: REVALIDATE_SECONDS, tags: ["jel"] },
);

export const getJelLetters = cache(jelLettersData);

/**
 * Complete filter options for the Papers section. Each loader aggregates the
 * full distinct set of institutions / editions / JEL codes across every paper in
 * the scope via a `get_*_paper_facets` RPC (SQL DISTINCT/GROUP BY — never the
 * first page or a capped summary), so large programmes (AEA 2027, JEL C) list
 * every option. JEL code names are resolved from the taxonomy here.
 */
const editionPaperFacetsData = unstable_cache(
  async (editionId: string): Promise<PapersFacets> => {
    const { data, error } = await repository().rpc("get_edition_paper_facets", { p_edition_id: editionId }, { timeout: "heavy" });
    if (error) {
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
        return EMPTY_PAPER_FACETS;
      }
      throw new Error(`get_edition_paper_facets failed (${error.code ?? "no code"}): ${error.message}`);
    }
    const descriptions = await jelDescriptionsData();
    return buildPapersFacets(data, createJelNamer(descriptions));
  },
  ["edition-paper-facets"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages", "series-pages"] },
);
export const getEditionPaperFacets = editionPaperFacetsData;

const institutionPaperFacetsData = unstable_cache(
  async (id: string): Promise<PapersFacets> => {
    const { data, error } = await repository().rpc("get_institution_paper_facets", { p_id: id }, { timeout: "heavy" });
    if (error) {
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
        return EMPTY_PAPER_FACETS;
      }
      throw new Error(`get_institution_paper_facets failed (${error.code ?? "no code"}): ${error.message}`);
    }
    const descriptions = await jelDescriptionsData();
    return buildPapersFacets(data, createJelNamer(descriptions));
  },
  ["institution-paper-facets"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);
export const getInstitutionPaperFacets = institutionPaperFacetsData;

const jelPaperFacetsData = unstable_cache(
  async (code: string): Promise<PapersFacets> => {
    const { data, error } = await repository().rpc("get_jel_paper_facets", { p_code: code }, { timeout: "heavy" });
    if (error) {
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
        return EMPTY_PAPER_FACETS;
      }
      throw new Error(`get_jel_paper_facets failed (${error.code ?? "no code"}): ${error.message}`);
    }
    const descriptions = await jelDescriptionsData();
    return buildPapersFacets(data, createJelNamer(descriptions));
  },
  ["jel-paper-facets"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getJelPaperFacets = jelPaperFacetsData;

const institutionSeriesCountsData = unstable_cache(
  async (
    institutionIds: string[],
    seriesIds: string[],
    editionIds: string[] | null = null,
  ): Promise<InstitutionSeriesCount[]> => {
    if (!institutionIds.length || !seriesIds.length) return [];
    return rpcRowsOrThrow<InstitutionSeriesCount>(
      "get_institution_series_counts",
      repository().rpc("get_institution_series_counts", {
        p_institution_ids: institutionIds,
        p_series_ids: seriesIds,
        p_edition_ids: editionIds && editionIds.length ? editionIds : null,
      }),
    );
  },
  ["institution-series-counts"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);

export const getInstitutionSeriesCounts = cache(institutionSeriesCountsData);

/**
 * Full institution page payload (profile + current paper page + every series
 * the institution publishes in) in one round-trip, so a navigation does not
 * chain three sequential Supabase calls.
 */
const institutionPageBundleData = unstable_cache(
  async (
    id: string,
    _jel: string | null,
    _series: string | null,
    _q: string | null,
    _offset: number,
    _limit: number,
  ): Promise<InstitutionPageBundle | null> => {
    const { data, error } = await repository().rpc<InstitutionPageBundle["page"]>("get_institution_page", {
      p_id: id,
    }, { timeout: "heavy" });
    // Throw on transport/timeouts instead of caching null: a large institution's
    // bundle RPC can occasionally exceed the statement timeout, and a memoised
    // null would 404 the page for the whole revalidate window.
    if (error) {
      throw new Error(`get_institution_page failed (${error.code ?? "no code"}): ${error.message}`);
    }
    if (!data) return null;
    return { page: data, papers: [], series: [] };
  },
  ["institution-page-bundle"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);
export const getInstitutionPageBundle = cache(institutionPageBundleData);

/**
 * The institution's paper rows for one filter tuple. Shared by the page render
 * and the server action that re-renders only the ProgrammeSheet on Apply/Reset,
 * so both paths read the same cached result.
 */
const institutionPapersData = unstable_cache(
  async (
    id: string,
    jel: string | null,
    series: string | null,
    q: string | null,
    offset: number,
    limit: number,
  ): Promise<PaperSearchRow[]> => {
    const { data, error } = await repository().rpc<PaperSearchRow[]>("search_papers", {
      p_institution_id: id,
      p_jel_codes: jel ? [jel] : null,
      p_series_id: series,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    }, { timeout: "heavy" });
    if (error) throw new Error(`institution papers failed (${error.code ?? "no code"}): ${error.message}`);
    return (data ?? []) as PaperSearchRow[];
  },
  ["institution-papers"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);
export const getInstitutionPapers = cache(institutionPapersData);

/** Paper rows for a JEL code and filter tuple; see {@link getInstitutionPapers}. */
const jelPapersData = unstable_cache(
  async (
    code: string,
    editionId: string | null,
    institutionId: string | null,
    q: string | null,
    offset: number,
    limit: number,
  ): Promise<PaperSearchRow[]> => {
    const { data, error } = await repository().rpc<PaperSearchRow[]>("search_papers", {
      p_jel_codes: [code],
      p_edition_id: editionId,
      p_institution_id: institutionId,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    }, { timeout: "heavy" });
    if (error) throw new Error(`jel papers failed (${error.code ?? "no code"}): ${error.message}`);
    return (data ?? []) as PaperSearchRow[];
  },
  ["jel-papers"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getJelPapers = cache(jelPapersData);

/**
 * Every live edition (not just the latest per series) with the per-edition
 * `last_updated` stamp already used by the conference page. This is the sitemap
 * source for conference URLs and lets historical editions rank for "programme
 * <year>" queries. `status = 'gone'` editions are excluded (they 404 / are not
 * indexable).
 */
const allConferenceEditionsData = unstable_cache(
  async (): Promise<
    {
      edition_id: string;
      year: number;
      series_id: string;
      last_updated: string | null;
      start_date: string | null;
      cfp_deadline: string | null;
      cfp_status: string | null;
      cfp_verified_at: string | null;
    }[]
  > => {
    const repo = repository();
    const editions = await repo.getLiveEditionsForSitemap();

    // Per-edition freshness in ONE indexed read (migration 0073) instead of
    // scanning every raw_file / extraction_run row for a max timestamp.
    const freshness = await repo.rpc<{ edition_id: string; last_updated: string | null }[]>(
      "get_edition_last_updated",
      null,
      { timeout: "heavy" },
    );
    if (!freshness.error && Array.isArray(freshness.data)) {
      const latest = new Map<string, string>();
      for (const row of freshness.data) {
        if (row.last_updated) latest.set(row.edition_id, row.last_updated);
      }
      return editions.map(({ last_scanned_at: _scan, ...row }) => ({
        ...row,
        last_updated: latest.get(row.edition_id) ?? null,
      }));
    }

    // Fallback: the RPC (migration 0073) is not deployed yet. Scan raw captures
    // and extraction runs once, mirroring get_edition_last_updated.
    if (!(freshness.error?.code === "PGRST202" || /could not find the function/i.test(freshness.error?.message ?? ""))) {
      throw new Error(
        `get_edition_last_updated failed (${freshness.error?.code ?? "no code"}): ${freshness.error?.message}`,
      );
    }
    const [captures, runs] = await Promise.all([
      repo.getRawFileTimestamps(),
      repo.getExtractionRunTimestamps(),
    ]);
    // Rows arrive newest-first, so the first sighting per edition is the max.
    const latest = new Map<string, string>();
    const note = (editionId: string, value: string | null) => {
      if (!value) return;
      const current = latest.get(editionId);
      if (!current || value > current) latest.set(editionId, value);
    };
    for (const row of captures) note(row.edition_id, row.captured_at);
    for (const row of runs) note(row.edition_id, row.finished_at);
    for (const row of editions) note(row.edition_id, row.last_scanned_at);

    return editions.map(({ last_scanned_at: _scan, ...row }) => ({
      ...row,
      last_updated: latest.get(row.edition_id) ?? null,
    }));
  },
  ["all-conference-editions"],
  { revalidate: 3600, tags: ["conference-pages"] },
);
export const getAllConferenceEditions = cache(allConferenceEditionsData);

/**
 * Every institution with at least one paper, for the sitemap. Unlike
 * {@link getInstitutionOptions} (capped at 200 for the homepage picker) this is
 * not truncated, so the long tail of institution pages is discoverable.
 */
const allInstitutionsData = unstable_cache(
  async (): Promise<{ institution_id: string; canonical_name: string; papers: number; editions: number }[]> =>
    repository().getAllInstitutionSummaries(),
  ["all-institutions"],
  { revalidate: 3600, tags: ["institutions"] },
);
export const getAllInstitutions = cache(allInstitutionsData);

/**
 * Every author (distinct raw name, ADR-024) with appearance counts, for the
 * collision-aware author slug index. Backed by the `mv_author_summary` matview
 * via `list_authors()`; ordered by appearances desc so the most prolific author
 * of a colliding slug keeps the clean form.
 */
export type AuthorSummaryRow = { author_name_raw: string; appearances: number; papers: number };

const allAuthorsData = unstable_cache(
  async (): Promise<AuthorSummaryRow[]> => {
    const repo = repository();
    // PostgREST caps a single response (max_rows ~1000), so page through.
    const PAGE = 1000;
    const rows: AuthorSummaryRow[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await repo.rpc<AuthorSummaryRow[]>("list_authors", null, {
        timeout: "heavy",
        range: [offset, offset + PAGE - 1],
      });
      if (error) throw new Error(`list_authors failed (${error.code ?? "no code"}): ${error.message}`);
      const page = data ?? [];
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows;
  },
  ["all-authors"],
  { revalidate: 3600, tags: ["institutions"] },
);
export const getAllAuthors = cache(allAuthorsData);

/**
 * Deadline rows for the /deadlines hubs, optionally scoped to a JEL code.
 * `includeClosed` adds past calls so a hub never looks empty and can suggest
 * "expect the next call around <Month>". Shared with the home deadline board.
 */
const deadlinesData = unstable_cache(
  async (jel: string | null, includeClosed: boolean, limit: number): Promise<DeadlineRow[]> => {
    const rows = await rpcRowsOrThrow<DeadlineRow>(
      "get_deadlines",
      repository().rpc("get_deadlines", {
        p_jel: jel,
        p_include_closed: includeClosed,
        p_limit: limit,
      }),
    );
    return rows;
  },
  ["deadlines"],
  { revalidate: 600, tags: ["conference-pages"] },
);
export const getDeadlines = cache(deadlinesData);

/**
 * Share Card payload for an edition (meta + summary + top 5 institutions and
 * JEL topics). Same 10-minute ISR window as the rest of the edition page; it
 * returns `null` when the edition is missing or not yet published.
 */
const conferenceWrappedData = unstable_cache(
  async (series: string, year: number): Promise<ConferenceWrapped | null> => {
    const { data, error } = await repository().rpc<ConferenceWrapped>("get_conference_wrapped", {
      p_series: series,
      p_year: year,
    });
    if (error) {
      // The Share Kit is additive: if the RPC is not deployed yet (or the env
      // is misconfigured) do not take the whole edition page down — the button
      // simply stays hidden until the migration is applied.
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
        return null;
      }
      throw new Error(`get_conference_wrapped failed (${error.code ?? "no code"}): ${error.message}`);
    }
    return data ?? null;
  },
  ["conference-wrapped"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferenceWrapped = cache(conferenceWrappedData);

/** Series hub payload (series + editions + top institutions), cached. */
const seriesHubData = unstable_cache(
  async (seriesId: string): Promise<SeriesHubData | null> => {
    const { data, error } = await repository().rpc<SeriesHubData>("get_series_hub", { p_series_id: seriesId }, { timeout: "heavy" });
    // Throw on transport/RPC failures instead of returning null: memoising null
    // would cache a 404 for the whole revalidate window, and during `next build`
    // a transient failure would silently export an empty/404 hub. A genuine
    // "unknown series" resolves to `data = null` without an error.
    if (error) {
      throw new Error(`get_series_hub failed (${error.code ?? "no code"}): ${error.message}`);
    }
    return data ?? null;
  },
  ["series-hub"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["series-pages"] },
);
export const getSeriesHub = cache(seriesHubData);

/** Series ranked by a JEL code's papers/share; powers /conferences?jel=<code>. */
const conferencesByJelData = unstable_cache(
  async (code: string): Promise<ConferenceByJelRow[]> => {
    return rpcRowsOrThrow<ConferenceByJelRow>(
      "get_conferences_by_jel",
      repository().rpc("get_conferences_by_jel", { p_code: code }, { timeout: "heavy" }),
    );
  },
  ["conferences-by-jel"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferencesByJel = cache(conferencesByJelData);

/**
 * Level-2 JEL codes featured in each series' programme, most frequent first,
 * so the /conferences listing can filter by JEL in the browser without a
 * server render per code.
 */
const seriesJelCodesData = unstable_cache(
  async (): Promise<{ series_id: string; codes: string[] }[]> => {
    type Row = { jel_level2: string; papers: number; edition: { series_id: string; status: string } | null };
    const rows = await repository().getJelByConferenceRows();
    const bySeries = new Map<string, { code: string; papers: number }[]>();
    for (const row of rows) {
      const seriesId = row.edition?.series_id;
      if (!row.jel_level2 || !seriesId || row.edition?.status === "gone") continue;
      const codes = bySeries.get(seriesId) ?? [];
      if (!codes.some((entry) => entry.code === row.jel_level2)) {
        codes.push({ code: row.jel_level2, papers: Number(row.papers) });
      }
      bySeries.set(seriesId, codes);
    }
    return [...bySeries].map(([series_id, codes]) => ({
      series_id,
      codes: codes.sort((a, b) => b.papers - a.papers).map((entry) => entry.code),
    }));
  },
  ["series-jel-codes"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getSeriesJelCodes = cache(seriesJelCodesData);

/** Conferences ranked for a JEL code (with programme totals + share). */
const jelConferencesData = unstable_cache(
  async (code: string, limit: number): Promise<JelConferenceRow[]> =>
    rpcRowsOrThrow<JelConferenceRow>(
      "get_jel_conferences",
      repository().rpc("get_jel_conferences", { p_code: code, p_limit: limit }, { timeout: "heavy" }),
    ),
  ["jel-conferences"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getJelConferences = cache(jelConferencesData);

/** Institutions ranked for a JEL code by papers presented. */
const jelInstitutionsData = unstable_cache(
  async (code: string, limit: number): Promise<JelInstitutionRow[]> =>
    rpcRowsOrThrow<JelInstitutionRow>(
      "get_jel_institutions",
      repository().rpc("get_jel_institutions", { p_code: code, p_limit: limit }, { timeout: "heavy" }),
    ),
  ["jel-institutions"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);
export const getJelInstitutions = cache(jelInstitutionsData);

/** Series -> latest edition with a published programme, for programme links. */
const seriesLatestEditions = unstable_cache(
  async (seriesIds: string[]): Promise<{ series_id: string; edition_id: string }[]> =>
    repository().getSeriesLatestEditions(seriesIds),
  ["series-latest-editions"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getSeriesLatestEditions = cache(seriesLatestEditions);

/**
 * Per-edition supplementary queries for the conference page. Persisted across
 * requests (unstable_cache) so a client-side navigation resolves from the ISR
 * cache instead of blocking on live Supabase round-trips.
 */
const seriesEditionsData = unstable_cache(
  async (seriesId: string) => repository().getSeriesEditions(seriesId) as Promise<ConferencePageData["series_editions"]>,
  ["series-editions"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["series-pages"] },
);
export const getSeriesEditions = cache(seriesEditionsData);

/**
 * Drop fields the programme UI never reads. `institution_ids` is the notable
 * one: it is replicated on every row and unused by ProgrammeSheet (author →
 * institution links come from `authors_detail`). This is lossless for the UI.
 */
function stripUnusedPaperFields(rows: PaperSearchRow[]): PaperSearchRow[] {
  return rows.map((row) => {
    if (row.institution_ids === undefined) return row;
    const { institution_ids: _drop, ...rest } = row;
    return rest;
  });
}

/**
 * Rows server-rendered for the first paint. The rest of the (full) edition is
 * streamed from the CDN-cached /api/papers route right after hydration, so the
 * screen paints with real programme rows without blocking on the whole set.
 */
export const FIRST_SCREEN_ROWS = PAPERS_PAGE_SIZE;

const conferencePapersData = unstable_cache(
  async (editionId: string) => {
    // Prefer the precomputed MV (single indexed scan, includes authors_detail
    // for the visible first screen) so the first paint never waits on
    // search_papers' per-row aggregates. Fall back when the edition is not yet
    // materialized.
    const mv = await repository().rpc<PaperSearchRow[]>("get_edition_papers", {
      p_edition_id: editionId,
      p_limit: FIRST_SCREEN_ROWS,
      p_offset: 0,
    }, { timeout: "heavy" });
    if (!mv.error && Array.isArray(mv.data) && mv.data.length > 0) {
      return mv.data.slice(0, FIRST_SCREEN_ROWS);
    }
    const { data, error } = await repository().rpc<PaperSearchRow[]>("search_papers", {
      p_edition_id: editionId,
      p_limit: FIRST_SCREEN_ROWS,
    }, { timeout: "heavy" });
    if (error) throw new Error(`conference papers failed (${error.code ?? "no code"}): ${error.message}`);
    return stripUnusedPaperFields(data ?? []);
  },
  ["conference-papers"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferencePapers = cache(conferencePapersData);

/**
 * Fallback: page through `search_papers` in 500-row batches (used only when the
 * precomputed mv_edition_paper_rows has no rows for an edition, e.g. one the
 * pipeline has not refreshed yet). Each batch is cached separately to stay well
 * under Next's 2 MB per-entry Data Cache ceiling.
 */
const BATCH_SIZE = 500;

const conferencePapersBatch = unstable_cache(
  async (
    editionId: string,
    institutionId: string | null,
    jel: string | null,
    q: string | null,
    offset: number,
    limit: number = BATCH_SIZE,
  ): Promise<PaperSearchRow[]> => {
    const { data, error } = await repository().rpc<PaperSearchRow[]>("search_papers", {
      p_edition_id: editionId,
      p_institution_id: institutionId,
      p_jel_codes: jel ? [jel] : null,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    }, { timeout: "heavy" });
    if (error) throw new Error(`search_papers failed (${error.code ?? "no code"}): ${error.message}`);
    return data ?? [];
  },
  ["conference-papers-batch"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);

async function searchPapersBatched(
  editionId: string,
  institutionId: string | null,
  jel: string | null,
  q: string | null,
): Promise<PaperSearchRow[]> {
  const first = await conferencePapersBatch(editionId, institutionId, jel, q, 0);
  const total = first.length ? Number(first[0].total) : 0;
  if (first.length >= total || first.length < BATCH_SIZE) return first;
  const offsets: number[] = [];
  for (let o = BATCH_SIZE; o < total; o += BATCH_SIZE) offsets.push(o);
  const rest = await mapWithConcurrency(offsets, DB_FANOUT, (o) =>
    conferencePapersBatch(editionId, institutionId, jel, q, o),
  );
  return rest.reduce<PaperSearchRow[]>((acc, page) => acc.concat(page), first).slice(0, Math.max(total, first.length));
}

/**
 * Fast path: the whole (filtered) compact programme for one edition from the
 * precomputed mv_paper_listing — no per-row aggregates, no 500-row batching, no
 * authors_detail blob (that is lazy-loaded per visible page; see
 * getPaperAuthorsDetail). The server returns at most COMPACT_CHUNK rows per
 * call so a large edition (AEA ≈ 2.2k papers) never builds one multi-MB
 * payload and trips the statement timeout; the full row count comes back as
 * `total` for paging. Returns null when the MV has no rows yet so the caller
 * falls back to search_papers.
 */
const COMPACT_CHUNK = 500;

/**
 * One page (`offset`,`limit`) of an edition's papers plus the total match count,
 * served by the slim v2 search_papers RPC (narrow sort-table CTE or FTS hits
 * first, then PK lookup into paper_search).
 */
export const getConferencePapersPage = cache(
  async (
    editionId: string,
    institutionId: string | null,
    jel: string | null,
    q: string | null,
    offset: number,
    limit: number,
  ): Promise<{ papers: PaperSearchRow[]; total: number }> => {
    const { data, error } = await repository().rpc<PaperSearchRow[]>("search_papers", {
      p_edition_id: editionId,
      p_institution_id: institutionId,
      p_jel_codes: jel ? [jel] : null,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    }, { timeout: "heavy" });
    if (error) throw new Error(`conference papers failed (${error.code ?? "no code"}): ${error.message}`);
    const rows = (data ?? []) as PaperSearchRow[];
    const total = rows.length ? Number(rows[0].total) : 0;
    return { papers: rows, total };
  },
);

/** Every paper of an edition matching the optional filters (batched when >500). */
const conferencePapersFilteredData = cache(
  async (
    editionId: string,
    institutionId: string | null,
    jel: string | null,
    q: string | null,
  ): Promise<PaperSearchRow[]> => {
    const first = await getConferencePapersPage(editionId, institutionId, jel, q, 0, COMPACT_CHUNK);
    if (!first.total || first.papers.length >= first.total || first.papers.length < COMPACT_CHUNK) {
      return first.papers.map((row) => ({ ...row, total: first.total }));
    }
    const offsets: number[] = [];
    for (let o = COMPACT_CHUNK; o < first.total; o += COMPACT_CHUNK) offsets.push(o);
    const pages = await mapWithConcurrency(offsets, DB_FANOUT, (o) =>
      getConferencePapersPage(editionId, institutionId, jel, q, o, COMPACT_CHUNK),
    );
    const papers = pages.reduce((acc, page) => acc.concat(page.papers), first.papers);
    return papers.slice(0, first.total).map((row) => ({ ...row, total: first.total }));
  },
);
export const getConferencePapersFiltered = conferencePapersFilteredData;

export type PaperAuthorsDetail = Map<string, PaperAuthorInstitutions[]>;

/**
 * Author → institution detail for a specific set of papers, used to lazily
 * enrich only the visible rows of the programme sheet (keeps the bulk payload
 * small without losing the inline institution links). Returns a Map keyed by
 * paper_id. Cached for the same window as the programme data.
 */
const paperAuthorsDetailData = unstable_cache(
  async (paperIds: string[]): Promise<[string, PaperAuthorInstitutions[]][]> => {
    if (!paperIds.length) return [];
    const { data, error } = await repository().rpc<Record<string, PaperAuthorInstitutions[]>>("get_paper_authors_detail", {
      p_paper_ids: paperIds,
    }, { timeout: "heavy" });
    if (error) {
      if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) return [];
      throw new Error(`get_paper_authors_detail failed (${error.code ?? "no code"}): ${error.message}`);
    }
    return Object.entries(data ?? {});
  },
  ["paper-authors-detail"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getPaperAuthorsDetail = async (paperIds: string[]): Promise<PaperAuthorsDetail> => {
  return new Map(await paperAuthorsDetailData(paperIds));
};

const similarConferencesData = unstable_cache(
  async (editionId: string) => {
    const { data } = await repository().rpc("similar_conferences", {
      p_edition_id: editionId,
      p_limit: 3,
    });
    return data ?? [];
  },
  ["similar-conferences"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getSimilarConferences = cache(similarConferencesData);

const editionPapersCountsData = unstable_cache(
  async (editionIds: string[]) => {
    if (!editionIds.length) return [] as { edition_id: string; papers: number }[];
    const rows = await repository().getConferenceSummaries(editionIds);
    return rows.map((row) => ({ edition_id: row.edition_id, papers: row.papers }));
  },
  ["edition-paper-counts"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["series-pages"] },
);
export const getEditionPapersCounts = cache(editionPapersCountsData);

/** PostgREST caps URL size; resolve institution countries in batches. */
const COUNTRY_LOOKUP_BATCH = 50;

/**
 * Country per institution for chart labels/flags. `mv_institution_summary` is
 * the fast path, but it excludes institutions below its paper threshold (so
 * some top-in-per-edition institutions are missing); those are filled from the
 * `institution` base table, which carries ROR's country for every match.
 */
async function institutionCountries(ids: string[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)];
  const country = new Map<string, string | null>();
  if (!unique.length) return country;
  const repo = repository();
  const missing: string[] = [];
  for (let start = 0; start < unique.length; start += COUNTRY_LOOKUP_BATCH) {
    const batch = unique.slice(start, start + COUNTRY_LOOKUP_BATCH);
    const rows = await repo.getInstitutionCountriesFromSummary(batch);
    const found = new Set<string>();
    for (const row of rows) {
      country.set(row.institution_id, row.country);
      found.add(row.institution_id);
    }
    missing.push(...batch.filter((id) => !found.has(id)));
  }
  for (let start = 0; start < missing.length; start += COUNTRY_LOOKUP_BATCH) {
    const rows = await repo.getInstitutionCountriesFromBase(
      missing.slice(start, start + COUNTRY_LOOKUP_BATCH),
    );
    for (const row of rows) country.set(row.institution_id, row.country);
  }
  return country;
}

const CHUNK = 200;

/**
 * Aggregate a series' published editions into the edition-page analytics: an
 * average size plus the unique-across-editions institution, country and JEL
 * sub-field totals, and the "top presenting institutions" and "main research
 * topics" charts, summed across editions.
 *
 * `country` is resolved from `mv_institution_summary`, never selected on
 * `mv_conference_top_institutions` (only present after migration 0046; a missing
 * column rejects the whole PostgREST read). Institution / country / JEL totals
 * are the DISTINCT union across the series' editions (via
 * `get_series_distinct_counts`), matching the per-edition `mv_conference_openness`
 * definition (ROR-matched institutions, non-null country, distinct JEL level-2),
 * so an institution present in two editions is counted once.
 */
const seriesAggregatesData = unstable_cache(
  async (seriesId: string): Promise<SeriesAggregates | null> => {
    const hub = await seriesHubData(seriesId);
    if (!hub?.series) return null;
    const editions = hub.editions
      .filter((row) => row.papers > 0)
      .sort((a, b) => a.year - b.year);
    const editionIds = editions.map((row) => row.edition_id);

    const aggregates: SeriesAggregates = {
      editionCount: editions.length,
      papersAvg: 0,
      papersTotal: 0,
      institutionTotal: 0,
      countryTotal: 0,
      jelTotal: 0,
      topInstitutions: [],
      countryBreakdown: [],
      jelProfile: [],
      classified: 0,
      openness: null,
    };
    if (!editionIds.length) return aggregates;

    const repo = repository();
    const [summaries, instRows, jelRows, opennessAll, distinctResult] = await Promise.all([
      repo.getConferenceSummaries(editionIds),
      Promise.all(
        chunk(editionIds, CHUNK).map((ids) =>
          repo.getConferenceTopInstitutions(ids),
        ),
      ).then((pages) => pages.flat()),
      Promise.all(
        chunk(editionIds, CHUNK).map((ids) =>
          repo.getConferenceJelProfile(ids),
        ),
      ).then((pages) => pages.flat()),
      Promise.all(
        chunk(editionIds, CHUNK).map((ids) =>
          repo.getConferenceOpenness(ids),
        ),
      ).then((pages) => pages.flat()),
      // Distinct union across the series' editions (not a sum of per-edition
      // uniques), matching the per-edition mv_conference_openness definition.
      // Runs in the same batch as the matview reads so it adds no serial latency.
      repo.rpc<{ institutions: number; countries: number; jel: number }>(
        "get_series_distinct_counts",
        { p_series_id: seriesId },
        { timeout: "heavy" },
      ),
    ]);

    const { data: distinctData, error: distinctError } = distinctResult;
    if (distinctError) {
      throw new Error(
        `get_series_distinct_counts failed (${distinctError.code ?? "no code"}): ${distinctError.message}`,
      );
    }
    const distinct = distinctData ?? { institutions: 0, countries: 0, jel: 0 };

    // Empty editions (no programme yet) carry no shares; pooling must ignore
    // them or their null HHI would blank the score.
    const opennessRows = opennessAll.filter((row) => Number(row.papers) > 0);
    const papersTotal =
      summaries.reduce((sum, row) => sum + Number(row.papers), 0) ||
      opennessRows.reduce((sum, row) => sum + Number(row.papers), 0);
    aggregates.papersTotal = papersTotal;
    aggregates.papersAvg = Math.round(papersTotal / editionIds.length);
    aggregates.institutionTotal = Number(distinct.institutions);
    aggregates.countryTotal = Number(distinct.countries);
    aggregates.jelTotal = Number(distinct.jel);

    // Institutions summed across editions.
    const instSum = new Map<string, { institution_id: string; canonical_name: string; papers: number }>();
    for (const row of instRows) {
      const entry = instSum.get(row.institution_id);
      if (entry) entry.papers += Number(row.papers);
      else
        instSum.set(row.institution_id, {
          institution_id: row.institution_id,
          canonical_name: row.canonical_name,
          papers: Number(row.papers),
        });
    }
    const instTotalAcross = [...instSum.values()].reduce((sum, row) => sum + row.papers, 0);
    const countries = await institutionCountries([...instSum.keys()]);
    aggregates.topInstitutions = [...instSum.values()]
      .sort((a, b) => b.papers - a.papers)
      .slice(0, 15)
      .map((row) => ({
        institution_id: row.institution_id,
        canonical_name: row.canonical_name,
        country: countries.get(row.institution_id) ?? null,
        papers: row.papers,
        share: instTotalAcross ? row.papers / instTotalAcross : 0,
      }));

    // Countries summed across editions (from each edition's country_breakdown).
    const countrySum = new Map<string, number>();
    for (const row of opennessRows) {
      for (const entry of row.country_breakdown ?? []) {
        if (!entry.country) continue;
        const papers = Number(entry.papers);
        if (!Number.isFinite(papers)) continue;
        countrySum.set(entry.country, (countrySum.get(entry.country) ?? 0) + papers);
      }
    }
    aggregates.countryBreakdown = [...countrySum.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([country, papers]) => ({ country, papers }));

    // JEL level-2 summed across editions.
    const jelSum = new Map<string, number>();
    for (const row of jelRows) {
      if (!row.jel_level2) continue;
      jelSum.set(row.jel_level2, (jelSum.get(row.jel_level2) ?? 0) + Number(row.papers));
    }
    aggregates.jelProfile = [...jelSum.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([jel_level2, papers]) => ({
        jel_letter: jel_level2.slice(0, 1),
        jel_level2,
        papers,
      }));
    aggregates.classified = [...jelSum.values()].reduce((sum, n) => sum + n, 0);

    // Pooled openness: the HHI is additive across editions weighted by each
    // edition's papers (share_i = total_i / papersTotal), so pooling is exact.
    // The per-edition scores (1 - HHI) cannot simply be averaged; this reuses
    // the same HHI already materialised per edition.
    if (papersTotal > 0) {
      const scored = opennessRows.filter(
        (row) => row.inst_hhi !== null && row.country_hhi !== null && row.jel_hhi !== null,
      );
      const scoredPapers = scored.reduce((sum, row) => sum + Number(row.papers), 0);
      aggregates.openness = {
        host_n: new Set(opennessRows.map((row) => row.host_institution?.trim()).filter(Boolean)).size,
        institutional_openness:
          scored.length && scoredPapers > 0 ? round4(1 - weightSum(scored, "inst_hhi") / scoredPapers) : null,
        host_share: (() => {
          const hosts = opennessRows
            .map((row) => Number(row.host_share ?? 0) * Number(row.papers))
            .reduce((a, b) => a + b, 0);
          return papersTotal > 0 ? round4(hosts / papersTotal) : null;
        })(),
        institution_top3_share: (() => {
          const v = opennessRows
            .map((row) => Number(row.institution_top3_share ?? 0) * Number(row.papers))
            .reduce((a, b) => a + b, 0);
          return scoredPapers > 0 ? round4(v / scoredPapers) : null;
        })(),
        geographic_openness:
          scored.length && scoredPapers > 0 ? round4(1 - weightSum(scored, "country_hhi") / scoredPapers) : null,
        country_top3_share: (() => {
          const v = opennessRows
            .map((row) => Number(row.country_top3_share ?? 0) * Number(row.papers))
            .reduce((a, b) => a + b, 0);
          return scoredPapers > 0 ? round4(v / scoredPapers) : null;
        })(),
        jel_diversity:
          scored.length && scoredPapers > 0 ? round4(1 - weightSum(scored, "jel_hhi") / scoredPapers) : null,
        top_jel: aggregates.jelProfile[0]?.jel_level2 ?? null,
        top_jel_share:
          aggregates.jelProfile[0] && aggregates.classified > 0
            ? round4(aggregates.jelProfile[0].papers / aggregates.classified)
            : null,
      };
    }

    return aggregates;
  },
  ["series-aggregates"],
  { revalidate: LONG_REVALIDATE_SECONDS, tags: ["series-pages"] },
);
export const getSeriesAggregates = cache(seriesAggregatesData);

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Σ HHI × papers over editions, for pooling a weighted HHI. */
function weightSum<T extends object, K extends keyof T>(rows: T[], key: K): number {
  return rows.reduce(
    (sum, row) => sum + Number(row[key] ?? 0) * Number((row as T & { papers: number }).papers),
    0,
  );
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size));
  return out;
}


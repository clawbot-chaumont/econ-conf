import { cache } from "react";
import { unstable_cache } from "next/cache";
import { supabase } from "@/lib/supabase";
import { rowsOrThrow, rpcRowsOrThrow } from "@/lib/db";
import type {
  ConferencePageData,
  InstitutionPageBundle,
  InstitutionPageData,
  InstitutionOption,
  InstitutionSeriesCount,
  JelBaselineRow,
  JelOption,
  PaperSearchRow,
  DeadlineRow,
  SeriesHubData,
  ConferenceByJelRow,
  JelConferenceRow,
  JelInstitutionRow,
} from "@/lib/types";
import { createJelNamer } from "@/lib/jel";

const REVALIDATE_SECONDS = 600;

const conferencePageData = unstable_cache(
  async (editionId: string): Promise<ConferencePageData | null> => {
    const { data, error } = await supabase().rpc("get_conference_page", {
      p_edition_id: editionId,
    });
    if (error) {
      throw new Error(`get_conference_page failed (${error.code ?? "no code"}): ${error.message}`);
    }
    return (data as ConferencePageData | null) ?? null;
  },
  ["conference-page"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);

/**
 * Request-scoped cached data access. `generateMetadata` and the page render in
 * the same request, so these wrappers prevent the same RPC from running twice.
 */
export const getConferencePage = cache(conferencePageData);

export const getInstitutionPage = cache(
  async (id: string): Promise<InstitutionPageData | null> => {
    const { data } = await supabase().rpc("get_institution_page", { p_id: id });
    return (data as InstitutionPageData | null) ?? null;
  },
);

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
      supabase().rpc("get_jel_descriptions"),
    );
  },
  ["jel-descriptions"],
  { revalidate: REVALIDATE_SECONDS, tags: ["jel"] },
);

const jelBaselineData = unstable_cache(
  async (): Promise<JelBaselineRow[]> => {
    return rowsOrThrow<JelBaselineRow>(
      "mv_global_jel_baseline",
      supabase().from("mv_global_jel_baseline").select("level, code, level2, papers, share"),
    );
  },
  ["jel-baseline"],
  { revalidate: REVALIDATE_SECONDS, tags: ["jel"] },
);

const seriesIndexData = unstable_cache(
  async (): Promise<{ series_id: string; name: string; short_name: string }[]> => {
    return rowsOrThrow<{ series_id: string; name: string; short_name: string }>(
      "series",
      supabase().from("series").select("series_id, name, short_name"),
    );
  },
  ["series-index"],
  { revalidate: REVALIDATE_SECONDS, tags: ["series"] },
);

export const getJelDescriptions = jelDescriptionsData;
export const getJelBaseline = jelBaselineData;
export const getSeriesIndex = seriesIndexData;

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
    const rows = await rowsOrThrow<{ institution_id: string; canonical_name: string }>(
      "mv_institution_summary",
      supabase()
        .from("mv_institution_summary")
        .select("institution_id, canonical_name")
        .order("papers", { ascending: false })
        .limit(200),
    );
    return rows.map((row) => ({ id: row.institution_id, name: row.canonical_name }));
  },
  ["institution-options"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);

export const getJelLevel2Options = cache(jelLevel2OptionsData);
export const getInstitutionOptions = cache(institutionOptionsData);

const institutionSeriesCountsData = unstable_cache(
  async (
    institutionIds: string[],
    seriesIds: string[],
  ): Promise<InstitutionSeriesCount[]> => {
    if (!institutionIds.length || !seriesIds.length) return [];
    return rpcRowsOrThrow<InstitutionSeriesCount>(
      "get_institution_series_counts",
      supabase().rpc("get_institution_series_counts", {
        p_institution_ids: institutionIds,
        p_series_ids: seriesIds,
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
    jel: string | null,
    series: string | null,
    q: string | null,
    offset: number,
    limit: number,
  ): Promise<InstitutionPageBundle | null> => {
    const { data } = await supabase().rpc("get_institution_page_parallel", {
      p_id: id,
      p_jel_codes: jel ? [jel] : null,
      p_series_id: series,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    });
    return (data as InstitutionPageBundle | null) ?? null;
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
    const { data } = await supabase().rpc("get_institution_page_parallel", {
      p_id: id,
      p_jel_codes: jel ? [jel] : null,
      p_series_id: series,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    });
    const bundle = (data as InstitutionPageBundle | null) ?? null;
    return bundle?.papers ?? [];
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
    const { data } = await supabase().rpc("search_papers", {
      p_jel_codes: [code],
      p_edition_id: editionId,
      p_institution_id: institutionId,
      p_q: q,
      p_offset: offset,
      p_limit: limit,
    });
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
  async (): Promise<{ edition_id: string; year: number; series_id: string; last_updated: string | null }[]> => {
    const sb = supabase();
    const editions = await rowsOrThrow<{
      edition_id: string;
      year: number;
      series_id: string;
      last_scanned_at: string | null;
    }>(
      "edition",
      sb
        .from("edition")
        .select("edition_id, year, series_id, last_scanned_at")
        .neq("status", "gone")
        .order("year", { ascending: false }),
    );

    // Per-edition freshness from raw captures and extraction runs. Both tables
    // are small enough to scan once on the sitemap refresh; we only need the max
    // timestamp per edition, mirroring get_conference_page's GREATEST(...).
    const [captures, runs] = await Promise.all([
      rowsOrThrow<{ edition_id: string; captured_at: string | null }>(
        "raw_file",
        sb.from("raw_file").select("edition_id, captured_at").order("captured_at", { ascending: false }),
      ),
      rowsOrThrow<{ edition_id: string; finished_at: string | null }>(
        "extraction_run",
        sb
          .from("extraction_run")
          .select("edition_id, finished_at")
          .order("finished_at", { ascending: false }),
      ),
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
  async (): Promise<{ institution_id: string; canonical_name: string; papers: number; editions: number }[]> => {
    const sb = supabase();
    // PostgREST caps a single response at (max_rows), so page through the
    // matview rather than trusting one select to return every institution.
    const PAGE = 1000;
    const rows: { institution_id: string; canonical_name: string; papers: number; editions: number }[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await rowsOrThrow<{ institution_id: string; canonical_name: string; papers: number; editions: number }>(
        "mv_institution_summary",
        sb
          .from("mv_institution_summary")
          .select("institution_id, canonical_name, papers, editions")
          .order("institution_id")
          .range(offset, offset + PAGE - 1),
      );
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows;
  },
  ["all-institutions"],
  { revalidate: 3600, tags: ["institutions"] },
);
export const getAllInstitutions = cache(allInstitutionsData);

/**
 * Deadline rows for the /deadlines hubs, optionally scoped to a JEL code.
 * `includeClosed` adds past calls so a hub never looks empty and can suggest
 * "expect the next call around <Month>". Shared with the home deadline board.
 */
const deadlinesData = unstable_cache(
  async (jel: string | null, includeClosed: boolean, limit: number): Promise<DeadlineRow[]> => {
    const rows = await rpcRowsOrThrow<DeadlineRow>(
      "get_deadlines",
      supabase().rpc("get_deadlines", {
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

/** Series hub payload (series + editions + top institutions), cached. */
const seriesHubData = unstable_cache(
  async (seriesId: string): Promise<SeriesHubData | null> => {
    const { data } = await supabase().rpc("get_series_hub", { p_series_id: seriesId });
    return (data as SeriesHubData | null) ?? null;
  },
  ["series-hub"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getSeriesHub = cache(seriesHubData);

/** Series ranked by a JEL code's papers/share; powers /conferences?jel=<code>. */
const conferencesByJelData = unstable_cache(
  async (code: string): Promise<ConferenceByJelRow[]> => {
    return rpcRowsOrThrow<ConferenceByJelRow>(
      "get_conferences_by_jel",
      supabase().rpc("get_conferences_by_jel", { p_code: code }),
    );
  },
  ["conferences-by-jel"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferencesByJel = cache(conferencesByJelData);

/** Conferences ranked for a JEL code (with programme totals + share). */
const jelConferencesData = unstable_cache(
  async (code: string, limit: number): Promise<JelConferenceRow[]> =>
    rpcRowsOrThrow<JelConferenceRow>(
      "get_jel_conferences",
      supabase().rpc("get_jel_conferences", { p_code: code, p_limit: limit }),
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
      supabase().rpc("get_jel_institutions", { p_code: code, p_limit: limit }),
    ),
  ["jel-institutions"],
  { revalidate: REVALIDATE_SECONDS, tags: ["institutions"] },
);
export const getJelInstitutions = cache(jelInstitutionsData);

/** Series -> latest edition with a published programme, for programme links. */
const seriesLatestEditions = unstable_cache(
  async (seriesIds: string[]): Promise<{ series_id: string; edition_id: string }[]> => {
    if (!seriesIds.length) return [];
    const { data } = await supabase().rpc("series_latest_edition").in("series_id", seriesIds);
    return (data ?? []) as { series_id: string; edition_id: string }[];
  },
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
  async (seriesId: string) => {
    const { data } = await supabase()
      .from("edition")
      .select(
        "edition_id, year, status, city, country, start_date, end_date, host_institution, website_url, program_url",
      )
      .eq("series_id", seriesId)
      .neq("status", "gone")
      .order("year");
    return (data ?? []) as unknown as ConferencePageData["series_editions"];
  },
  ["series-editions"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getSeriesEditions = cache(seriesEditionsData);

const conferencePapersData = unstable_cache(
  async (editionId: string) => {
    const { data } = await supabase().rpc("search_papers", {
      p_edition_id: editionId,
      p_limit: 100,
    });
    return data ?? [];
  },
  ["conference-papers"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferencePapers = cache(conferencePapersData);

/**
 * Every paper of an edition matching an optional institution / JEL / text
 * filter, paged through `search_papers` in 500-row batches (the RPC clamps a
 * single call to 500). Unlike {@link getConferencePapers}, which only loads the
 * first 100 rows for the initial render, this covers the full edition so the
 * programme filter counts agree with the materialised institution tallies.
 */
const conferencePapersFilteredData = unstable_cache(
  async (
    editionId: string,
    institutionId: string | null,
    jel: string | null,
    q: string | null,
  ): Promise<PaperSearchRow[]> => {
    const batch = 500;
    const rows: PaperSearchRow[] = [];
    let offset = 0;
    for (;;) {
      const { data, error } = await supabase().rpc("search_papers", {
        p_edition_id: editionId,
        p_institution_id: institutionId,
        p_jel_codes: jel ? [jel] : null,
        p_q: q,
        p_offset: offset,
        p_limit: batch,
      });
      if (error) throw new Error(`search_papers failed (${error.code ?? "no code"}): ${error.message}`);
      const page = (data ?? []) as PaperSearchRow[];
      rows.push(...page);
      const total = page.length ? Number(page[0].total) : 0;
      if (rows.length >= total || page.length === 0) break;
      offset += batch;
    }
    return rows;
  },
  ["conference-papers-filtered"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getConferencePapersFiltered = cache(conferencePapersFilteredData);

const similarConferencesData = unstable_cache(
  async (editionId: string) => {
    const { data } = await supabase().rpc("similar_conferences", {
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
    const { data } = await supabase()
      .from("mv_conference_summary")
      .select("edition_id, papers")
      .in("edition_id", editionIds);
    return (data ?? []) as { edition_id: string; papers: number }[];
  },
  ["edition-paper-counts"],
  { revalidate: REVALIDATE_SECONDS, tags: ["conference-pages"] },
);
export const getEditionPapersCounts = cache(editionPapersCountsData);

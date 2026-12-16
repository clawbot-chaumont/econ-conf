import type {
  ConferenceOpenness,
  InstitutionSummary,
  JelBaselineRow,
  JelProfileRow,
  SeriesEdition,
  TopInstitution,
} from "@/lib/types";

/** Error shape shared by PostgREST and the future D1 backend. */
export type RepoError = {
  message: string;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
};

/** Result shape matching the existing Supabase call sites. */
export type RepoResult<T> = {
  data: T | null;
  error: RepoError | null;
};

export type TimeoutClass = "fast" | "heavy";

export type RpcOptions = {
  timeout?: TimeoutClass;
  /** PostgREST `.range(from, to)` paging for set-returning RPCs. */
  range?: [number, number];
};

export type SeriesIndexRow = {
  series_id: string;
  name: string;
  short_name: string;
};

export type InstitutionOptionRow = {
  institution_id: string;
  canonical_name: string;
};

export type SitemapInstitutionRow = {
  institution_id: string;
  canonical_name: string;
  papers: number;
  editions: number;
};

export type EditionSitemapRow = {
  edition_id: string;
  year: number;
  series_id: string;
  last_scanned_at: string | null;
  start_date: string | null;
  cfp_deadline: string | null;
  cfp_status: string | null;
  cfp_verified_at: string | null;
};

export type SeriesEditionRow = SeriesEdition & { edition_id: string };

export type ConferenceEditionListRow = {
  edition_id: string;
  series_id: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  cfp_deadline: string | null;
  cfp_status: string | null;
  cfp_verified_at: string | null;
  series: { name: string; short_name: string } | null;
};

export type CorpusFallbackEditionRow = {
  edition_id: string;
  series_id: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  created_at?: string | null;
  series: { name: string; short_name: string } | null;
};

export type ConferenceSummaryRow = {
  edition_id: string;
  papers: number;
  institutions: number;
};

export type ConferenceTopInstitutionRow = {
  edition_id: string;
  institution_id: string;
  canonical_name: string;
  papers: number;
  share: number;
};

export type ConferenceTopInstitutionMiniRow = {
  edition_id: string;
  institution_id: string;
  canonical_name: string;
  papers: number;
};

export type ConferenceJelProfileRow = JelProfileRow & { edition_id: string };

export type OpennessRow = ConferenceOpenness & {
  edition_id: string;
  inst_hhi: number | null;
  country_hhi: number | null;
  jel_hhi: number | null;
  /** Per-country paper counts from mv_conference_openness (ROR-matched). */
  country_breakdown?: { country: string; papers: number }[] | null;
};

export type JelByConferenceRow = {
  jel_level2: string | null;
  papers: number;
  edition: { series_id: string; status: string } | null;
};

export type CountryRow = {
  institution_id: string;
  country: string | null;
};

export type InstitutionListOptions = {
  country?: string | null;
  ids?: string[] | null;
  orderBy?: "papers" | "papers_name";
  offset?: number;
  limit?: number;
  /** Only ROR-matched institutions (excludes local unmatched affiliations). */
  matchedOnly?: boolean;
};

export type EditionStatsRow = {
  edition_id: string;
  series_id: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  host_institution: string | null;
  website_url: string | null;
  program_url: string | null;
};

export type EditionStatsData = {
  edition: Record<string, unknown> | null;
  summary: { papers: number; institutions: number } | null;
  openness: ConferenceOpenness | null;
  top_institutions: TopInstitution[];
  jel_profile: JelProfileRow[];
};

/**
 * Backend-agnostic read repository. `DATA_BACKEND=supabase` (default) serves
 * the existing PostgREST implementation; `DATA_BACKEND=d1` selects the
 * Cloudflare D1 implementation added in Phase 1/2.
 */
export interface DataRepository {
  readonly backend: "supabase" | "d1";

  /** Call a Postgres RPC by name (D1 backend dispatches the same names). */
  rpc<T = unknown>(
    name: string,
    args?: Record<string, unknown> | null,
    options?: RpcOptions,
  ): Promise<RepoResult<T>>;

  // ---- home corpus counts -------------------------------------------------
  getHomeCounts(): Promise<{ papers: number; editions: number; institutions: number; jelFields: number }>;

  // ---- taxonomy / index tables -------------------------------------------
  getJelBaseline(): Promise<JelBaselineRow[]>;
  getSeriesIndex(): Promise<SeriesIndexRow[]>;
  getInstitutionOptions(limit?: number): Promise<InstitutionOptionRow[]>;
  getAllInstitutionSummaries(): Promise<SitemapInstitutionRow[]>;
  getEntitySlugInstitutionRows(): Promise<{ institution_id: string; slug: string }[]>;
  getInstitutionSummaries(options?: InstitutionListOptions): Promise<InstitutionSummary[]>;
  getInstitutionSummaryName(id: string): Promise<string | null>;
  getInstitutionBasic(id: string): Promise<InstitutionOptionRow | null>;

  // ---- editions / conferences -------------------------------------------
  getEditionYears(): Promise<{ year: number }[]>;
  getEditionWithSeries(
    editionId: string,
  ): Promise<{ edition_id: string; year: number; series: { name: string; short_name: string } | null } | null>;
  getEditionForStats(editionId: string): Promise<EditionStatsRow | null>;
  getConferencesEditions(): Promise<ConferenceEditionListRow[]>;
  getLiveEditionsForSitemap(): Promise<EditionSitemapRow[]>;
  getSeriesEditions(seriesId: string): Promise<SeriesEditionRow[]>;
  getSeriesLatestEditions(seriesIds: string[]): Promise<{ series_id: string; edition_id: string }[]>;
  getCorpusFallbackEditions(): Promise<CorpusFallbackEditionRow[]>;
  getConferenceSummaries(editionIds?: string[] | null): Promise<ConferenceSummaryRow[]>;
  getConferenceTopInstitutions(
    editionIds: string[],
    limitPerEdition?: number | null,
  ): Promise<ConferenceTopInstitutionRow[]>;
  getConferenceJelProfile(editionIds: string[]): Promise<ConferenceJelProfileRow[]>;
  getConferenceOpenness(editionIds: string[]): Promise<OpennessRow[]>;
  getJelByConferenceRows(): Promise<JelByConferenceRow[]>;
  getRawFileTimestamps(): Promise<{ edition_id: string; captured_at: string | null }[]>;
  getExtractionRunTimestamps(): Promise<{ edition_id: string; finished_at: string | null }[]>;

  // ---- institution lookups ----------------------------------------------
  getInstitutionCountriesFromSummary(ids: string[]): Promise<CountryRow[]>;
  getInstitutionCountriesFromBase(ids: string[]): Promise<CountryRow[]>;
}

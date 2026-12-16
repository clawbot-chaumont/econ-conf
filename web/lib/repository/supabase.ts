import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { rowsOrThrow } from "@/lib/db";
import type { ConferenceOpenness, InstitutionSummary, JelBaselineRow, JelProfileRow } from "@/lib/types";
import type {
  ConferenceEditionListRow,
  ConferenceJelProfileRow,
  ConferenceSummaryRow,
  ConferenceTopInstitutionRow,
  CorpusFallbackEditionRow,
  CountryRow,
  DataRepository,
  EditionSitemapRow,
  InstitutionListOptions,
  InstitutionOptionRow,
  JelByConferenceRow,
  OpennessRow,
  RepoError,
  RepoResult,
  RpcOptions,
  SeriesEditionRow,
  SeriesIndexRow,
  SitemapInstitutionRow,
  TimeoutClass,
} from "./types";

const INSTITUTION_SUMMARY_COLUMNS =
  "institution_id, canonical_name, ror_id, country, papers, appearances, conferences, editions";

function repoError(error: unknown): RepoError | null {
  if (!error) return null;
  const e = error as { message?: string; code?: string | null; details?: string | null; hint?: string | null };
  return {
    message: e.message ?? "Supabase query failed",
    code: e.code ?? null,
    details: e.details ?? null,
    hint: e.hint ?? null,
  };
}

export class SupabaseRepository implements DataRepository {
  readonly backend = "supabase" as const;

  private client(timeout: TimeoutClass = "fast"): SupabaseClient {
    return supabase(timeout);
  }

  async rpc<T = unknown>(
    name: string,
    args?: Record<string, unknown> | null,
    options?: RpcOptions,
  ): Promise<RepoResult<T>> {
    let query = this.client(options?.timeout ?? "fast").rpc(name, args ?? undefined) as unknown as {
      range(from: number, to: number): typeof query;
    };
    if (options?.range) query = query.range(options.range[0], options.range[1]);
    const { data, error } = (await (query as unknown as PromiseLike<{ data: unknown; error: unknown }>)) ?? {};
    return { data: (data ?? null) as T | null, error: repoError(error) };
  }

  async getHomeCounts(): Promise<{ papers: number; editions: number; institutions: number; jelFields: number }> {
    const sb = this.client();
    const [papers, editions, institutions, jel] = await Promise.all([
      sb.from("mv_paper_facts").select("*", { count: "exact", head: true }),
      sb.from("edition").select("*", { count: "exact", head: true }),
      sb.from("mv_institution_summary").select("*", { count: "exact", head: true }),
      sb.from("mv_global_jel_baseline").select("*", { count: "exact", head: true }).eq("level", "level2"),
    ]);
    return {
      papers: papers.count ?? 0,
      editions: editions.count ?? 0,
      institutions: institutions.count ?? 0,
      jelFields: jel.count ?? 0,
    };
  }

  async getJelBaseline(): Promise<JelBaselineRow[]> {
    return rowsOrThrow<JelBaselineRow>(
      "mv_global_jel_baseline",
      this.client().from("mv_global_jel_baseline").select("level, code, level2, papers, share"),
    );
  }

  async getSeriesIndex(): Promise<SeriesIndexRow[]> {
    return rowsOrThrow<SeriesIndexRow>(
      "series",
      this.client().from("series").select("series_id, name, short_name"),
    );
  }

  async getInstitutionOptions(limit = 200): Promise<InstitutionOptionRow[]> {
    return rowsOrThrow<InstitutionOptionRow>(
      "mv_institution_summary",
      this.client()
        .from("mv_institution_summary")
        .select("institution_id, canonical_name")
        .order("papers", { ascending: false })
        .limit(limit),
    );
  }

  async getAllInstitutionSummaries(): Promise<SitemapInstitutionRow[]> {
    const PAGE = 1000;
    const rows: SitemapInstitutionRow[] = [];
    const sb = this.client("heavy");
    for (let offset = 0; ; offset += PAGE) {
      const page = await rowsOrThrow<SitemapInstitutionRow>(
        "mv_institution_summary",
        sb
          .from("mv_institution_summary")
          .select("institution_id, canonical_name, papers, editions")
          .eq("ror_status", "matched")
          .order("institution_id")
          .range(offset, offset + PAGE - 1),
      );
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows;
  }

  async getEntitySlugInstitutionRows(): Promise<{ institution_id: string; slug: string }[]> {
    return rowsOrThrow<{ institution_id: string; slug: string }>(
      "entity_slug_institution",
      this.client("heavy").from("entity_slug_institution").select("institution_id, slug"),
    );
  }

  async getInstitutionSummaries(options: InstitutionListOptions = {}): Promise<InstitutionSummary[]> {
    const { country, ids, orderBy = "papers", offset, limit, matchedOnly } = options;
    let query = this.client()
      .from("mv_institution_summary")
      .select(INSTITUTION_SUMMARY_COLUMNS);
    if (ids) {
      if (!ids.length) return [];
      query = query.in("institution_id", ids);
    }
    if (country) query = query.eq("country", country);
    if (matchedOnly) query = query.eq("ror_status", "matched");
    query = query.order("papers", { ascending: false });
    if (orderBy === "papers_name") query = query.order("canonical_name");
    if (typeof offset === "number" && typeof limit === "number") {
      query = query.range(offset, offset + limit - 1);
    } else if (typeof limit === "number") {
      query = query.limit(limit);
    }
    return rowsOrThrow<InstitutionSummary>("mv_institution_summary", query);
  }

  async getInstitutionSummaryName(id: string): Promise<string | null> {
    const { data } = await this.client()
      .from("mv_institution_summary")
      .select("canonical_name")
      .eq("institution_id", id)
      .maybeSingle();
    return (data as { canonical_name?: string } | null)?.canonical_name ?? null;
  }

  async getInstitutionBasic(id: string): Promise<InstitutionOptionRow | null> {
    const { data } = await this.client()
      .from("institution")
      .select("institution_id, canonical_name")
      .eq("institution_id", id)
      .maybeSingle();
    return (data as InstitutionOptionRow | null) ?? null;
  }

  async getEditionYears(): Promise<{ year: number }[]> {
    const { data } = await this.client().from("edition").select("year");
    return (data ?? []) as { year: number }[];
  }

  async getEditionWithSeries(
    editionId: string,
  ): Promise<{ edition_id: string; year: number; series: { name: string; short_name: string } | null } | null> {
    const { data } = await this.client()
      .from("edition")
      .select("edition_id, year, series(name, short_name)")
      .eq("edition_id", editionId)
      .maybeSingle();
    return (data as { edition_id: string; year: number; series: { name: string; short_name: string } | null } | null) ?? null;
  }

  async getEditionForStats(editionId: string) {
    const { data } = await this.client()
      .from("edition")
      .select(
        "edition_id, series_id, year, city, country, start_date, end_date, host_institution, website_url, program_url",
      )
      .eq("edition_id", editionId)
      .maybeSingle();
    return (data as import("./types").EditionStatsRow | null) ?? null;
  }

  async getConferencesEditions(): Promise<ConferenceEditionListRow[]> {
    return rowsOrThrow<ConferenceEditionListRow>(
      "edition",
      this.client()
        .from("edition")
        .select(
          "edition_id, series_id, year, city, country, start_date, end_date, cfp_deadline, cfp_status, cfp_verified_at, series(name, short_name)",
        )
        .neq("status", "gone")
        .order("year", { ascending: false }),
    );
  }

  async getLiveEditionsForSitemap(): Promise<EditionSitemapRow[]> {
    return rowsOrThrow<EditionSitemapRow>(
      "edition",
      this.client("heavy")
        .from("edition")
        .select(
          "edition_id, year, series_id, last_scanned_at, start_date, cfp_deadline, cfp_status, cfp_verified_at",
        )
        .neq("status", "gone")
        .order("year", { ascending: false }),
    );
  }

  async getSeriesEditions(seriesId: string): Promise<SeriesEditionRow[]> {
    const { data } = await this.client()
      .from("edition")
      .select(
        "edition_id, year, status, city, country, start_date, end_date, host_institution, website_url, program_url",
      )
      .eq("series_id", seriesId)
      .neq("status", "gone")
      .order("year");
    return (data ?? []) as unknown as SeriesEditionRow[];
  }

  async getSeriesLatestEditions(seriesIds: string[]): Promise<{ series_id: string; edition_id: string }[]> {
    if (!seriesIds.length) return [];
    const { data } = await this.client().rpc("series_latest_edition").in("series_id", seriesIds);
    return (data ?? []) as { series_id: string; edition_id: string }[];
  }

  async getCorpusFallbackEditions(): Promise<CorpusFallbackEditionRow[]> {
    const { data } = await this.client()
      .from("edition")
      .select("edition_id, series_id, year, city, country, start_date, created_at, series(name, short_name)")
      .not("start_date", "is", null)
      .order("start_date", { ascending: false })
      .limit(60);
    return (data ?? []) as unknown as CorpusFallbackEditionRow[];
  }

  async getConferenceSummaries(editionIds?: string[] | null): Promise<ConferenceSummaryRow[]> {
    let query = this.client()
      .from("mv_conference_summary")
      .select("edition_id, papers, institutions");
    if (editionIds) {
      if (!editionIds.length) return [];
      query = query.in("edition_id", editionIds);
    }
    return rowsOrThrow<ConferenceSummaryRow>("mv_conference_summary", query);
  }

  async getConferenceTopInstitutions(
    editionIds: string[],
    limitPerEdition?: number | null,
  ): Promise<ConferenceTopInstitutionRow[]> {
    if (!editionIds.length) return [];
    let query = this.client()
      .from("mv_conference_top_institutions")
      .select("edition_id, institution_id, canonical_name, papers, share")
      .in("edition_id", editionIds)
      .order("papers", { ascending: false });
    if (typeof limitPerEdition === "number") query = query.limit(limitPerEdition);
    return rowsOrThrow<ConferenceTopInstitutionRow>("mv_conference_top_institutions", query);
  }

  async getConferenceJelProfile(editionIds: string[]): Promise<ConferenceJelProfileRow[]> {
    if (!editionIds.length) return [];
    return rowsOrThrow<ConferenceJelProfileRow>(
      "mv_conference_jel_profile",
      this.client()
        .from("mv_conference_jel_profile")
        .select("edition_id, jel_letter, jel_level2, papers")
        .in("edition_id", editionIds),
    );
  }

  async getConferenceOpenness(editionIds: string[]): Promise<OpennessRow[]> {
    if (!editionIds.length) return [];
    return rowsOrThrow<OpennessRow>(
      "mv_conference_openness",
      this.client()
        .from("mv_conference_openness")
        .select(
          "edition_id, papers, inst_n, country_n, jel_n, inst_hhi, country_hhi, jel_hhi, host_share, institution_top3_share, country_top3_share, top_jel, top_jel_share, host_institution, country_breakdown",
        )
        .in("edition_id", editionIds),
    );
  }

  async getJelByConferenceRows(): Promise<JelByConferenceRow[]> {
    const rows = await rowsOrThrow<JelByConferenceRow>(
      "mv_jel_by_conference",
      this.client()
        .from("mv_jel_by_conference")
        .select("jel_level2, papers, edition(series_id, status)")
        .not("jel_level2", "is", null),
    );
    return rows;
  }

  async getRawFileTimestamps(): Promise<{ edition_id: string; captured_at: string | null }[]> {
    return rowsOrThrow(
      "raw_file",
      this.client("heavy")
        .from("raw_file")
        .select("edition_id, captured_at")
        .order("captured_at", { ascending: false }),
    );
  }

  async getExtractionRunTimestamps(): Promise<{ edition_id: string; finished_at: string | null }[]> {
    return rowsOrThrow(
      "extraction_run",
      this.client("heavy")
        .from("extraction_run")
        .select("edition_id, finished_at")
        .order("finished_at", { ascending: false }),
    );
  }

  async getInstitutionCountriesFromSummary(ids: string[]): Promise<CountryRow[]> {
    if (!ids.length) return [];
    return rowsOrThrow<CountryRow>(
      "mv_institution_summary",
      this.client("heavy")
        .from("mv_institution_summary")
        .select("institution_id, country")
        .in("institution_id", ids),
    );
  }

  async getInstitutionCountriesFromBase(ids: string[]): Promise<CountryRow[]> {
    if (!ids.length) return [];
    return rowsOrThrow<CountryRow>(
      "institution",
      this.client("heavy")
        .from("institution")
        .select("institution_id, country")
        .in("institution_id", ids),
    );
  }
}

export type { ConferenceOpenness, JelBaselineRow, JelProfileRow };

import "server-only";
import { env } from "cloudflare:workers";
import { callRpc } from "../../../shared/d1/functions/index";
import { getPaperAuthorsDetailV2, searchPapersV2 } from "../../../shared/d1/functions/v2";
import { D1QuotaError, asD1QuotaError, logD1Quota } from "@/lib/db";
import { instrumentForDiag, markD1Failure } from "@/lib/diag";
import {
  getTable,
  rpcPayload,
  staticSearchEntities,
  staticSearchInstitutions,
} from "@/lib/payloads";
import type { ConferenceOpenness, InstitutionSummary, JelBaselineRow } from "@/lib/types";
import type {
  ConferenceEditionListRow,
  ConferenceJelProfileRow,
  ConferenceSummaryRow,
  ConferenceTopInstitutionRow,
  CorpusFallbackEditionRow,
  CountryRow,
  DataRepository,
  EditionSitemapRow,
  EditionStatsRow,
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
} from "./types";

type D1Stmt = {
  bind(...values: unknown[]): D1Stmt;
  all<T = Record<string, any>>(): Promise<{ results: T[] }>;
  first<T = Record<string, any>>(): Promise<T | null>;
  run(): Promise<unknown>;
};

type D1Like = {
  prepare(sql: string): D1Stmt;
  batch?(stmts: unknown[]): Promise<unknown>;
};

/**
 * Wrap D1 statements so any quota failure is classified (row-read or
 * row-write), logged with the failing SQL label, and rethrown as a sanitized
 * D1QuotaError instead of leaking Cloudflare's raw message to the page.
 */
function guardStmt(stmt: D1Stmt, queryLabel: string): D1Stmt {
  const fail = (err: unknown): never => {
    // A missing optional table has a fallback query; anything else taints the response.
    if (!/no such table/.test(String((err as Error)?.message ?? err))) markD1Failure();
    const quota = asD1QuotaError(err, queryLabel);
    if (quota) {
      logD1Quota(quota, err instanceof Error ? err.message : String(err));
      throw quota;
    }
    throw err;
  };
  return {
    bind(...values: unknown[]): D1Stmt {
      return guardStmt(stmt.bind(...values), queryLabel);
    },
    async all<T = Record<string, any>>(): Promise<{ results: T[] }> {
      try {
        return await stmt.all<T>();
      } catch (err) {
        return fail(err);
      }
    },
    async first<T = Record<string, any>>(): Promise<T | null> {
      try {
        return await stmt.first<T>();
      } catch (err) {
        return fail(err);
      }
    },
    async run(): Promise<unknown> {
      try {
        return await stmt.run();
      } catch (err) {
        return fail(err);
      }
    },
  };
}

function guardBinding(db: D1Like, label: string): D1Like {
  return {
    prepare(sql: string): D1Stmt {
      const short = sql.replace(/\s+/g, " ").trim().slice(0, 160);
      return guardStmt(db.prepare(sql), `${label}: ${short}`);
    },
    ...(db.batch ? { batch: (stmts: unknown[]) => db.batch!(stmts) } : {}),
  };
}

function envRecord(): Record<string, unknown> {
  return env as unknown as Record<string, unknown>;
}

/** Slim v2 corpus DB: paper search/sort/FTS only. */
function dbV2(): D1Like {
  const e = envRecord();
  const binding = e.DB_CORPUS as D1Like | undefined;
  if (!binding) throw new Error("D1 backend: DB_CORPUS binding is missing on this Worker");
  return instrumentForDiag(guardBinding(binding, "DB_CORPUS"), e.D1_DIAGNOSTICS === "1");
}

/** Legacy full corpus DB: only a fallback for rare un-precomputed RPC shapes. */
function dbLegacy(): D1Like {
  const e = envRecord();
  const binding = (e.DB_CORPUS_LEGACY ?? e.DB_CORPUS) as D1Like | undefined;
  if (!binding) throw new Error("D1 backend: DB_CORPUS_LEGACY binding is missing on this Worker");
  return instrumentForDiag(guardBinding(binding, "DB_CORPUS_LEGACY"), e.D1_DIAGNOSTICS === "1");
}

function repoError(err: unknown, query?: string): RepoError {
  const quota = asD1QuotaError(err, query);
  if (quota) {
    const named = query
      ? new D1QuotaError(quota.kind, query, quota.rawCode, (quota as Error & { cause?: unknown }).cause)
      : quota;
    logD1Quota(named, err instanceof Error ? err.message : String(err));
    // Sanitized sentinel only: the raw D1 message stays in server logs.
    return { message: `D1_QUOTA_${named.kind.toUpperCase()}`, code: `D1_QUOTA_${named.kind.toUpperCase()}` };
  }
  return { message: err instanceof Error ? err.message : String(err), code: "D1_ERROR" };
}

async function allLegacy<T = Record<string, any>>(sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await dbLegacy().prepare(sql).bind(...params).all<T>();
  return results;
}

async function firstLegacy<T = Record<string, any>>(sql: string, ...params: unknown[]): Promise<T | null> {
  return dbLegacy().prepare(sql).bind(...params).first<T>();
}

function placeholders(n: number): string {
  return new Array(n).fill("?").join(", ");
}

type InstitutionRow = {
  institution_id: string;
  canonical_name: string;
  ror_id?: string | null;
  ror_status?: string | null;
  country?: string | null;
  slug?: string | null;
  papers?: number;
  appearances?: number;
  conferences?: number;
  editions?: number;
};

type EditionRow = {
  edition_id: string;
  series_id: string;
  year: number;
  status?: string;
  city?: string | null;
  country?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  host_institution?: string | null;
  website_url?: string | null;
  program_url?: string | null;
  cfp_deadline?: string | null;
  cfp_status?: string | null;
  cfp_verified_at?: string | null;
  last_scanned_at?: string | null;
  series_name?: string | null;
  series_short_name?: string | null;
};

export class D1Repository implements DataRepository {
  readonly backend = "d1" as const;

  async rpc<T = unknown>(
    name: string,
    args?: Record<string, unknown> | null,
    options?: RpcOptions,
  ): Promise<RepoResult<T>> {
    try {
      const effective = { ...(args ?? {}) };
      if (name === "list_authors" && options?.range) {
        const [from, to] = options.range;
        effective.offset = from;
        effective.limit = to - from + 1;
      }

      // 1) Static ASSETS payloads (0 D1 reads) for default page RPC shapes.
      if (name === "search_entities") {
        const staticRows = await staticSearchEntities(effective);
        if (staticRows !== null) return { data: staticRows as T, error: null };
      }
      if (name === "search_institutions") {
        const staticRows = await staticSearchInstitutions(effective);
        if (staticRows !== null) return { data: staticRows as T, error: null };
      }
      if (name === "list_authors") {
        const rows = (await getTable<Record<string, unknown>[]>("all_authors")) ?? [];
        const offset = Math.max(0, Number(effective.offset ?? 0) || 0);
        const limit = Math.max(1, Math.min(1000, Number(effective.limit ?? 1000) || 1000));
        return { data: rows.slice(offset, offset + limit) as T, error: null };
      }
      if (name !== "bump_rate_limit") {
        const p = await rpcPayload<T>(name, effective);
        if (p.hit) return { data: p.data, error: null };
      }

      // 2) Slim v2 D1 implementations (dynamic search / author detail / search RPCs).
      if (name === "search_papers" || name === "get_edition_papers") {
        const v2args: Record<string, unknown> = { ...effective };
        if (name === "get_edition_papers" && !v2args.p_limit) v2args.p_limit = 20;
        // Normalise legacy institution ids (inst_… / ror_…) to slug identity.
        const inst = v2args.p_institution_id ? String(v2args.p_institution_id) : null;
        if (inst) {
          const rows = (await getTable<{ institution_id: string; slug: string }[]>("slug_institution")) ?? [];
          const hit = rows.find((r) => r.institution_id === inst || r.slug === inst);
          if (hit) v2args.p_institution_id = hit.slug;
        }
        // Supply precomputed totals for single-dimension default listings so
        // the D1 query never scans the whole sort range just to COUNT(*).
        const hasQuery = Boolean(v2args.p_q && String(v2args.p_q).trim());
        const hasYear = v2args.p_year != null && v2args.p_year !== "";
        const jelList = Array.isArray(v2args.p_jel_codes) ? (v2args.p_jel_codes as string[]).map(String) : [];
        const noOther =
          !hasQuery && !hasYear && !v2args.p_series_id &&
          !(v2args.p_edition_id && (v2args.p_institution_id || jelList.length)) &&
          !(v2args.p_institution_id && (v2args.p_edition_id || jelList.length)) &&
          !(jelList.length && (v2args.p_edition_id || v2args.p_institution_id));
        if (noOther && v2args.p_edition_id) {
          const counts = (await getTable<Record<string, number>>("edition_paper_counts")) ?? {};
          const n = counts[String(v2args.p_edition_id)];
          if (n !== undefined) v2args.p_known_total = n;
        } else if (noOther && v2args.p_institution_id) {
          const counts = (await getTable<Record<string, number>>("institution_paper_counts")) ?? {};
          const n = counts[String(v2args.p_institution_id)];
          if (n !== undefined) v2args.p_known_total = n;
        } else if (noOther && jelList.length === 1) {
          const code = jelList[0].toUpperCase();
          const counts = (await getTable<Record<string, number>>("jel_code_counts")) ?? {};
          if (code.length === 3 && counts[code] !== undefined) {
            v2args.p_known_total = counts[code];
          } else if (code.length <= 2) {
            let sum = 0;
            let found = false;
            for (const [k, n] of Object.entries(counts)) {
              if (k.startsWith(code)) { sum += Number(n); found = true; }
            }
            if (found) v2args.p_known_total = sum;
          }
        }
        const data = await searchPapersV2(dbV2() as never, v2args);
        return { data: data as T, error: null };
      }
      if (name === "get_paper_authors_detail") {
        const data = await getPaperAuthorsDetailV2(dbV2() as never, effective);
        return { data: data as T, error: null };
      }

      // 3) Legacy full corpus fallback for the remaining precomputed/rare RPCs.
      const data = (await callRpc(dbLegacy() as never, name, effective)) as T;
      return { data: data ?? null, error: null };
    } catch (err) {
      return { data: null, error: repoError(err, name) };
    }
  }

  // ---- static table-backed repository methods -------------------------------
  async getHomeCounts(): Promise<{ papers: number; editions: number; institutions: number; jelFields: number }> {
    const t = await getTable<{ papers: number; editions: number; institutions: number; jelFields: number }>("home_counts");
    if (t) return t;
    const [papers, editions, institutions, jel] = await Promise.all([
      firstLegacy<{ n: number }>("SELECT COUNT(*) AS n FROM mv_paper_facts"),
      firstLegacy<{ n: number }>("SELECT COUNT(*) AS n FROM edition"),
      firstLegacy<{ n: number }>("SELECT COUNT(*) AS n FROM mv_institution_summary"),
      firstLegacy<{ n: number }>("SELECT COUNT(*) AS n FROM mv_global_jel_baseline WHERE level = 'level2'"),
    ]);
    return {
      papers: Number(papers?.n ?? 0),
      editions: Number(editions?.n ?? 0),
      institutions: Number(institutions?.n ?? 0),
      jelFields: Number(jel?.n ?? 0),
    };
  }

  async getJelBaseline(): Promise<JelBaselineRow[]> {
    const t = await getTable<JelBaselineRow[]>("jel_baseline");
    if (t) return t;
    const rows = await allLegacy<Record<string, any>>(
      "SELECT level, code, level2, papers, share FROM mv_global_jel_baseline ORDER BY level, code",
    );
    return rows.map((r) => ({
      level: r.level,
      code: r.code,
      level2: r.level2 ?? null,
      papers: Number(r.papers),
      share: Number(r.share),
    }));
  }

  async getSeriesIndex(): Promise<SeriesIndexRow[]> {
    const t = await getTable<SeriesIndexRow[]>("series_index");
    if (t) return t;
    return allLegacy<SeriesIndexRow>("SELECT series_id, name, short_name FROM series ORDER BY series_id");
  }

  private async institutionRows(): Promise<InstitutionRow[]> {
    return (await getTable<InstitutionRow[]>("institutions")) ?? [];
  }

  async getInstitutionOptions(limit = 200): Promise<InstitutionOptionRow[]> {
    const rows = await this.institutionRows();
    if (rows.length) {
      return rows
        .filter((r) => (r.papers ?? 0) > 0 && (r.ror_status ? r.ror_status === "matched" : Boolean(r.ror_id)))
        .sort((a, b) => Number(b.papers ?? 0) - Number(a.papers ?? 0))
        .slice(0, limit)
        .map((r) => ({ institution_id: r.institution_id, canonical_name: r.canonical_name }));
    }
    return allLegacy<InstitutionOptionRow>(
      "SELECT institution_id, canonical_name FROM mv_institution_summary ORDER BY papers DESC LIMIT ?",
      limit,
    );
  }

  async getAllInstitutionSummaries(): Promise<SitemapInstitutionRow[]> {
    const rows = await this.institutionRows();
    if (rows.length) {
      return rows
        .filter((r) => (r.ror_status ? r.ror_status === "matched" : Boolean(r.ror_id)))
        .slice()
        .sort((a, b) => a.institution_id.localeCompare(b.institution_id))
        .map((r) => ({
          institution_id: r.institution_id,
          canonical_name: r.canonical_name,
          papers: Number(r.papers ?? 0),
          editions: Number(r.editions ?? 0),
        }));
    }
    const legacy = await allLegacy<Record<string, any>>(
      "SELECT institution_id, canonical_name, papers, editions FROM mv_institution_summary WHERE ror_status = 'matched' ORDER BY institution_id",
    );
    return legacy.map((r) => ({
      institution_id: r.institution_id,
      canonical_name: r.canonical_name,
      papers: Number(r.papers ?? 0),
      editions: Number(r.editions ?? 0),
    }));
  }

  async getEntitySlugInstitutionRows(): Promise<{ institution_id: string; slug: string }[]> {
    const t = await getTable<{ institution_id: string; slug: string }[]>("slug_institution");
    if (t) return t;
    return allLegacy("SELECT institution_id, slug FROM entity_slug_institution");
  }

  async getInstitutionSummaries(options: InstitutionListOptions = {}): Promise<InstitutionSummary[]> {
    const { country, ids, orderBy = "papers", offset, limit, matchedOnly } = options;
    if (ids && !ids.length) return [];
    const rows = await this.institutionRows();
    if (rows.length) {
      let filtered = rows;
      if (ids) {
        const want = new Set(ids);
        filtered = filtered.filter(
          (r) => want.has(r.institution_id) || (r.slug ? want.has(r.slug) : false) || (r.ror_id ? want.has(r.ror_id) : false),
        );
      }
      if (country) filtered = filtered.filter((r) => r.country === country);
      if (matchedOnly) {
        filtered = filtered.filter((r) => (r.ror_status ? r.ror_status === "matched" : Boolean(r.ror_id)));
      }
      filtered = filtered.slice().sort((a, b) =>
        orderBy === "papers_name"
          ? Number(b.papers ?? 0) - Number(a.papers ?? 0) || a.canonical_name.localeCompare(b.canonical_name)
          : Number(b.papers ?? 0) - Number(a.papers ?? 0),
      );
      const start = typeof offset === "number" ? offset : 0;
      const sliced = typeof limit === "number" ? filtered.slice(start, start + limit) : filtered.slice(start);
      return sliced.map((r) => ({
        institution_id: r.institution_id,
        canonical_name: r.canonical_name,
        ror_id: r.ror_id ?? null,
        country: r.country ?? null,
        papers: Number(r.papers ?? 0),
        appearances: Number(r.appearances ?? 0),
        conferences: Number(r.conferences ?? 0),
        editions: Number(r.editions ?? 0),
      }));
    }
    return [];
  }

  async getInstitutionSummaryName(id: string): Promise<string | null> {
    const rows = await this.institutionRows();
    const row = rows.find((r) => r.institution_id === id || r.slug === id || r.ror_id === id);
    if (row) return row.canonical_name;
    const legacy = await firstLegacy<{ canonical_name: string }>(
      "SELECT canonical_name FROM mv_institution_summary WHERE institution_id = ?",
      id,
    );
    return legacy?.canonical_name ?? null;
  }

  async getInstitutionBasic(id: string): Promise<InstitutionOptionRow | null> {
    const rows = await this.institutionRows();
    const row = rows.find((r) => r.institution_id === id || r.slug === id || r.ror_id === id);
    if (row) return { institution_id: row.institution_id, canonical_name: row.canonical_name };
    return firstLegacy<InstitutionOptionRow>(
      "SELECT institution_id, canonical_name FROM institution WHERE institution_id = ?",
      id,
    );
  }

  private async editionRows(): Promise<EditionRow[]> {
    return (await getTable<EditionRow[]>("editions")) ?? [];
  }

  async getEditionYears(): Promise<{ year: number }[]> {
    const rows = await this.editionRows();
    if (rows.length) return [...new Set(rows.map((r) => Number(r.year)))].sort((a, b) => b - a).map((year) => ({ year }));
    return [];
  }

  async getEditionWithSeries(
    editionId: string,
  ): Promise<{ edition_id: string; year: number; series: { name: string; short_name: string } | null } | null> {
    const row = (await this.editionRows()).find((r) => r.edition_id === editionId);
    if (!row) return null;
    return {
      edition_id: row.edition_id,
      year: Number(row.year),
      series: row.series_name ? { name: row.series_name, short_name: row.series_short_name ?? row.series_name } : null,
    };
  }

  async getEditionForStats(editionId: string): Promise<EditionStatsRow | null> {
    const row = (await this.editionRows()).find((r) => r.edition_id === editionId);
    if (!row) return null;
    return {
      edition_id: row.edition_id,
      series_id: row.series_id,
      year: Number(row.year),
      city: row.city ?? null,
      country: row.country ?? null,
      start_date: row.start_date ?? null,
      end_date: row.end_date ?? null,
      host_institution: row.host_institution ?? null,
      website_url: row.website_url ?? null,
      program_url: row.program_url ?? null,
    };
  }

  async getConferencesEditions(): Promise<ConferenceEditionListRow[]> {
    const rows = (await this.editionRows()).filter((r) => r.status !== "gone");
    if (rows.length) {
      return rows
        .slice()
        .sort((a, b) => Number(b.year) - Number(a.year))
        .map((r) => ({
          edition_id: r.edition_id,
          series_id: r.series_id,
          year: Number(r.year),
          city: r.city ?? null,
          country: r.country ?? null,
          start_date: r.start_date ?? null,
          end_date: r.end_date ?? null,
          cfp_deadline: r.cfp_deadline ?? null,
          cfp_status: r.cfp_status ?? null,
          cfp_verified_at: r.cfp_verified_at ?? null,
          series: r.series_name ? { name: r.series_name, short_name: r.series_short_name ?? r.series_name } : null,
        }));
    }
    return [];
  }

  async getLiveEditionsForSitemap(): Promise<EditionSitemapRow[]> {
    const rows = (await this.editionRows()).filter((r) => r.status !== "gone");
    return rows
      .slice()
      .sort((a, b) => Number(b.year) - Number(a.year))
      .map((r) => ({
        edition_id: r.edition_id,
        year: Number(r.year),
        series_id: r.series_id,
        last_scanned_at: r.last_scanned_at ?? null,
        start_date: r.start_date ?? null,
        cfp_deadline: r.cfp_deadline ?? null,
        cfp_status: r.cfp_status ?? null,
        cfp_verified_at: r.cfp_verified_at ?? null,
      }));
  }

  async getSeriesEditions(seriesId: string): Promise<SeriesEditionRow[]> {
    const map = (await getTable<Record<string, SeriesEditionRow[]>>("series_editions")) ?? {};
    if (map[seriesId]) return map[seriesId];
    return [];
  }

  async getSeriesLatestEditions(seriesIds: string[]): Promise<{ series_id: string; edition_id: string }[]> {
    if (!seriesIds.length) return [];
    const rows = (await getTable<{ series_id: string; edition_id: string }[]>("series_latest_editions")) ?? [];
    if (rows.length) {
      const want = new Set(seriesIds);
      return rows.filter((r) => want.has(r.series_id));
    }
    return [];
  }

  async getCorpusFallbackEditions(): Promise<CorpusFallbackEditionRow[]> {
    const rows = await getTable<CorpusFallbackEditionRow[]>("corpus_fallback_editions");
    if (rows) return rows;
    return [];
  }

  async getConferenceSummaries(editionIds?: string[] | null): Promise<ConferenceSummaryRow[]> {
    if (editionIds && !editionIds.length) return [];
    const rows = (await getTable<ConferenceSummaryRow[]>("conference_summaries")) ?? [];
    if (rows.length) {
      if (!editionIds) return rows;
      const want = new Set(editionIds);
      return rows.filter((r) => want.has(r.edition_id));
    }
    return [];
  }

  async getConferenceTopInstitutions(
    editionIds: string[],
    limitPerEdition?: number | null,
  ): Promise<ConferenceTopInstitutionRow[]> {
    if (!editionIds.length) return [];
    const rows = (await getTable<ConferenceTopInstitutionRow[]>("conference_top_institutions")) ?? [];
    const want = new Set(editionIds);
    const filtered = rows.filter((r) => want.has(r.edition_id));
    if (typeof limitPerEdition !== "number") return filtered;
    const byEd = new Map<string, ConferenceTopInstitutionRow[]>();
    for (const row of filtered) {
      const list = byEd.get(row.edition_id) ?? [];
      if (list.length < limitPerEdition) list.push(row);
      byEd.set(row.edition_id, list);
    }
    return [...byEd.values()].flat();
  }

  async getConferenceJelProfile(editionIds: string[]): Promise<ConferenceJelProfileRow[]> {
    if (!editionIds.length) return [];
    const rows = (await getTable<ConferenceJelProfileRow[]>("conference_jel_profile")) ?? [];
    const want = new Set(editionIds);
    return rows.filter((r) => want.has((r as unknown as { edition_id: string }).edition_id));
  }

  async getConferenceOpenness(editionIds: string[]): Promise<OpennessRow[]> {
    if (!editionIds.length) return [];
    const rows = (await getTable<OpennessRow[]>("conference_openness")) ?? [];
    const want = new Set(editionIds);
    return rows.filter((r) => want.has((r as unknown as { edition_id: string }).edition_id));
  }

  async getJelByConferenceRows(): Promise<JelByConferenceRow[]> {
    return (await getTable<JelByConferenceRow[]>("jel_by_conference")) ?? [];
  }

  async getRawFileTimestamps(): Promise<{ edition_id: string; captured_at: string | null }[]> {
    return [];
  }

  async getExtractionRunTimestamps(): Promise<{ edition_id: string; finished_at: string | null }[]> {
    return [];
  }

  async getInstitutionCountriesFromSummary(ids: string[]): Promise<CountryRow[]> {
    if (!ids.length) return [];
    const rows = await this.institutionRows();
    const want = new Set(ids);
    return rows
      .filter((r) => want.has(r.institution_id) || (r.slug ? want.has(r.slug) : false) || (r.ror_id ? want.has(r.ror_id) : false))
      .map((r) => ({ institution_id: r.institution_id, country: r.country ?? null }));
  }

  async getInstitutionCountriesFromBase(ids: string[]): Promise<CountryRow[]> {
    if (!ids.length) return [];
    const rows = await this.institutionRows();
    const want = new Set(ids);
    return rows
      .filter((r) => want.has(r.institution_id) || (r.ror_id ? want.has(r.ror_id) : false))
      .map((r) => ({ institution_id: r.institution_id, country: r.country ?? null }));
  }
}

export type { ConferenceOpenness, JelBaselineRow };

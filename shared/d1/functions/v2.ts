import { type AnyRow, type DB, clamp, parseJsonArray, placeholders, searchWords } from "./shared";

/**
 * Phase 2 slim D1 (`econ-conf-corpus-v2`) query implementations.
 *
 * Tables: paper_search (slug identity, scalar jel_code, embedded authors_detail),
 * paper_institution_sort / paper_edition_sort / paper_jel_sort (narrow
 * WITHOUT ROWID covering sort tables using integer paper_rowid), and paper_fts
 * (external-content FTS5 over paper_search.search_text).
 *
 * Read-amplification rules for every listing path:
 *  - never select all paper_search columns (explicit rendered columns only);
 *  - the WHERE + ORDER BY + LIMIT page is an index walk (no temp B-tree sort);
 *  - totals come from `paper_listing_totals` / the static count tables; any
 *    remaining dynamic/filter count is memoised per isolate and only computed
 *    once (never a bare per-view scan on the default listing paths).
 */

type V2Row = {
  paper_id: string;
  edition_id: string;
  series_id: string | null;
  series_name: string | null;
  year: number | null;
  title: string | null;
  session_name: string | null;
  authors: string | null;
  institutions: string | null;
  institution_slugs: string | null;
  jel_code: string | null;
  authors_detail: string | null;
};

/** Only the columns the page/API renders — never paper_search.search_text. */
const PAPER_COLUMNS =
  "p.paper_id, p.edition_id, p.series_id, p.series_name, p.year, p.title, p.session_name, " +
  "p.authors, p.institutions, p.institution_slugs, p.jel_code, p.authors_detail";

function shapeRow(row: V2Row, total: number): AnyRow {
  const slugs = (parseJsonArray(row.institution_slugs) ?? []).filter((s): s is string => typeof s === "string" && Boolean(s));
  const jel = row.jel_code ? [row.jel_code] : [];
  let detail: AnyRow[] = [];
  try {
    detail = JSON.parse(row.authors_detail || "[]");
  } catch {
    detail = [];
  }
  return {
    paper_id: row.paper_id,
    title: row.title,
    edition_id: row.edition_id,
    series_id: row.series_id,
    series_name: row.series_name,
    year: Number(row.year),
    session_name: row.session_name,
    authors: row.authors,
    institutions: row.institutions,
    // The slim schema uses slugs as identity. Keep legacy field names so the
    // existing UI/type contracts keep working without a second mapping table.
    institution_ids: slugs,
    institution_slugs: Object.fromEntries(slugs.map((s) => [s, s])),
    jel_codes: jel,
    authors_detail: detail,
    total,
  };
}

function normalizeJelCodes(input: unknown): string[] {
  const arr = Array.isArray(input) ? input : input == null ? [] : [input];
  return arr
    .map((c) => String(c ?? "").trim().toUpperCase())
    .filter(Boolean);
}

function jelSql(alias: string, codes: string[], params: unknown[]): string | null {
  if (!codes.length) return null;
  const ors: string[] = [];
  for (const c of codes) {
    if (c.length <= 2) {
      ors.push(`${alias}.jel_code LIKE ?`);
      params.push(`${c}%`);
    } else {
      ors.push(`${alias}.jel_code = ?`);
      params.push(c);
    }
  }
  return `(${ors.join(" OR ")})`;
}

type Filters = {
  editionId: string | null;
  seriesId: string | null;
  year: number | null;
  institution: string | null;
  jelCodes: string[];
};

function parseFilters(args: Record<string, any>): Filters {
  const yearRaw = args.p_year;
  const year = yearRaw == null || yearRaw === "" ? null : Number(yearRaw);
  return {
    editionId: args.p_edition_id ? String(args.p_edition_id) : null,
    seriesId: args.p_series_id ? String(args.p_series_id) : null,
    year: year !== null && Number.isFinite(year) ? year : null,
    institution: args.p_institution_id ? String(args.p_institution_id) : null,
    jelCodes: normalizeJelCodes(args.p_jel_codes),
  };
}

/** Build WHERE clauses against `paper_search p`. */
function buildFilters(f: Filters, opts: { skipInstitution?: boolean; skipEdition?: boolean; skipJel?: boolean } = {}): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (f.editionId && !opts.skipEdition) {
    clauses.push("p.edition_id = ?");
    params.push(f.editionId);
  }
  if (f.seriesId) {
    clauses.push("p.series_id = ?");
    params.push(f.seriesId);
  }
  if (f.year !== null && !(opts.skipEdition && f.editionId)) {
    clauses.push("p.year = ?");
    params.push(f.year);
  }
  if (f.institution && !opts.skipInstitution) {
    clauses.push("EXISTS (SELECT 1 FROM json_each(p.institution_slugs) WHERE value = ?)");
    params.push(f.institution);
  }
  if (f.jelCodes.length && !opts.skipJel) {
    const j = jelSql("p", f.jelCodes, params);
    if (j) clauses.push(j);
  }
  return { clauses, params };
}

function whereSql(clauses: string[]): string {
  return clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
}

function ftsQuery(words: string[]): string | null {
  // Split where the index's tokenizer splits (anything but letters and digits),
  // so "quiroz-brown" or "o'brien" match as adjacent words. Deleting the
  // punctuation instead produced a token the index never holds.
  const terms = words
    .map((w) => w.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).join(" "))
    .filter(Boolean)
    .map((phrase) => `"${phrase}"*`);
  return terms.length ? terms.join(" AND ") : null;
}

// ---- totals ----------------------------------------------------------------
// The default listing paths (single JEL / institution / edition, with optional
// year) read a precomputed total from paper_listing_totals (migration 0002) or
// the static count payloads (web/lib/repository/d1.ts passes p_known_total).
// No COUNT(*) runs on those request paths. Combined / full-text filter counts
// are memoised for a short window per isolate (the edge response cache handles
// repeat requests before they ever reach here); the TTL matches the listing
// revalidation window.
const COUNT_TTL_MS = 10 * 60 * 1000;
const MAX_COUNT_ENTRIES = 1024;
const countMemo = new Map<string, { n: number; expires: number }>();

async function memoizedCount(db: DB, memoKey: string, sql: string, params: unknown[]): Promise<number> {
  const now = Date.now();
  const hit = countMemo.get(memoKey);
  if (hit && hit.expires > now) return hit.n;
  const row = await db.prepare(sql).bind(...params).first<{ n: number }>();
  const n = Number(row?.n ?? 0);
  if (countMemo.size >= MAX_COUNT_ENTRIES) {
    const oldest = countMemo.keys().next().value;
    if (oldest !== undefined) countMemo.delete(oldest);
  }
  countMemo.set(memoKey, { n, expires: now + COUNT_TTL_MS });
  return n;
}

async function precomputedTotal(
  db: DB,
  scope: "jel" | "institution" | "edition" | "year",
  key: string,
  year: number | null,
): Promise<number | null> {
  try {
    const row = await db
      .prepare("SELECT n FROM paper_listing_totals WHERE scope = ? AND key = ? AND year = ?")
      .bind(scope, key, year === null ? -9999 : year)
      .first<{ n: number }>();
    return row ? Number(row.n) : null;
  } catch {
    // Migration 0002 may not be applied yet; callers fall back to memoizedCount.
    return null;
  }
}

async function resolveTotal(
  db: DB,
  args: {
    knownTotal: number | null;
    scope?: "jel" | "institution" | "edition" | "year";
    key?: string;
    year?: number | null;
    memoKey: string;
    countSql: string;
    countParams: unknown[];
  },
): Promise<number> {
  const { knownTotal, scope, key, year = null, memoKey, countSql, countParams } = args;
  if (knownTotal !== null && Number.isFinite(knownTotal) && knownTotal >= 0) return knownTotal;
  if (scope && key) {
    const total = await precomputedTotal(db, scope, key, year);
    if (total !== null) return total;
  }
  return memoizedCount(db, memoKey, countSql, countParams);
}

/**
 * A JEL filter inside a conference or an institution, driven from
 * `paper_filter_sort` (migration 0003) so only matching rows are read.
 * Returns null when the table has not been created yet.
 */
async function searchByJel(
  db: DB,
  f: Filters,
  limit: number,
  offset: number,
): Promise<AnyRow[] | null> {
  const scope = f.institution ? "institution" : "edition";
  const clauses = ["s.scope = ?", "s.key = ?"];
  const params: unknown[] = [scope, f.institution ?? f.editionId];
  const ranges: string[] = [];
  for (const c of f.jelCodes) {
    if (c.length <= 2) {
      ranges.push("(s.jel_code >= ? AND s.jel_code < ?)");
      params.push(c, c.slice(0, -1) + String.fromCharCode(c.charCodeAt(c.length - 1) + 1));
    } else {
      ranges.push("s.jel_code = ?");
      params.push(c);
    }
  }
  clauses.push(ranges.length === 1 ? ranges[0] : `(${ranges.join(" OR ")})`);
  if (f.year !== null) {
    clauses.push("s.year = ?");
    params.push(f.year);
  }
  if (f.institution && f.editionId) {
    clauses.push("s.edition_id = ?");
    params.push(f.editionId);
  }
  let from = "paper_filter_sort s";
  if (f.seriesId) {
    from += " CROSS JOIN paper_search p ON p.id = s.paper_rowid";
    clauses.push("p.series_id = ?");
    params.push(f.seriesId);
  }
  const where = whereSql(clauses);
  try {
    const total = await memoizedCount(
      db, `filter|${from}|${where}|${JSON.stringify(params)}`, `SELECT COUNT(*) AS n FROM ${from} ${where}`, params);
    if (!total) return [];
    const { results } = await db
      .prepare(
        `WITH page AS MATERIALIZED (
           SELECT s.paper_rowid FROM ${from} ${where}
           ORDER BY s.year DESC, s.edition_id, s.title, s.paper_rowid
           LIMIT ? OFFSET ?
         )
         SELECT ${PAPER_COLUMNS} FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid`,
      )
      .bind(...params, limit, offset)
      .all<V2Row>();
    return results.map((r) => shapeRow(r, total));
  } catch (error) {
    if (/no such table: paper_filter_sort/.test(String((error as Error)?.message ?? error))) return null;
    throw error;
  }
}

/**
 * `search_papers` on the slim v2 schema. Handles the default single-dimension
 * paths with narrow sort-table CTEs (edition, institution, exact JEL) and uses
 * FTS5 candidates / bounded join paths for text and combined filters.
 */
export async function searchPapersV2(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const f = parseFilters(args);
  const q = args.p_q == null ? "" : String(args.p_q).trim();
  const words = q ? searchWords(q) : [];
  const limit = clamp(args.p_limit, 50, 1, 500);
  const offset = Math.max(0, Number(args.p_offset ?? 0) || 0);
  const knownTotal = args.p_known_total == null || args.p_known_total === "" ? null : Number(args.p_known_total);

  // ---- FTS / text-qualified search ------------------------------------
  if (words.length && q) {
    const match = ftsQuery(words);
    if (!match) return [];
    const { clauses, params } = buildFilters(f);
    const where = whereSql(clauses);
    const filtersParams = params;
    const total = await resolveTotal(db, {
      knownTotal: null,
      memoKey: `fts|${match}|${where}|${JSON.stringify(filtersParams)}`,
      countSql:
        `WITH hits AS MATERIALIZED (SELECT rowid FROM paper_fts WHERE paper_fts MATCH ?)
         SELECT COUNT(*) AS n FROM hits CROSS JOIN paper_search p ON p.id = hits.rowid ${where}`,
      countParams: [match, ...filtersParams],
    });
    if (!total) return [];
    const { results } = await db
      .prepare(
        `WITH hits AS MATERIALIZED (SELECT rowid FROM paper_fts WHERE paper_fts MATCH ?)
         SELECT ${PAPER_COLUMNS} FROM hits CROSS JOIN paper_search p ON p.id = hits.rowid
         ${where}
         ORDER BY p.year DESC, p.edition_id, p.title, p.id
         LIMIT ? OFFSET ?`,
      )
      .bind(match, ...filtersParams, limit, offset)
      .all<V2Row>();
    return results.map((r) => shapeRow(r, total));
  }

  const exactJel = f.jelCodes.length > 0 && f.jelCodes.every((c) => c.length === 3);
  const singleJel = f.jelCodes.length === 1 && exactJel ? f.jelCodes[0] : null;

  if (f.jelCodes.length && (f.institution || f.editionId)) {
    const rows = await searchByJel(db, f, limit, offset);
    if (rows) return rows;
  }

  // ---- edition-only path ----------------------------------------------
  if (f.editionId && !f.institution && !f.jelCodes.length) {
    // series is implied by edition; if a caller passes a conflicting series we
    // still verify it through paper_search (generic path below).
    if (!f.seriesId) {
      const countClauses = ["s.edition_id = ?"];
      const countParams: unknown[] = [f.editionId];
      if (f.year !== null) {
        countClauses.push("s.year = ?");
        countParams.push(f.year);
      }
      const total = await resolveTotal(db, {
        knownTotal,
        scope: "edition",
        key: f.editionId,
        year: f.year,
        memoKey: `edition|${f.editionId}|${f.year ?? ""}`,
        countSql: `SELECT COUNT(*) AS n FROM paper_edition_sort s ${whereSql(countClauses)}`,
        countParams,
      });
      if (!total) return [];
      const { results } = await db
        .prepare(
          `WITH page AS MATERIALIZED (
             SELECT s.paper_rowid FROM paper_edition_sort s ${whereSql(countClauses)}
             ORDER BY s.year DESC, s.title, s.paper_rowid
             LIMIT ? OFFSET ?
           )
           SELECT ${PAPER_COLUMNS} FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid`,
        )
        .bind(...countParams, limit, offset)
        .all<V2Row>();
      return results.map((r) => shapeRow(r, total));
    }
  }

  // ---- institution-only path ------------------------------------------
  if (f.institution && !f.editionId && !f.jelCodes.length && !f.seriesId) {
    const countClauses = ["s.institution_slug = ?"];
    const countParams: unknown[] = [f.institution];
    if (f.year !== null) {
      countClauses.push("s.year = ?");
      countParams.push(f.year);
    }
    const total = await resolveTotal(db, {
      knownTotal,
      scope: "institution",
      key: f.institution,
      year: f.year,
      memoKey: `institution|${f.institution}|${f.year ?? ""}`,
      countSql: `SELECT COUNT(*) AS n FROM paper_institution_sort s ${whereSql(countClauses)}`,
      countParams,
    });
    if (!total) return [];
    const { results } = await db
      .prepare(
        `WITH page AS MATERIALIZED (
           SELECT s.paper_rowid FROM paper_institution_sort s ${whereSql(countClauses)}
           ORDER BY s.year DESC, s.edition_id, s.title, s.paper_rowid
           LIMIT ? OFFSET ?
         )
         SELECT ${PAPER_COLUMNS} FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid`,
      )
      .bind(...countParams, limit, offset)
      .all<V2Row>();
    return results.map((r) => shapeRow(r, total));
  }

  // ---- exact single JEL path (all years or one year) ------------------
  if (singleJel && !f.editionId && !f.institution && !f.seriesId) {
    const countClauses = ["s.jel_code = ?"];
    const countParams: unknown[] = [singleJel];
    if (f.year !== null) {
      countClauses.push("s.year = ?");
      countParams.push(f.year);
    }
    const total = await resolveTotal(db, {
      knownTotal,
      scope: "jel",
      key: singleJel,
      year: f.year,
      memoKey: `jel|${singleJel}|${f.year ?? ""}`,
      countSql: `SELECT COUNT(*) AS n FROM paper_jel_sort s ${whereSql(countClauses)}`,
      countParams,
    });
    if (!total) return [];
    const { results } = await db
      .prepare(
        `WITH page AS MATERIALIZED (
           SELECT s.paper_rowid FROM paper_jel_sort s ${whereSql(countClauses)}
           ORDER BY s.year DESC, s.edition_id, s.title, s.paper_rowid
           LIMIT ? OFFSET ?
         )
         SELECT ${PAPER_COLUMNS} FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid`,
      )
      .bind(...countParams, limit, offset)
      .all<V2Row>();
    return results.map((r) => shapeRow(r, total));
  }

  // ---- generic bounded path -------------------------------------------
  // Pick the narrowest available driving table, then apply the remaining
  // predicates against paper_search p. All listings share the global order
  // (year DESC, edition_id, title).
  let joinSql: string;
  let clauses: string[];
  let params: unknown[];
  let orderBy: string;
  const pf = buildFilters(f);

  if (f.editionId && !f.institution) {
    const base: unknown[] = [f.editionId];
    const j = ["s.edition_id = ?"];
    if (f.year !== null) {
      j.push("s.year = ?");
      base.push(f.year);
    }
    const extra = buildFilters(f, { skipEdition: true });
    joinSql = "paper_edition_sort s CROSS JOIN paper_search p ON p.id = s.paper_rowid";
    clauses = [...j, ...extra.clauses];
    params = [...base, ...extra.params];
    orderBy = "s.year DESC, s.edition_id, s.title, s.paper_rowid";
  } else if (f.institution) {
    const base: unknown[] = [f.institution];
    const j = ["s.institution_slug = ?"];
    if (f.year !== null) {
      j.push("s.year = ?");
      base.push(f.year);
    }
    const extra = buildFilters(f, { skipInstitution: true, skipEdition: false });
    joinSql = "paper_institution_sort s CROSS JOIN paper_search p ON p.id = s.paper_rowid";
    clauses = [...j, ...extra.clauses];
    params = [...base, ...extra.params];
    orderBy = "s.year DESC, s.edition_id, s.title, s.paper_rowid";
  } else if (singleJel) {
    const extra = buildFilters(f, { skipJel: true });
    joinSql = "paper_jel_sort s CROSS JOIN paper_search p ON p.id = s.paper_rowid";
    clauses = ["s.jel_code = ?", ...extra.clauses];
    params = [singleJel, ...extra.params];
    orderBy = "s.year DESC, s.edition_id, s.title, s.paper_rowid";
  } else if (f.jelCodes.length && f.jelCodes.every((c) => c.length <= 2)) {
    // Prefix JEL: derive index ranges for 1/2-char prefixes on the leading
    // key, then filter/sort (static JEL shards normally serve this default).
    const extra = buildFilters(f, { skipJel: true });
    const ranges: string[] = [];
    const rangeParams: unknown[] = [];
    for (const c of f.jelCodes) {
      const upper =
        c.length === 1
          ? String.fromCharCode(c.charCodeAt(0) + 1)
          : `${c[0]}${String.fromCharCode(c.charCodeAt(1) + 1)}`;
      ranges.push("(s.jel_code >= ? AND s.jel_code < ?)");
      rangeParams.push(c, upper);
    }
    joinSql = "paper_jel_sort s CROSS JOIN paper_search p ON p.id = s.paper_rowid";
    clauses = [`(${ranges.join(" OR ")})`, ...extra.clauses];
    params = [...rangeParams, ...extra.params];
    orderBy = "s.year DESC, s.edition_id, s.title, s.paper_rowid";
  } else {
    joinSql = "paper_search p";
    clauses = pf.clauses;
    params = pf.params;
    orderBy = "p.year DESC, p.edition_id, p.title, p.id";
  }

  const where = whereSql(clauses);
  const yearOnly = f.year !== null && !f.editionId && !f.seriesId && !f.institution && !f.jelCodes.length;
  const total = await resolveTotal(db, {
    knownTotal,
    ...(yearOnly ? { scope: "year" as const, key: "all", year: f.year } : {}),
    memoKey: `generic|${joinSql}|${where}|${JSON.stringify(params)}`,
    countSql: `SELECT COUNT(*) AS n FROM ${joinSql} ${where}`,
    countParams: params,
  });
  if (!total) return [];
  const { results } = await db
    .prepare(
      `SELECT ${PAPER_COLUMNS} FROM ${joinSql}
       ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    )
    .bind(...params, limit, offset)
    .all<V2Row>();
  return results.map((r) => shapeRow(r, total));
}

/** `get_paper_authors_detail(p_paper_ids)` on v2 (uses the paper_id UNIQUE index). */
export async function getPaperAuthorsDetailV2(
  db: DB,
  args: Record<string, any> = {},
): Promise<Record<string, AnyRow[]>> {
  const ids = ((args.p_paper_ids ?? []) as unknown[])
    .map((v) => String(v ?? "").trim())
    .filter(Boolean);
  const uniq = [...new Set(ids)];
  const out: Record<string, AnyRow[]> = {};
  for (let i = 0; i < uniq.length; i += 100) {
    const batch = uniq.slice(i, i + 100);
    const { results } = await db
      .prepare(`SELECT paper_id, authors_detail FROM paper_search WHERE paper_id IN (${placeholders(batch.length)})`)
      .bind(...batch)
      .all<{ paper_id: string; authors_detail: string | null }>();
    for (const r of results) {
      try {
        out[r.paper_id] = JSON.parse(r.authors_detail || "[]");
      } catch {
        out[r.paper_id] = [];
      }
    }
  }
  return out;
}

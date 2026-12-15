import {
  type AnyRow,
  type DB,
  clamp,
  likeContains,
  parseJsonArray,
  placeholders,
  searchFold,
  searchWords,
  trigramSimilarity,
} from "./shared";

/** Shared JEL code predicate for `p_jel_codes` (full / 2-char level-2 / 1-char letter). */
export function jelMatches(code: string | null, wanted: string[]): boolean {
  if (!code || !wanted.length) return false;
  for (const c of wanted) {
    if (code === c) return true;
    if (c.length === 2 && code.slice(0, 2) === c) return true;
    if (c.length === 1 && code.slice(0, 1) === c) return true;
  }
  return false;
}

type PaperRowBase = {
  paper_id: string;
  title: string;
  edition_id: string;
  series_id: string;
  series_name: string | null;
  year: number;
  session_name: string;
  authors: string | null;
  institutions: string | null;
  institution_ids: string[] | null;
  jel_codes: string[] | null;
};

function shapeListingRow(row: AnyRow): PaperRowBase {
  return {
    paper_id: row.paper_id,
    title: row.title,
    edition_id: row.edition_id,
    series_id: row.series_id,
    series_name: row.series_name,
    year: Number(row.year),
    session_name: row.session_name,
    authors: row.authors ?? null,
    institutions: row.institutions ?? null,
    institution_ids: parseJsonArray(row.institution_ids),
    jel_codes: parseJsonArray(row.jel_codes),
  };
}

/**
 * `search_papers(...)` — all filtering/paging in SQL (2 queries + enrichment
 * queries only for the returned page; stays far under the Worker subrequest cap).
 */
export async function searchPapers(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const q = (args.p_q ?? null) as string | null;
  const editionId = (args.p_edition_id ?? null) as string | null;
  const seriesId = (args.p_series_id ?? null) as string | null;
  const year = args.p_year == null ? null : Number(args.p_year);
  const jelCodes = ((args.p_jel_codes ?? null) as string[] | null)?.map((c) => String(c).trim().toUpperCase()).filter(Boolean) ?? null;
  const institutionId = (args.p_institution_id ?? null) as string | null;
  const limit = clamp(args.p_limit, 50, 1, 500);
  const offset = Math.max(0, Number(args.p_offset ?? 0) || 0);
  const words = q && q.trim() ? searchWords(q) : [];

  const where: string[] = [];
  const params: unknown[] = [];
  if (editionId) { where.push("f.edition_id = ?"); params.push(editionId); }
  if (seriesId) { where.push("f.series_id = ?"); params.push(seriesId); }
  if (year !== null && Number.isFinite(year)) { where.push("f.year = ?"); params.push(year); }
  if (institutionId) {
    where.push("EXISTS (SELECT 1 FROM mv_paper_institutions mi WHERE mi.paper_id = f.paper_id AND mi.institution_id = ?)");
    params.push(institutionId);
  }
  if (jelCodes && jelCodes.length) {
    const ors: string[] = [];
    for (const c of jelCodes) {
      if (c.length <= 2) { ors.push("j.code LIKE ?"); params.push(`${c}%`); }
      else { ors.push("j.code = ?"); params.push(c); }
    }
    where.push(`EXISTS (SELECT 1 FROM mv_current_paper_jel j WHERE j.paper_id = f.paper_id AND (${ors.join(" OR ")}))`);
  }
  for (const w of words) {
    const pat = likeContains(w);
    where.push(`(l.search_fold_col LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM paper_author a WHERE a.paper_id = f.paper_id AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer')) AND a.search_fold_col LIKE ? ESCAPE '\\'))`);
    params.push(pat, pat);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM mv_paper_facts f JOIN mv_paper_listing l ON l.paper_id = f.paper_id ${whereSql}`)
    .bind(...params)
    .first<{ n: number }>();
  const total = Number(countRow?.n ?? 0);
  if (!total) return [];
  const { results: rows } = await db
    .prepare(
      `SELECT l.*, f.edition_id, f.series_id, f.year
       FROM mv_paper_facts f JOIN mv_paper_listing l ON l.paper_id = f.paper_id
       ${whereSql}
       ORDER BY f.year DESC, f.edition_id, l.title
       LIMIT ? OFFSET ?`,
    )
    .bind(...params, limit, offset)
    .all<AnyRow>();
  const shaped = rows.map((row) => ({
    ...shapeListingRow(row),
    edition_id: row.edition_id,
    series_id: row.series_id,
    year: Number(row.year ?? row.year),
  }));
  const slugs = await institutionSlugMap(db, shaped.flatMap((r) => r.institution_ids ?? []));
  const detail = await authorsDetailFor(db, shaped.map((r) => r.paper_id));
  return shaped.map((r) => ({
    ...r,
    total,
    authors_detail: detail[r.paper_id] ?? [],
    institution_slugs: Object.fromEntries((r.institution_ids ?? []).filter((id) => slugs[id]).map((id) => [id, slugs[id]])),
  }));
}

async function fetchListingRows(db: DB, paperIds: string[]): Promise<PaperRowBase[]> {
  const seen = new Map<string, PaperRowBase>();
  for (let i = 0; i < paperIds.length; i += 50) {
    const batch = paperIds.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT * FROM mv_paper_listing WHERE paper_id IN (${placeholders(batch.length)})`)
      .bind(...batch)
      .all<AnyRow>();
    for (const row of results) {
      const shaped = shapeListingRow(row);
      shaped.series_name = row.series_name ?? (await seriesName(db, row.series_id));
      seen.set(row.paper_id, shaped);
    }
  }
  return [...seen.values()];
}

async function seriesName(db: DB, seriesId: string): Promise<string | null> {
  const row = await db.prepare("SELECT name FROM series WHERE series_id = ?").bind(seriesId).first<{ name: string }>();
  return row?.name ?? null;
}

/** `author_key_of(text)` from v0063: lower(btrim(raw)). */
export function authorKeyOf(raw: string | null | undefined): string {
  return String(raw ?? "").trim().toLowerCase();
}

async function authorsDetailFor(db: DB, paperIds: string[]): Promise<Record<string, AnyRow[]>> {
  if (!paperIds.length) return {};
  const results: { paper_id: string; authors_detail: string }[] = [];
  for (let i = 0; i < paperIds.length; i += 50) {
    const batch = paperIds.slice(i, i + 50);
    const part = await db
      .prepare(`SELECT paper_id, authors_detail FROM mv_edition_paper_rows WHERE paper_id IN (${placeholders(batch.length)})`)
      .bind(...batch)
      .all<{ paper_id: string; authors_detail: string }>();
    results.push(...part.results);
  }
  const out: Record<string, AnyRow[]> = {};
  const authorKeys = new Set<string>();
  const parsed = new Map<string, AnyRow[]>();
  for (const row of results) {
    let arr: AnyRow[] = [];
    try { arr = JSON.parse(row.authors_detail || "[]"); } catch { arr = []; }
    parsed.set(row.paper_id, arr);
    for (const a of arr) authorKeys.add(authorKeyOf(a.name));
  }
  const authors = await authorSlugMap(db, [...authorKeys]);
  const instIds = new Set<string>();
  for (const arr of parsed.values()) for (const a of arr) for (const inst of a.institutions ?? []) instIds.add(inst.id);
  const instSlugs = await institutionSlugMap(db, [...instIds]);
  for (const [paperId, arr] of parsed) {
    out[paperId] = arr.map((a) => ({
      ...a,
      slug: authors[authorKeyOf(a.name)] ?? null,
      institutions: (a.institutions ?? []).map((inst: AnyRow) => ({ ...inst, slug: instSlugs[inst.id] ?? null })),
    }));
  }
  return out;
}

async function institutionSlugMap(db: DB, ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const out: Record<string, string> = {};
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT institution_id, slug FROM entity_slug_institution WHERE institution_id IN (${placeholders(batch.length)})`)
      .bind(...batch)
      .all<{ institution_id: string; slug: string }>();
    for (const r of results) out[r.institution_id] = r.slug;
  }
  return out;
}

async function authorSlugMap(db: DB, keys: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(keys.filter(Boolean))];
  const out: Record<string, string> = {};
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT author_key, slug FROM entity_slug_author WHERE author_key IN (${placeholders(batch.length)})`)
      .bind(...batch)
      .all<{ author_key: string; slug: string }>();
    for (const r of results) out[r.author_key] = r.slug;
  }
  return out;
}

/**
 * `get_edition_papers_compact(...)` — SQL filtering + count + page, returning
 * `{ total, papers }` (same JSON shape as the Postgres function).
 */
export async function getEditionPapersCompact(db: DB, args: Record<string, any> = {}): Promise<{ total: number; papers: AnyRow[] }> {
  const editionId = String(args.p_edition_id ?? "");
  const institutionId = (args.p_institution_id ?? null) as string | null;
  const jelCodes = ((args.p_jel_codes ?? null) as string[] | null)?.map((c) => String(c).trim().toUpperCase()).filter(Boolean) ?? null;
  const q = (args.p_q ?? null) as string | null;
  const words = q && q.trim() ? searchWords(q) : [];
  const limit = clamp(args.p_limit, 500, 1, 500);
  const offset = Math.max(0, Number(args.p_offset ?? 0) || 0);
  const where: string[] = ["l.edition_id = ?"];
  const params: unknown[] = [editionId];
  if (institutionId) {
    where.push("EXISTS (SELECT 1 FROM json_each(l.institution_ids) je WHERE je.value = ?)");
    params.push(institutionId);
  }
  if (jelCodes && jelCodes.length) {
    const ors: string[] = [];
    for (const c of jelCodes) {
      if (c.length <= 2) { ors.push("je.value LIKE ?"); params.push(`${c}%`); }
      else { ors.push("je.value = ?"); params.push(c); }
    }
    where.push(`EXISTS (SELECT 1 FROM json_each(l.jel_codes) je WHERE ${ors.join(" OR ")})`);
  }
  for (const w of words) {
    const pat = likeContains(w);
    where.push(`(l.search_fold_col LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM paper_author a WHERE a.paper_id = l.paper_id AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer')) AND a.search_fold_col LIKE ? ESCAPE '\\'))`);
    params.push(pat, pat);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM mv_paper_listing l ${whereSql}`).bind(...params).first<{ n: number }>();
  const total = Number(countRow?.n ?? 0);
  if (!total) return { total: 0, papers: [] };
  const { results } = await db
    .prepare(`SELECT l.* FROM mv_paper_listing l ${whereSql} ORDER BY l.year DESC, l.edition_id, l.title LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset)
    .all<AnyRow>();
  return {
    total,
    papers: results.map((row) => ({ ...shapeListingRow(row), authors_detail: [], institution_slugs: {} })),
  };
}

/** `get_edition_papers(...)` — first screen capped at `p_limit` with slugs. */
export async function getEditionPapers(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const editionId = String(args.p_edition_id ?? "");
  const institutionId = (args.p_institution_id ?? null) as string | null;
  const jelCodes = ((args.p_jel_codes ?? null) as string[] | null)?.map((c) => String(c).trim().toUpperCase()).filter(Boolean) ?? null;
  const q = (args.p_q ?? null) as string | null;
  const limit = clamp(args.p_limit, 500, 1, 500);
  const offset = Math.max(0, Number(args.p_offset ?? 0) || 0);
  const where: string[] = ["l.edition_id = ?"];
  const params: unknown[] = [editionId];
  if (institutionId) {
    where.push("EXISTS (SELECT 1 FROM json_each(l.institution_ids) je WHERE je.value = ?)");
    params.push(institutionId);
  }
  if (jelCodes && jelCodes.length) {
    const ors: string[] = [];
    for (const c of jelCodes) {
      if (c.length <= 2) { ors.push("je.value LIKE ?"); params.push(`${c}%`); }
      else { ors.push("je.value = ?"); params.push(c); }
    }
    where.push(`EXISTS (SELECT 1 FROM json_each(l.jel_codes) je WHERE ${ors.join(" OR ")})`);
  }
  if (q && q.trim()) {
    const needle = q.trim().toLowerCase();
    where.push("(lower(l.title) LIKE ? OR EXISTS (SELECT 1 FROM paper_author a WHERE a.paper_id = l.paper_id AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer')) AND lower(a.author_name_raw) LIKE ?))");
    params.push(`%${needle}%`, `%${needle}%`);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM mv_paper_listing l ${whereSql}`).bind(...params).first<{ n: number }>();
  const total = Number(countRow?.n ?? 0);
  if (!total) return [];
  const { results } = await db
    .prepare(`SELECT l.* FROM mv_paper_listing l ${whereSql} ORDER BY l.year DESC, l.edition_id, l.title LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset)
    .all<AnyRow>();
  const shaped = results.map(shapeListingRow);
  const slugs = await institutionSlugMap(db, shaped.flatMap((r) => r.institution_ids ?? []));
  return shaped.map((r) => ({
    ...r,
    total,
    authors_detail: [],
    institution_slugs: Object.fromEntries((r.institution_ids ?? []).filter((id) => slugs[id]).map((id) => [id, slugs[id]])),
  }));
}

/** `get_paper_authors_detail(p_paper_ids text[])` → { paper_id: detail[] }. */
export async function getPaperAuthorsDetail(db: DB, args: Record<string, any> = {}): Promise<Record<string, AnyRow[]>> {
  const ids = (args.p_paper_ids ?? []) as string[];
  if (!ids.length) return {};
  return authorsDetailFor(db, ids);
}

/** `search_entities(p_q, p_limit)` using the trigram FTS index for candidates. */
export async function searchEntities(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const term = String(args.p_q ?? "").trim();
  const lterm = term.toLowerCase();
  const limit = clamp(args.p_limit, 20, 1, 100);
  if (!lterm) return [];
  const ids = new Map<string, { type: string; id: string; search_text: string; weight: number }>();
  // Literal substring branch via FTS5 trigram (falls back to LIKE for short/<3 terms).
  if (lterm.length >= 3) {
    try {
      const { results } = await db
        .prepare("SELECT entity_type, entity_id, search_text FROM search_fts_entities WHERE search_fts_entities MATCH ? LIMIT 400")
        .bind(`"${lterm.replace(/"/g, '""')}"`)
        .all<{ entity_type: string; entity_id: string; search_text: string }>();
      for (const r of results) ids.set(`${r.entity_type}|${r.entity_id}`, { type: r.entity_type, id: r.entity_id, search_text: r.search_text, weight: 1 });
    } catch { /* fall through to LIKE */ }
  }
  if (!ids.size && lterm.length >= 1) {
    const pat = likeContains(lterm);
    const { results } = await db
      .prepare("SELECT entity_type, entity_id, search_text FROM mv_search_entities WHERE lower(search_text) LIKE ? ESCAPE '\\' LIMIT 300")
      .bind(pat)
      .all<{ entity_type: string; entity_id: string; search_text: string }>();
    for (const r of results) ids.set(`${r.entity_type}|${r.entity_id}`, { type: r.entity_type, id: r.entity_id, search_text: r.search_text, weight: 1 });
  }
  if (!ids.size) return [];
  const all = [...ids.values()];
  const keyList = all.map((e) => `${e.type}|${e.id}`);
  const metas = new Map<string, AnyRow>();
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50);
    const params = batch.flatMap((e) => [e.type, e.id]);
    // Build OR groups properly.
    const groups: string[] = [];
    for (let j = 0; j < batch.length; j += 1) groups.push("(entity_type = ? AND entity_id = ?)");
    const { results } = await db
      .prepare(`SELECT entity_type, entity_id, label, sublabel, search_text, weight FROM mv_search_entities WHERE ${groups.join(" OR ")}`)
      .bind(...params)
      .all<AnyRow>();
    for (const r of results) metas.set(`${r.entity_type}|${r.entity_id}`, r);
  }
  void keyList;
  const scored = all
    .map((e) => {
      const meta = metas.get(`${e.type}|${e.id}`);
      const searchText = String(meta?.search_text ?? e.search_text).toLowerCase();
      const score = trigramSimilarity(searchText, lterm) + (searchText.startsWith(lterm) ? 0.5 : 0);
      return { meta, score };
    })
    .filter((x): x is { meta: AnyRow; score: number } => Boolean(x.meta))
    .sort((a, b) => b.score - a.score || Number(b.meta.weight ?? 0) - Number(a.meta.weight ?? 0) || String(a.meta.label).localeCompare(String(b.meta.label)))
    .slice(0, limit);
  return scored.map(({ meta, score }) => ({
    entity_type: meta.entity_type,
    entity_id: meta.entity_id,
    label: meta.label,
    sublabel: meta.sublabel,
    score,
    aliases: [],
  }));
}

/** `search_institutions(p_q, p_limit)` — institution name/alias hits. */
export async function searchInstitutions(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const term = String(args.p_q ?? "").trim();
  const limit = clamp(args.p_limit, 20, 1, 100);
  if (!term) return [];
  const pat = likeContains(term.toLowerCase());
  const { results } = await db
    .prepare(
      `SELECT entity_id, label, sublabel FROM mv_search_entities
       WHERE entity_type = 'institution' AND lower(search_text) LIKE ? ESCAPE '\\'
       ORDER BY CASE WHEN lower(search_text) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, weight DESC, label
       LIMIT ?`,
    )
    .bind(pat, `${term.toLowerCase()}%`, limit)
    .all<{ entity_id: string; label: string; sublabel: string }>();
  return results.map((r) => ({ entity_id: r.entity_id, label: r.label, sublabel: r.sublabel, aliases: [] }));
}

/** `get_author_appearances(p_name, p_limit)` — single SQL pass + JS fold check. */
export async function getAuthorAppearances(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const norm = searchFold(args.p_name ?? "");
  const limit = clamp(args.p_limit, 100, 1, 500);
  if (!norm) return [];
  const normInv = norm.split(" ").reverse().join(" ");
  const { results } = await db
    .prepare(
      `SELECT pa.paper_author_id, pa.paper_id, pa.author_name_raw, pa.affiliation_raw,
              pa.search_fold_col AS folded,
              p.title, e.edition_id, se.series_id, se.name AS series_name, e.year, s.name AS session_name,
              (SELECT group_concat(name, '; ') FROM (
                 SELECT DISTINCT i.canonical_name AS name
                 FROM affiliation_match am JOIN institution i ON i.institution_id = am.institution_id
                 WHERE am.paper_author_id = pa.paper_author_id AND am.institution_id IS NOT NULL
                   AND am.status IN ('auto','confirmed')
                   AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am.affiliation_match_id)
                 ORDER BY i.canonical_name)) AS institutions
       FROM paper_author pa
       JOIN paper p ON p.paper_id = pa.paper_id
       JOIN session s ON s.session_id = p.session_id
       JOIN edition e ON e.edition_id = s.edition_id
       JOIN series se ON se.series_id = e.series_id
       WHERE (pa.role IS NULL OR pa.role NOT IN ('discussant','chair','organizer'))
         AND (pa.search_fold_col LIKE ? ESCAPE '\\' OR pa.search_fold_col LIKE ? ESCAPE '\\')`,
    )
    .bind(likeContains(norm), likeContains(normInv))
    .all<AnyRow>();
  const rows = results
    .filter((r) => r.folded === norm || r.folded === normInv || trigramSimilarity(r.folded, norm) >= 0.95 || trigramSimilarity(r.folded, normInv) >= 0.95)
    .sort((a, b) => Number(b.year) - Number(a.year) || String(a.edition_id).localeCompare(String(b.edition_id)) || String(a.title).localeCompare(String(b.title)))
    .slice(0, limit)
    .map((r) => ({
      paper_id: r.paper_id, title: r.title, edition_id: r.edition_id, series_id: r.series_id,
      series_name: r.series_name, year: Number(r.year), session_name: r.session_name,
      author_name_raw: r.author_name_raw, affiliation_raw: r.affiliation_raw, institutions: r.institutions ?? null,
    }));
  return rows;
}

async function approvedInstitutionsForAuthor(db: DB, paperAuthorId: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT i.canonical_name AS name
       FROM affiliation_match am JOIN institution i ON i.institution_id = am.institution_id
       WHERE am.paper_author_id = ? AND am.institution_id IS NOT NULL
         AND am.status IN ('auto','confirmed')
         AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am.affiliation_match_id)
       ORDER BY i.canonical_name`,
    )
    .bind(paperAuthorId)
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

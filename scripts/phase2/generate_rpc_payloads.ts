/**
 * Phase 2 offline: generate static RPC response payload buckets from the local
 * canonical seed (old full schema RPCs) + the slim-v2 local DB (paper search
 * defaults), writing under web/public/payloads/v2/rpc/<name>/<bucket>.json.
 *
 * Run: npx --yes tsx scripts/phase2/generate_rpc_payloads.ts
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, rmSync, writeFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { callRpc } from "../../shared/d1/functions/index.ts";
import { searchPapersV2 } from "../../shared/d1/functions/v2.ts";

const ROOT = process.cwd();
const SEED = path.join(ROOT, "workers/api/src/corpus/seed.sqlite");
const SLIM = "/tmp/slim-v2.sqlite";
const OUT = path.join(ROOT, "web/public/payloads/v2/rpc");

function adapter(sqlite: DatabaseSync): any {
  return {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql);
      const make = (values: unknown[] = []): any => ({
        bind(...next: unknown[]) {
          return make(next);
        },
        async all() {
          return { results: stmt.all(...(values as any[])) };
        },
        async first() {
          return (stmt.get(...(values as any[])) ?? null) as any;
        },
        async run() {
          const r = stmt.run(...(values as any[]));
          return { meta: { changes: Number((r as any).changes ?? 0) } };
        },
      });
      return make();
    },
    async batch() {
      return [];
    },
  };
}

function normalizeValue(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (typeof v === "object") {
    const obj = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      if (obj[key] === undefined) continue;
      out[key] = normalizeValue(obj[key]);
    }
    return out;
  }
  return v;
}

function fnv1a(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const buckets = new Map<string, Map<string, unknown>>();
const stats = new Map<string, { entries: number; bytes: number }>();

function record(name: string, args: Record<string, unknown>, value: unknown): void {
  const canon = JSON.stringify(normalizeValue(args ?? {}));
  const h = fnv1a(canon);
  const key = h.toString(16).padStart(8, "0");
  const bucket = String(h % 32).padStart(2, "0");
  const fileKey = `${name}/${bucket}`;
  let m = buckets.get(fileKey);
  if (!m) {
    m = new Map();
    buckets.set(fileKey, m);
  }
  if (m.has(key)) {
    // extremely rare FNV collision: verify same canonical args not tracked;
    // overwrite is acceptable only if identical; keep first to be deterministic.
    return;
  }
  m.set(key, value);
  const s = stats.get(name) ?? { entries: 0, bytes: 0 };
  s.entries += 1;
  stats.set(name, s);
}

async function main() {
  if (!statSync(SEED)) throw new Error("missing local seed");
  const sqlite = new DatabaseSync(SEED, { readOnly: true });
  const db = adapter(sqlite);
  const slimSqlite = new DatabaseSync(SLIM, { readOnly: true });
  const slimDb = adapter(slimSqlite);

  if (existsDir(OUT)) rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  const all = (sql: string): any[] => sqlite.prepare(sql).all() as any[];
  const subtypes = new Set<string>();
  const editions = all("select edition_id, series_id, year from edition where status <> 'gone' order by edition_id");
  const series = all("select series_id from series order by series_id");
  const slugRows = all("select institution_id, slug from entity_slug_institution order by institution_id");
  const idBySlug = new Map<string, string>();
  const slugById = new Map<string, string>();
  for (const r of slugRows) {
    idBySlug.set(r.slug, r.institution_id);
    slugById.set(r.institution_id, r.slug);
  }
  const baseline = all("select level, code, level2 from mv_global_jel_baseline");
  const jelCodes = new Set<string>();
  for (const row of baseline) {
    if (row.level === "level1" && row.code) jelCodes.add(row.code);
    if (row.level === "level2" && row.level2) jelCodes.add(row.level2);
  }
  // Deep (3-char) leaf codes are reachable via `/jel/<code-slug>` even though the
  // global baseline only carries level-1/level-2 rows. Include the full taxonomy
  // and every JEL code present in the corpus so their pages hit static payloads
  // (0 D1 reads) instead of falling back to legacy full scans.
  for (const row of all("select code from mv_jel_descriptions order by code")) {
    if (row.code) jelCodes.add(String(row.code).toUpperCase());
  }
  for (const row of all("select distinct code from mv_current_paper_jel where code is not null")) {
    if (row.code) jelCodes.add(String(row.code).toUpperCase());
  }
  const codes = [...jelCodes].sort();

  const progress = (label: string, n: number) => console.log(`[rpc] ${label}: ${n}`);

  // ---- simple singletons ----------------------------------------------
  record("get_jel_descriptions", {}, await callRpc(db, "get_jel_descriptions", {}));
  record("get_edition_last_updated", {}, await callRpc(db, "get_edition_last_updated", {}));
  record("get_institution_countries", {}, await callRpc(db, "get_institution_countries", {}));
  record("get_home_deadlines", { p_limit: 6 }, await callRpc(db, "get_home_deadlines", { p_limit: 6 }));
  record("get_home_corpus_cards", { p_limit: 3 }, await callRpc(db, "get_home_corpus_cards", { p_limit: 3 }));

  // ---- editions --------------------------------------------------------
  let n = 0;
  for (const e of editions) {
    const id = e.edition_id;
    record("get_conference_page", { p_edition_id: id }, await callRpc(db, "get_conference_page", { p_edition_id: id }));
    record("get_conference_edition", { p_edition_id: id }, await callRpc(db, "get_conference_edition", { p_edition_id: id }));
    record("get_edition_paper_facets", { p_edition_id: id }, await callRpc(db, "get_edition_paper_facets", { p_edition_id: id }));
    const firstPage = await searchPapersV2(slimDb, { p_edition_id: id, p_offset: 0, p_limit: 20 });
    record("get_edition_papers", { p_edition_id: id, p_limit: 20, p_offset: 0 }, firstPage);
    const apiPage1 = await searchPapersV2(slimDb, {
      p_edition_id: id, p_institution_id: null, p_jel_codes: null, p_q: null, p_offset: 0, p_limit: 20,
    });
    record("search_papers", {
      p_edition_id: id, p_institution_id: null, p_jel_codes: null, p_q: null, p_offset: 0, p_limit: 20,
    }, apiPage1);
    record("similar_conferences", { p_edition_id: id, p_limit: 3 }, await callRpc(db, "similar_conferences", { p_edition_id: id, p_limit: 3 }));
    record("get_edition_common_presenters", { p_edition_id: id, p_limit: 5 }, await callRpc(db, "get_edition_common_presenters", { p_edition_id: id, p_limit: 5 }));
    record("get_conference_wrapped", { p_series: e.series_id, p_year: e.year }, await callRpc(db, "get_conference_wrapped", { p_series: e.series_id, p_year: e.year }));
    n += 1;
    if (n % 20 === 0) console.log(`  editions ${n}/${editions.length}`);
  }
  progress("editions", n);

  // ---- series ----------------------------------------------------------
  n = 0;
  for (const s of series) {
    const id = s.series_id;
    record("get_series_hub", { p_series_id: id }, await callRpc(db, "get_series_hub", { p_series_id: id }));
    record("get_series_distinct_counts", { p_series_id: id }, await callRpc(db, "get_series_distinct_counts", { p_series_id: id }));
    n += 1;
  }
  progress("series", n);

  // ---- deadlines / JEL pages ------------------------------------------
  const deadlineArgs = (code: string | null, closed: boolean) => ({
    p_jel: code, p_include_closed: closed, p_limit: 500,
  });
  for (const code of [null, ...codes]) {
    for (const closed of [false, true]) {
      const args = deadlineArgs(code, closed);
      record("get_deadlines", args, await callRpc(db, "get_deadlines", args));
    }
  }
  progress("deadlines", (codes.length + 1) * 2);

  n = 0;
  for (const code of codes) {
    record("get_jel_subcodes", { p_code: code }, await callRpc(db, "get_jel_subcodes", { p_code: code }));
    record("get_jel_conferences", { p_code: code, p_limit: 100 }, await callRpc(db, "get_jel_conferences", { p_code: code, p_limit: 100 }));
    for (const limit of [1, 20, 500]) {
      const args = { p_code: code, p_limit: limit };
      record("get_jel_institutions", args, await callRpc(db, "get_jel_institutions", args));
    }
    record("get_jel_paper_facets", { p_code: code }, await callRpc(db, "get_jel_paper_facets", { p_code: code }));
    record("get_conferences_by_jel", { p_code: code }, await callRpc(db, "get_conferences_by_jel", { p_code: code }));
    const args = {
      p_jel_codes: [code], p_edition_id: null, p_institution_id: null, p_q: null, p_offset: 0, p_limit: 20,
    };
    const p1 = await searchPapersV2(slimDb, args);
    record("search_papers", args, p1);
    const total = p1.length ? Number(p1[0].total) : 0;
    for (let off = 20; off < total; off += 20) {
      const a2 = { ...args, p_offset: off };
      record("search_papers", a2, await searchPapersV2(slimDb, a2));
    }
    n += 1;
    if (n % 25 === 0) console.log(`  jel ${n}/${codes.length}`);
  }
  progress("jel codes", n);

  // ---- institutions ----------------------------------------------------
  n = 0;
  for (const r of slugRows) {
    const id = r.institution_id;
    const slug = r.slug;
    record("get_institution_page", { p_id: id }, await callRpc(db, "get_institution_page", { p_id: id }));
    record("get_institution_relations", { p_id: id }, await callRpc(db, "get_institution_relations", { p_id: id }));
    record("get_institution_paper_facets", { p_id: id }, await callRpc(db, "get_institution_paper_facets", { p_id: id }));
    const runtimeArgs = {
      p_institution_id: id, p_jel_codes: null, p_series_id: null, p_q: null, p_offset: 0, p_limit: 20,
    };
    const value = await searchPapersV2(slimDb, { ...runtimeArgs, p_institution_id: slug });
    record("search_papers", runtimeArgs, value);
    n += 1;
    if (n % 250 === 0) console.log(`  institutions ${n}/${slugRows.length}`);
  }
  progress("institutions", n);

  // ---- write bucket files ---------------------------------------------
  let files = 0;
  let bytes = 0;
  for (const [fileKey, map] of buckets.entries()) {
    const dir = path.join(OUT, fileKey.split("/")[0]);
    mkdirSync(dir, { recursive: true });
    const obj: Record<string, unknown> = {};
    for (const [k, v] of map.entries()) obj[k] = v;
    const text = JSON.stringify(obj);
    const gz = gzipSync(Buffer.from(text, "utf8"), { level: 9 });
    writeFileSync(path.join(OUT, `${fileKey}.json.gz`), gz);
    files += 1;
    bytes += gz.length;
    stats.get(fileKey.split("/")[0])!.bytes += text.length;
  }
  console.log(`\nRPC payload files: ${files}, bytes: ${bytes}`);
  for (const [name, s] of [...stats.entries()].sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`  ${name.padEnd(32)} entries=${String(s.entries).padStart(6)} bytes=${s.bytes}`);
  }
}

function existsDir(p: string): boolean {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

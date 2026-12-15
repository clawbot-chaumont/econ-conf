/**
 * Phase 1: capture golden outputs + per-RPC query/row/byte baseline from the
 * local D1 seed (`workers/api/src/corpus/seed.sqlite`), using the exact shared
 * Worker RPC implementation. Later phases diff against these fixtures.
 *
 * Run:
 *   npx --yes tsx workers/api/scripts/capture_d1_golden.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { callRpcMeasured, RPC } from "../../../shared/d1/functions/index.ts";

const ROOT = process.cwd();
const SEED = path.join(ROOT, "workers/api/src/corpus/seed.sqlite");
const OUT = path.join(ROOT, "supabase/baseline/golden-d1");

const sqlite = new DatabaseSync(SEED, { readOnly: true });
const db = {
  prepare(sql: string) {
    const stmt = sqlite.prepare(sql);
    const make = (...values: unknown[]) => ({
      bind(...next: unknown[]) {
        return make(...next);
      },
      async all<T>() {
        return { results: stmt.all(...(values as any[])) as T[] };
      },
      async first<T>() {
        return (stmt.get(...(values as any[])) ?? null) as T | null;
      },
      async run() {
        const r = stmt.run(...(values as any[]));
        return { meta: { changes: Number(r.changes ?? 0) } };
      },
    });
    return make();
  },
  async batch() {
    return [];
  },
};

type Case = { name: string; rpc: string; args: Record<string, unknown> };
const PILOT_EDITION = "afse-2026";
const PILOT_SERIES = "afse";
const PILOT_INSTITUTION = "ror_053ez2v94";
const SECOND_INSTITUTION = "ror_04m5j1k67";

const cases: Case[] = [
  { name: "rpc_get_jel_descriptions", rpc: "get_jel_descriptions", args: {} },
  { name: "rpc_get_home_deadlines", rpc: "get_home_deadlines", args: { p_limit: 6 } },
  { name: "rpc_get_home_corpus_cards", rpc: "get_home_corpus_cards", args: { p_limit: 3 } },
  { name: "rpc_get_edition_last_updated", rpc: "get_edition_last_updated", args: {} },
  { name: "rpc_get_conferences_by_jel", rpc: "get_conferences_by_jel", args: { p_code: "E" } },
  { name: "rpc_get_jel_subcodes", rpc: "get_jel_subcodes", args: { p_code: "E" } },
  { name: "rpc_get_jel_conferences", rpc: "get_jel_conferences", args: { p_code: "E", p_limit: 5 } },
  { name: "rpc_get_jel_institutions", rpc: "get_jel_institutions", args: { p_code: "E", p_limit: 5 } },
  { name: "rpc_get_conference_page", rpc: "get_conference_page", args: { p_edition_id: PILOT_EDITION } },
  { name: "rpc_get_conference_edition", rpc: "get_conference_edition", args: { p_edition_id: PILOT_EDITION } },
  {
    name: "rpc_get_edition_papers",
    rpc: "get_edition_papers",
    args: { p_edition_id: PILOT_EDITION, p_limit: 20, p_offset: 0 },
  },
  {
    name: "rpc_get_edition_papers_compact",
    rpc: "get_edition_papers_compact",
    args: { p_edition_id: PILOT_EDITION, p_limit: 20, p_offset: 0 },
  },
  {
    name: "rpc_get_edition_paper_facets",
    rpc: "get_edition_paper_facets",
    args: { p_edition_id: PILOT_EDITION },
  },
  { name: "rpc_get_institution_page", rpc: "get_institution_page", args: { p_id: PILOT_INSTITUTION } },
  {
    name: "rpc_get_institution_page_parallel",
    rpc: "get_institution_page_parallel",
    args: {
      p_id: PILOT_INSTITUTION,
      p_jel_codes: null,
      p_series_id: null,
      p_q: null,
      p_offset: 0,
      p_limit: 20,
    },
  },
  {
    name: "rpc_get_institution_paper_facets",
    rpc: "get_institution_paper_facets",
    args: { p_id: PILOT_INSTITUTION },
  },
  { name: "rpc_get_institution_countries", rpc: "get_institution_countries", args: {} },
  {
    name: "rpc_get_institution_series_counts",
    rpc: "get_institution_series_counts",
    args: { p_institution_ids: [PILOT_INSTITUTION], p_series_ids: [PILOT_SERIES, "aea", "eea"], p_edition_ids: null },
  },
  {
    name: "rpc_search_papers",
    rpc: "search_papers",
    args: { p_q: "monetary policy", p_limit: 10, p_offset: 0 },
  },
  { name: "rpc_search_entities", rpc: "search_entities", args: { p_q: "london school", p_limit: 10 } },
  { name: "rpc_search_institutions", rpc: "search_institutions", args: { p_q: "london", p_limit: 10 } },
  { name: "rpc_get_author_appearances", rpc: "get_author_appearances", args: { p_name: "Robert Hall", p_limit: 10 } },
  { name: "rpc_similar_conferences", rpc: "similar_conferences", args: { p_edition_id: PILOT_EDITION, p_limit: 3 } },
  { name: "rpc_get_series_hub", rpc: "get_series_hub", args: { p_series_id: PILOT_SERIES } },
  { name: "rpc_get_series_distinct_counts", rpc: "get_series_distinct_counts", args: { p_series_id: PILOT_SERIES } },
  { name: "rpc_get_deadlines", rpc: "get_deadlines", args: { p_jel: null, p_include_closed: false, p_limit: 10 } },
  { name: "rpc_get_conference_wrapped", rpc: "get_conference_wrapped", args: { p_series: PILOT_SERIES, p_year: 2026 } },
  { name: "rpc_series_latest_edition", rpc: "series_latest_edition", args: {} },
  { name: "rpc_list_authors_page0", rpc: "list_authors", args: { offset: 0, limit: 100 } },
  { name: "rpc_get_alert_signals", rpc: "get_alert_signals", args: { p_target_date: "2026-12-28" } },
  { name: "rpc_resolve_institution_slug", rpc: "resolve_institution_slug", args: { p_slug: "london-school-of-economics-and-political-science" } },
  { name: "rpc_institution_slugs_for", rpc: "institution_slugs_for", args: { p_ids: [PILOT_INSTITUTION, SECOND_INSTITUTION] } },
  { name: "rpc_resolve_author_slug", rpc: "resolve_author_slug", args: { p_slug: "michael-weber" } },
  { name: "rpc_author_slugs_for", rpc: "author_slugs_for", args: { p_keys: ["michael weber"] } },
  { name: "rpc_get_jel_page", rpc: "get_jel_page", args: { p_code: "E" } },
  { name: "rpc_get_jel_paper_facets", rpc: "get_jel_paper_facets", args: { p_code: "E" } },
];

const SHORT_QUERIES = ["MIT", "ECB", "LSE", "AI", "E5", "G1"];
const HOMEPAGE_QUERIES = [
  "Which conferences host presenters from the European Central Bank?",
  "Which economists work on inflation?",
  "Who is presenting at the American Economic Association meeting?",
  "Which institutions present the most papers?",
];
const slug = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
for (const q of [...SHORT_QUERIES, ...HOMEPAGE_QUERIES]) {
  const prefix = SHORT_QUERIES.includes(q) ? "rpc_short" : "rpc_home_example";
  const s = slug(q);
  cases.push(
    { name: `${prefix}_search_entities_${s}`, rpc: "search_entities", args: { p_q: q, p_limit: 20 } },
    { name: `${prefix}_search_institutions_${s}`, rpc: "search_institutions", args: { p_q: q, p_limit: 20 } },
    { name: `${prefix}_search_papers_${s}`, rpc: "search_papers", args: { p_q: q, p_limit: 20, p_offset: 0 } },
  );
}

mkdirSync(OUT, { recursive: true });
const manifest: Record<string, unknown> = {};
const baseline: Record<string, unknown> = {};

for (const c of cases) {
  const t0 = performance.now();
  try {
    if (!RPC[c.rpc]) throw new Error(`unknown RPC ${c.rpc}`);
    const { data, stats } = await callRpcMeasured(db as never, c.rpc, c.args);
    const wallMs = Math.round((performance.now() - t0) * 100) / 100;
    const content = JSON.stringify(data, null, 2) + "\n";
    writeFileSync(path.join(OUT, `${c.name}.json`), content);
    manifest[c.name] = {
      rpc: c.rpc,
      args: c.args,
      file: `${c.name}.json`,
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: Buffer.byteLength(content),
    };
    baseline[c.name] = {
      rpc: c.rpc,
      queries: stats.queries,
      rows: stats.rows,
      queryBytes: stats.bytes,
      queryMs: stats.ms,
      wallMs,
    };
    console.log(`${c.name}: ${stats.queries} q, ${stats.rows} rows, ${stats.bytes} B, ${wallMs} ms`);
  } catch (err) {
    console.error(`FAIL ${c.name}:`, err);
    manifest[c.name] = { rpc: c.rpc, args: c.args, error: String(err) };
  }
}

writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(path.join(OUT, "baseline-rpc.json"), JSON.stringify(baseline, null, 2) + "\n");
console.log(`\nWrote ${Object.keys(manifest).length} golden outputs to ${OUT}`);

/**
 * Phase 0: capture deterministic golden outputs from the current Supabase
 * PostgREST API (service-role read-only) for D1 parity tests.
 *
 * Run from the repository root (requires a reachable Supabase project):
 *   node --env-file=web/.env.local web/scripts/capture_golden.ts
 *
 * Optional:
 *   --out <dir>       default: supabase/baseline/golden
 *   --allow-errors    keep going and record failed cases (default: fail at end)
 *
 * Writes one JSON file per case plus manifest.json. No database writes.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const OUT = path.resolve(outArg >= 0 ? args[outArg + 1] : "supabase/baseline/golden");
const ALLOW_ERRORS = args.includes("--allow-errors");

const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!baseUrl || !serviceKey) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (use --env-file=web/.env.local).");
  process.exit(2);
}
const API = `${baseUrl.replace(/\/$/, "")}/rest/v1`;

type Case = {
  name: string;
  kind: "rpc" | "table";
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
};

const PILOT_EDITION = "afse-2026";
const PILOT_SERIES = "afse";
const PILOT_INSTITUTION = "ror_053ez2v94";
const SECOND_INSTITUTION = "ror_04m5j1k67";

const cases: Case[] = [
  // ── table snapshots used by web/lib/repository/supabase.ts ──────────────
  { name: "table_series", kind: "table", path: "/series?select=series_id,name,short_name&order=series_id" },
  {
    name: "table_mv_global_jel_baseline",
    kind: "table",
    path: "/mv_global_jel_baseline?select=level,code,level2,papers,share&order=level,code",
  },
  {
    name: "table_mv_conference_summary",
    kind: "table",
    path: "/mv_conference_summary?select=edition_id,papers,institutions&order=edition_id",
  },
  {
    name: "table_mv_institution_summary_sample",
    kind: "table",
    path: `/mv_institution_summary?select=institution_id,canonical_name,ror_id,country,papers,appearances,conferences,editions&order=papers.desc&limit=50`,
  },
  {
    name: "table_mv_institution_summary_pilot_ids",
    kind: "table",
    path: `/mv_institution_summary?select=institution_id,canonical_name,country,papers,editions&institution_id=in.(${PILOT_INSTITUTION},${SECOND_INSTITUTION})`,
  },
  {
    name: "table_institution_countries",
    kind: "table",
    path: `/institution?select=institution_id,country&institution_id=in.(${PILOT_INSTITUTION},${SECOND_INSTITUTION})`,
  },
  {
    name: "table_mv_conference_top_institutions_pilot",
    kind: "table",
    path: `/mv_conference_top_institutions?select=edition_id,institution_id,canonical_name,papers,share&edition_id=eq.${PILOT_EDITION}&order=papers.desc`,
  },
  {
    name: "table_mv_conference_jel_profile_pilot",
    kind: "table",
    path: `/mv_conference_jel_profile?select=edition_id,jel_letter,jel_level2,papers&edition_id=eq.${PILOT_EDITION}`,
  },
  {
    name: "table_mv_conference_openness_pilot",
    kind: "table",
    path: `/mv_conference_openness?select=edition_id,papers,inst_n,country_n,jel_n,inst_hhi,country_hhi,jel_hhi,host_share,institution_top3_share,country_top3_share,top_jel,top_jel_share,host_institution&edition_id=eq.${PILOT_EDITION}`,
  },
  {
    name: "table_edition_pilot",
    kind: "table",
    path: `/edition?select=edition_id,series_id,year,city,country,start_date,end_date,host_institution,website_url,program_url&edition_id=eq.${PILOT_EDITION}`,
  },

  // ── RPCs used by the web app ────────────────────────────────────────────
  { name: "rpc_get_jel_descriptions", kind: "rpc", path: "/rpc/get_jel_descriptions", body: {} },
  { name: "rpc_get_home_deadlines", kind: "rpc", path: "/rpc/get_home_deadlines", body: { p_limit: 6 } },
  { name: "rpc_get_home_corpus_cards", kind: "rpc", path: "/rpc/get_home_corpus_cards", body: { p_limit: 3 } },
  { name: "rpc_get_edition_last_updated", kind: "rpc", path: "/rpc/get_edition_last_updated", body: {} },
  { name: "rpc_get_conferences_by_jel", kind: "rpc", path: "/rpc/get_conferences_by_jel", body: { p_code: "E" } },
  { name: "rpc_get_jel_subcodes", kind: "rpc", path: "/rpc/get_jel_subcodes", body: { p_code: "E" } },
  { name: "rpc_get_jel_conferences", kind: "rpc", path: "/rpc/get_jel_conferences", body: { p_code: "E", p_limit: 5 } },
  { name: "rpc_get_jel_institutions", kind: "rpc", path: "/rpc/get_jel_institutions", body: { p_code: "E", p_limit: 5 } },
  { name: "rpc_get_conference_page", kind: "rpc", path: "/rpc/get_conference_page", body: { p_edition_id: PILOT_EDITION } },
  // Live-only slice: missing from repo migrations — capture it explicitly.
  {
    name: "rpc_get_conference_edition",
    kind: "rpc",
    path: "/rpc/get_conference_edition",
    body: { p_edition_id: PILOT_EDITION },
  },
  {
    name: "rpc_get_edition_papers",
    kind: "rpc",
    path: "/rpc/get_edition_papers",
    body: { p_edition_id: PILOT_EDITION, p_limit: 20, p_offset: 0 },
  },
  {
    name: "rpc_get_edition_papers_compact",
    kind: "rpc",
    path: "/rpc/get_edition_papers_compact",
    body: { p_edition_id: PILOT_EDITION, p_limit: 20, p_offset: 0 },
  },
  {
    name: "rpc_get_edition_paper_facets",
    kind: "rpc",
    path: "/rpc/get_edition_paper_facets",
    body: { p_edition_id: PILOT_EDITION },
  },
  {
    name: "rpc_get_institution_page",
    kind: "rpc",
    path: "/rpc/get_institution_page",
    body: { p_id: PILOT_INSTITUTION },
  },
  {
    name: "rpc_get_institution_page_parallel",
    kind: "rpc",
    path: "/rpc/get_institution_page_parallel",
    body: {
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
    kind: "rpc",
    path: "/rpc/get_institution_paper_facets",
    body: { p_id: PILOT_INSTITUTION },
  },
  { name: "rpc_get_institution_countries", kind: "rpc", path: "/rpc/get_institution_countries", body: {} },
  {
    name: "rpc_get_institution_series_counts",
    kind: "rpc",
    path: "/rpc/get_institution_series_counts",
    body: {
      p_institution_ids: [PILOT_INSTITUTION],
      p_series_ids: [PILOT_SERIES, "aea", "eea"],
      p_edition_ids: null,
    },
  },
  {
    name: "rpc_search_papers",
    kind: "rpc",
    path: "/rpc/search_papers",
    body: { p_q: "monetary policy", p_limit: 10, p_offset: 0 },
  },
  {
    name: "rpc_search_entities",
    kind: "rpc",
    path: "/rpc/search_entities",
    body: { p_q: "london school", p_limit: 10 },
  },
  {
    name: "rpc_search_institutions",
    kind: "rpc",
    path: "/rpc/search_institutions",
    body: { p_q: "london", p_limit: 10 },
  },
  {
    name: "rpc_get_author_appearances",
    kind: "rpc",
    path: "/rpc/get_author_appearances",
    body: { p_name: "Robert Hall", p_limit: 10 },
  },
  {
    name: "rpc_similar_conferences",
    kind: "rpc",
    path: "/rpc/similar_conferences",
    body: { p_edition_id: PILOT_EDITION, p_limit: 3 },
  },
  { name: "rpc_get_series_hub", kind: "rpc", path: "/rpc/get_series_hub", body: { p_series_id: PILOT_SERIES } },
  {
    name: "rpc_get_series_distinct_counts",
    kind: "rpc",
    path: "/rpc/get_series_distinct_counts",
    body: { p_series_id: PILOT_SERIES },
  },
  {
    name: "rpc_get_deadlines",
    kind: "rpc",
    path: "/rpc/get_deadlines",
    body: { p_jel: null, p_include_closed: false, p_limit: 10 },
  },
  {
    name: "rpc_get_conference_wrapped",
    kind: "rpc",
    path: "/rpc/get_conference_wrapped",
    body: { p_series: PILOT_SERIES, p_year: 2026 },
  },
  { name: "rpc_series_latest_edition", kind: "rpc", path: "/rpc/series_latest_edition", body: {} },
  {
    name: "rpc_list_authors_page0",
    kind: "rpc",
    path: "/rpc/list_authors",
    body: {},
    headers: { Range: "0-99", "Range-Unit": "items" },
  },
  { name: "rpc_get_alert_signals", kind: "rpc", path: "/rpc/get_alert_signals", body: { p_target_date: "2026-12-28" } },
];

// Phase 1 required guardrails: short (<3 char) queries and the homepage
// natural-language example prompts (top-level suggestions + paper search).
const SHORT_QUERIES = ["MIT", "ECB", "LSE", "AI", "E5", "G1"];
const HOMEPAGE_QUERIES = [
  "Which conferences host presenters from the European Central Bank?",
  "Which economists work on inflation?",
  "Who is presenting at the American Economic Association meeting?",
  "Which institutions present the most papers?",
];
function slugifyQuery(q: string): string {
  return q.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
}
for (const q of SHORT_QUERIES) {
  const s = slugifyQuery(q);
  cases.push(
    { name: `rpc_short_search_entities_${s}`, kind: "rpc", path: "/rpc/search_entities", body: { p_q: q, p_limit: 20 } },
    { name: `rpc_short_search_institutions_${s}`, kind: "rpc", path: "/rpc/search_institutions", body: { p_q: q, p_limit: 20 } },
    { name: `rpc_short_search_papers_${s}`, kind: "rpc", path: "/rpc/search_papers", body: { p_q: q, p_limit: 20, p_offset: 0 } },
  );
}
for (const q of HOMEPAGE_QUERIES) {
  const s = slugifyQuery(q);
  cases.push(
    { name: `rpc_home_example_entities_${s}`, kind: "rpc", path: "/rpc/search_entities", body: { p_q: q, p_limit: 20 } },
    { name: `rpc_home_example_institutions_${s}`, kind: "rpc", path: "/rpc/search_institutions", body: { p_q: q, p_limit: 20 } },
    { name: `rpc_home_example_papers_${s}`, kind: "rpc", path: "/rpc/search_papers", body: { p_q: q, p_limit: 20, p_offset: 0 } },
  );
}


const headers = {
  apikey: serviceKey,
  Authorization: `Bearer ${serviceKey}`,
  "Content-Type": "application/json",
};

async function capture(c: Case) {
  const init: RequestInit = {
    method: c.kind === "rpc" ? "POST" : "GET",
    headers: { ...headers, ...(c.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  };
  if (c.kind === "rpc") init.body = JSON.stringify(c.body ?? {});
  const res = await fetch(`${API}${c.path}`, init);
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, contentType: res.headers.get("content-type"), body: parsed };
}

const manifest: {
  captured_at_utc: string;
  source: string;
  note: string;
  cases: Record<string, { kind: string; path: string; status: number; sha256: string; bytes: number; file: string; error?: boolean }>;
} = {
  captured_at_utc: new Date().toISOString(),
  source: "Supabase PostgREST service_role (read-only)",
  note: "Golden outputs for D1 parity tests. captured_at_utc is metadata only; JSON bodies are deterministic.",
  cases: {},
};

await mkdir(OUT, { recursive: true });

// Derive paper ids for get_paper_authors_detail from the compact listing.
const compact = cases.find((c) => c.name === "rpc_get_edition_papers_compact")!;
let detailIds: string[] = [];
try {
  const first = await capture(compact);
  const payload = first.body as { papers?: { paper_id?: string }[] } | { paper_id?: string }[];
  const rows = Array.isArray(payload) ? payload : payload?.papers ?? [];
  detailIds = rows.map((r) => r?.paper_id).filter((id): id is string => typeof id === "string").slice(0, 5);
} catch (err) {
  console.error("warning: could not derive paper ids for get_paper_authors_detail:", err);
}
if (detailIds.length) {
  cases.push({
    name: "rpc_get_paper_authors_detail",
    kind: "rpc",
    path: "/rpc/get_paper_authors_detail",
    body: { p_paper_ids: detailIds },
  });
}

let failures = 0;
for (const c of cases) {
  const file = `${c.name}.json`;
  try {
    const result = await capture(c);
    const ok = result.status < 400;
    if (!ok) failures += 1;
    const content = JSON.stringify(
      ok ? result.body : { error: true, status: result.status, response: result.body },
      null,
      2,
    ) + "\n";
    await writeFile(path.join(OUT, file), content);
    manifest.cases[c.name] = {
      kind: c.kind,
      path: c.path,
      status: result.status,
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: Buffer.byteLength(content),
      file,
      ...(ok ? {} : { error: true }),
    };
    console.log(`${ok ? "ok  " : "FAIL"} ${c.name} (${result.status})`);
  } catch (err) {
    failures += 1;
    const content = JSON.stringify({ error: true, message: String(err) }, null, 2) + "\n";
    await writeFile(path.join(OUT, file), content);
    manifest.cases[c.name] = {
      kind: c.kind,
      path: c.path,
      status: 0,
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: Buffer.byteLength(content),
      file,
      error: true,
    };
    console.error(`ERR  ${c.name}: ${String(err)}`);
  }
}

await writeFile(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`\nWrote ${Object.keys(manifest.cases).length} golden cases to ${OUT} (${failures} failed).`);
if (failures && !ALLOW_ERRORS) process.exit(1);

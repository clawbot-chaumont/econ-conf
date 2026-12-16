/**
 * Refresh ONLY the static `get_institution_relations` RPC payload buckets after
 * the RPC gained `coaffiliation` (ADR-035). Keeps the precomputed `peers` from
 * each payload and recomputes `coaffiliation` + `coauthoring` from the local D1
 * seed. Run: node scripts/phase2/refresh_institution_relations_payloads.mjs
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import path from "node:path";

const ROOT = process.cwd();
const SEED = path.join(ROOT, "workers/api/src/corpus/seed.sqlite");
const OUT = path.join(ROOT, "web/public/payloads/v1/rpc/get_institution_relations");

function normalizeValue(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (typeof v === "object") {
    const out = {};
    for (const key of Object.keys(v).sort()) {
      if (v[key] === undefined) continue;
      out[key] = normalizeValue(v[key]);
    }
    return out;
  }
  return v;
}
function fnv1a(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const buckets = new Map();
for (let b = 0; b < 32; b += 1) {
  const bucket = String(b).padStart(2, "0");
  const file = path.join(OUT, `${bucket}.json.gz`);
  buckets.set(bucket, JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")));
}

// Copy the handful of tables the two queries touch into an in-memory DB with
// the serving indexes: querying the seed file directly is ~1s per institution.
const seed = new DatabaseSync(SEED, { readOnly: true, readBigInts: false });
const sqlite = new DatabaseSync(":memory:");
for (const table of [
  "affiliation_match",
  "paper_author",
  "institution",
  "mv_institution_summary",
  "entity_slug_institution",
]) {
  const schemaRow = seed.prepare("select sql from sqlite_master where type='table' and name=?").get(table);
  sqlite.exec(schemaRow.sql);
  const rows = seed.prepare(`select * from ${table}`).all();
  if (rows.length) {
    const cols = Object.keys(rows[0]);
    const ins = sqlite.prepare(`insert into ${table} (${cols.join(",")}) values (${cols.map(() => "?").join(",")})`);
    sqlite.exec("begin");
    for (const r of rows) ins.run(...cols.map((c) => (typeof r[c] === "bigint" ? Number(r[c]) : r[c])));
    sqlite.exec("commit");
  }
}
sqlite.exec(`CREATE INDEX IF NOT EXISTS i_am_author ON affiliation_match (paper_author_id);
CREATE INDEX IF NOT EXISTS i_am_inst ON affiliation_match (institution_id);
CREATE INDEX IF NOT EXISTS i_am_sup ON affiliation_match (supersedes);
CREATE INDEX IF NOT EXISTS i_pa_paper ON paper_author (paper_id);
CREATE INDEX IF NOT EXISTS i_pa_pk ON paper_author (paper_author_id);`);
const approved = (a) =>
  `${a}.institution_id IS NOT NULL AND ${a}.status IN ('auto','confirmed') AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = ${a}.affiliation_match_id)`;
const mineCte = `
  WITH mine AS (
    SELECT DISTINCT am.paper_author_id, pa.paper_id
    FROM affiliation_match am
    JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
    WHERE am.institution_id = ? AND ${approved("am")}
      AND (pa.role IS NULL OR pa.role NOT IN ('discussant','chair','organizer'))
  )`;
const qCoaff = `${mineCte}
  SELECT am2.institution_id, i.canonical_name, i.country, s.papers, es.slug,
         COUNT(DISTINCT m.paper_id) AS shared_papers
  FROM mine m
  JOIN affiliation_match am2 ON am2.paper_author_id = m.paper_author_id
    AND am2.institution_id <> ? AND ${approved("am2")}
  JOIN institution i ON i.institution_id = am2.institution_id AND i.ror_id IS NOT NULL
  LEFT JOIN mv_institution_summary s ON s.institution_id = am2.institution_id
  LEFT JOIN entity_slug_institution es ON es.institution_id = am2.institution_id
  GROUP BY am2.institution_id, i.canonical_name, i.country, s.papers, es.slug
  ORDER BY shared_papers DESC, s.papers DESC, i.canonical_name LIMIT 8`;
const qCoauth = `${mineCte}
  SELECT am2.institution_id, i.canonical_name, i.country, s.papers, es.slug,
         COUNT(DISTINCT other.paper_id) AS shared_papers
  FROM mine m
  JOIN paper_author other ON other.paper_id = m.paper_id
    AND other.paper_author_id <> m.paper_author_id
    AND (other.role IS NULL OR other.role NOT IN ('discussant','chair','organizer'))
  JOIN affiliation_match am2 ON am2.paper_author_id = other.paper_author_id
    AND ${approved("am2")}
  JOIN institution i ON i.institution_id = am2.institution_id AND i.ror_id IS NOT NULL
  LEFT JOIN mv_institution_summary s ON s.institution_id = am2.institution_id
  LEFT JOIN entity_slug_institution es ON es.institution_id = am2.institution_id
  GROUP BY am2.institution_id, i.canonical_name, i.country, s.papers, es.slug
  ORDER BY shared_papers DESC, s.papers DESC, i.canonical_name LIMIT 8`;

const rowMap = (r) => ({
  institution_id: r.institution_id,
  canonical_name: r.canonical_name,
  slug: r.slug ?? null,
  country: r.country ?? null,
  papers: Number(r.papers ?? 0),
  shared_papers: Number(r.shared_papers ?? 0),
});

const ids = sqlite
  .prepare("select institution_id from entity_slug_institution order by institution_id")
  .all()
  .map((r) => r.institution_id);

let n = 0;
let updated = 0;
for (const id of ids) {
  const h = fnv1a(JSON.stringify(normalizeValue({ p_id: id })));
  const key = h.toString(16).padStart(8, "0");
  const bucket = String(h % 32).padStart(2, "0");
  const entry = buckets.get(bucket)?.[key];
  if (!entry) continue;
  const coaff = sqlite.prepare(qCoaff).all(id, id).map(rowMap);
  const coauth = sqlite.prepare(qCoauth).all(id).map(rowMap);
  entry.coaffiliation = coaff;
  entry.coauthoring = coauth;
  updated += 1;
  n += 1;
  if (n % 200 === 0) console.log(`relations ${n}/${ids.length}`);
}

for (let b = 0; b < 32; b += 1) {
  const bucket = String(b).padStart(2, "0");
  const obj = buckets.get(bucket);
  const ordered = {};
  for (const k of Object.keys(obj).sort()) ordered[k] = obj[k];
  writeFileSync(path.join(OUT, `${bucket}.json.gz`), gzipSync(JSON.stringify(ordered)));
}
console.log(`updated ${updated} of ${ids.length} institution relations payloads`);

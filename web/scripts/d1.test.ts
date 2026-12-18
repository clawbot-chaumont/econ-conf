import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { emptyStats, instrumentDB } from "../../shared/d1/functions/instrument";
import { searchPapersV2 } from "../../shared/d1/functions/v2";
import { cacheKeyUrl, isCacheable, storedCacheControl } from "../lib/cachePolicy";
import { shouldQueryPapers } from "../lib/searchQuery";
import { jelFilterCode } from "../lib/jel";
import { buildPapersFacets, facetsForScope } from "../lib/paperScope";

const MIGRATION = readFileSync(new URL("../migrations/corpus-v2/0003_filter_sort.sql", import.meta.url), "utf8");

function corpus(migrated: boolean) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE paper_search (id INTEGER PRIMARY KEY, paper_id TEXT UNIQUE, edition_id TEXT, series_id TEXT,
      series_name TEXT, year INTEGER, title TEXT, session_name TEXT, authors TEXT, institutions TEXT,
      institution_slugs TEXT, jel_code TEXT, authors_detail TEXT, search_text TEXT);
    CREATE TABLE paper_edition_sort (edition_id TEXT, year INTEGER, title TEXT, paper_rowid INTEGER,
      PRIMARY KEY (edition_id, year DESC, title, paper_rowid)) WITHOUT ROWID;
    CREATE TABLE paper_institution_sort (institution_slug TEXT, year INTEGER, edition_id TEXT, title TEXT,
      paper_rowid INTEGER, PRIMARY KEY (institution_slug, year DESC, edition_id, title, paper_rowid)) WITHOUT ROWID;
    CREATE TABLE paper_jel_sort (jel_code TEXT, year INTEGER, edition_id TEXT, title TEXT, paper_rowid INTEGER,
      PRIMARY KEY (jel_code, year DESC, edition_id, title, paper_rowid)) WITHOUT ROWID;
    CREATE TABLE paper_listing_totals (scope TEXT, key TEXT, year INTEGER, n INTEGER,
      PRIMARY KEY (scope, key, year)) WITHOUT ROWID;`);
  const codes = ["I38", "I10", "F14", "G21"];
  for (let id = 1; id <= 48; id += 1) {
    const edition = id % 3 ? "a-2026" : "b-2025";
    const year = id % 3 ? 2026 : 2025;
    const slugs = id % 4 ? ["x"] : ["x", "y"];
    const jel = codes[id % codes.length];
    const title = `Paper ${String(100 - id)}`;
    db.prepare("INSERT INTO paper_search VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      id, `p${id}`, edition, edition[0], edition[0], year, title, "S", "A", "U", JSON.stringify(slugs), jel, "[]", "");
    db.prepare("INSERT INTO paper_edition_sort VALUES (?,?,?,?)").run(edition, year, title, id);
    for (const slug of slugs) db.prepare("INSERT INTO paper_institution_sort VALUES (?,?,?,?,?)").run(slug, year, edition, title, id);
    db.prepare("INSERT INTO paper_jel_sort VALUES (?,?,?,?,?)").run(jel, year, edition, title, id);
  }
  if (migrated) db.exec(MIGRATION);
  const sql: string[] = [];
  const binding = {
    prepare(text: string) {
      sql.push(text);
      const statement = () => db.prepare(text);
      const make = (values: any[]): any => ({
        bind: (...next: any[]) => make(next),
        all: async () => ({ results: statement().all(...values), meta: { rows_read: 7 } }),
        first: async () => statement().get(...values) ?? null,
      });
      return make([]);
    },
  };
  return { binding: binding as any, sql };
}

const FILTERS = [
  { p_edition_id: "a-2026", p_jel_codes: ["I"] },
  { p_edition_id: "a-2026", p_jel_codes: ["I38"] },
  { p_edition_id: "a-2026", p_jel_codes: ["I3", "F"] },
  { p_institution_id: "y", p_jel_codes: ["F"] },
  { p_institution_id: "x", p_edition_id: "b-2025", p_jel_codes: ["I"] },
  { p_institution_id: "x", p_series_id: "a", p_jel_codes: ["G"] },
  { p_institution_id: "y", p_edition_id: "a-2026" },
  { p_year: 2025 },
];

for (const filter of FILTERS) {
  test(`filtered listing matches the unindexed result: ${JSON.stringify(filter)}`, async () => {
    const args = { ...filter, p_limit: 5, p_offset: 5 };
    const before = await searchPapersV2(corpus(false).binding, args);
    const after = await searchPapersV2(corpus(true).binding, args);
    assert.deepEqual(after, before);
  });
}

test("JEL filters drive from the filter table, not the whole conference", async () => {
  const { binding, sql } = corpus(true);
  await searchPapersV2(binding, { p_edition_id: "a-2026", p_jel_codes: ["I"] });
  assert.ok(sql.every((s) => !s.includes("paper_edition_sort")), sql.join("\n"));
  assert.ok(sql.some((s) => s.includes("paper_filter_sort")));
});

test("diagnostics report meta.rows_read, including for first()", async () => {
  const stats = emptyStats();
  const { db } = instrumentDB(corpus(false).binding, stats);
  const row = await db.prepare("SELECT COUNT(*) AS n FROM paper_search").first<{ n: number }>();
  assert.equal(row?.n, 48);
  assert.equal(stats.rowsRead, 7);
});

test("an empty or unresolvable search never queries papers", () => {
  const none = { q: null, year: null, edition: null, jelCodes: [], institutionId: null, requestedInstitution: null };
  assert.equal(shouldQueryPapers(none), false);
  assert.equal(shouldQueryPapers({ ...none, year: Number.NaN }), false);
  assert.equal(shouldQueryPapers({ ...none, q: "brown", requestedInstitution: "nowhere" }), false);
  assert.equal(shouldQueryPapers({ ...none, q: "brown" }), true);
  assert.equal(shouldQueryPapers({ ...none, requestedInstitution: "MIT", institutionId: "i" }), true);
});

test("paper pages are cached until the data version changes", () => {
  const url = new URL("https://econwip.eu/institution/mit/?jel=J");
  assert.notEqual(cacheKeyUrl(url, "v3", "1"), cacheKeyUrl(url, "v3", "2"));
  assert.match(storedCacheControl(url.pathname), /s-maxage=604800/);
  assert.match(storedCacheControl("/api/papers/"), /s-maxage=604800/);
  assert.match(storedCacheControl("/search/"), /s-maxage=604800/);
  // Pages that show deadline countdowns must still age out.
  assert.match(storedCacheControl("/deadlines/"), /s-maxage=600\b/);
  assert.match(storedCacheControl("/jel/i38/"), /s-maxage=86400/);
  assert.equal(isCacheable(url.pathname), true);
  assert.equal(isCacheable("/api/alerts/subscribe"), false);
  assert.equal(isCacheable("/"), false);
});

test("paper filters list conferences alphabetically and JEL codes at level 2 only", () => {
  const data = buildPapersFacets(
    {
      conferences: [
        { edition_id: "w-2026", series_id: "w", name: "WEAI", year: 2026, papers: 1 },
        { edition_id: "a-2026", series_id: "a", name: "aea", year: 2026, papers: 1 },
        { edition_id: "e-2026", series_id: "e", name: "École", year: 2026, papers: 1 },
      ],
      jel: ["I38", "F14", "I31", "I3", "I18"],
    },
    (code) => `name ${code}`,
  );
  const [conference, jel] = facetsForScope({ kind: "institution", id: "x" }, data);
  assert.deepEqual(conference.options.map((o) => o.label), ["aea", "École", "WEAI"]);
  assert.deepEqual(jel.options, [
    { value: "F1", label: "F1 · name F1" },
    { value: "I1", label: "I1 · name I1" },
    { value: "I3", label: "I3 · name I3" },
  ]);
});

test("paper filters list institutions alphabetically", () => {
  const data = buildPapersFacets(
    { institutions: ["Yale", "bocconi", "École Polytechnique", "MIT"].map((name) => ({ id: `ror_${name}`, name, papers: 1 })) },
    () => null,
  );
  for (const scope of [{ kind: "conference", editionId: "e" }, { kind: "jel", code: "E" }] as const) {
    const facet = facetsForScope(scope, data).find((f) => f.param === "institution")!;
    assert.deepEqual(facet.options.map((o) => o.label), ["bocconi", "École Polytechnique", "MIT", "Yale"]);
  }
});

test("paper filters offer only ROR-matched institutions", () => {
  const data = buildPapersFacets(
    { institutions: [{ id: "ror_03efmqc40", name: "Arizona State University", papers: 1 },
                     { id: "inst_002c569b", name: "19 Yuquan Road", papers: 1 }] },
    () => null,
  );
  const [institutions] = facetsForScope({ kind: "conference", editionId: "e" }, data);
  assert.deepEqual(institutions.options, [{ value: "ror_03efmqc40", label: "Arizona State University" }]);
});

test("a JEL filter value is a letter or a level-2 code", () => {
  assert.equal(jelFilterCode("i38"), "I3");
  assert.equal(jelFilterCode("I3"), "I3");
  assert.equal(jelFilterCode("j"), "J");
  assert.equal(jelFilterCode("nonsense"), null);
  assert.equal(jelFilterCode(undefined), null);
});

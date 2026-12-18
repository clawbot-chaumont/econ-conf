// Paper search, run entirely on in-memory SQLite: no D1 reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { searchFold } from "../../shared/d1/functions/shared";
import { searchPapersV2 } from "../../shared/d1/functions/v2";

// The production schema, so the FTS tokenizer and indexes cannot drift from it.
const builder = readFileSync(new URL("../../scripts/phase2/build_slim_v2.py", import.meta.url), "utf8");
const SCHEMA = builder.match(/SCHEMA = r"""([\s\S]*?)"""/)![1];
const MIGRATION = readFileSync(new URL("../migrations/corpus-v2/0003_filter_sort.sql", import.meta.url), "utf8");

// [paper_id, edition_id, year, jel_code, institution, title, authors]
const PAPERS = [
  ["inn", "aea-2027", 2027, "I38", "nd", "A Room at the Inn: Homelessness During Pregnancy", "Jessica Brown; William Evans"],
  ["care", "aea-2027", 2027, "J13", "sc", "Policies for Early Childhood Care", "Jessica Brown; T.V. Ninan"],
  ["game", "aea-2024", 2024, "A22", "sc", "Gamification in the Economics Classroom", "Stacy Quiroz-Brown"],
  ["irish", "eea-2026", 2026, "E52", "nd", "Monetary Policy Transmission", "Conor O'Brien; Søren Łukasz"],
  ["french", "eea-2026", 2026, "E52", "nd", "Politique monétaire et crédit", "Hélène Dupré; Jiří Čech"],
  ["green", "eea-2026", 2026, "G21", "sc", "Bank Lending and Climate-Related Risk", "Ann Lee"],
] as const;

const db = new DatabaseSync(":memory:");
db.exec(SCHEMA);
for (const [index, [paperId, edition, year, jel, institution, title, authors]] of PAPERS.entries()) {
  const id = index + 1;
  const text = searchFold(`${title} ${authors}`);
  db.prepare("INSERT INTO paper_search VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    id, paperId, edition, edition.split("-")[0], "Series", year, title, "Session", authors, institution,
    JSON.stringify([institution]), jel, "[]", text);
  db.prepare("INSERT INTO paper_fts(rowid, search_text) VALUES (?, ?)").run(id, text);
  db.prepare("INSERT INTO paper_edition_sort VALUES (?,?,?,?)").run(edition, year, title, id);
  db.prepare("INSERT INTO paper_institution_sort VALUES (?,?,?,?,?)").run(institution, year, edition, title, id);
  db.prepare("INSERT INTO paper_jel_sort VALUES (?,?,?,?,?)").run(jel, year, edition, title, id);
}
db.exec(MIGRATION);

const statements: { sql: string; values: any[] }[] = [];
const binding: any = {
  prepare(sql: string) {
    const make = (values: any[]): any => {
      const run = () => {
        statements.push({ sql, values });
        return db.prepare(sql).all(...values);
      };
      return {
        bind: (...next: any[]) => make(next),
        all: async () => ({ results: run() }),
        first: async () => run()[0] ?? null,
      };
    };
    return make([]);
  },
};

async function search(q: string, filters: Record<string, unknown> = {}): Promise<string[]> {
  const rows = await searchPapersV2(binding, { p_q: q, p_limit: 20, ...filters });
  return rows.map((row) => String(row.paper_id)).sort();
}

const CASES: [string, string, string[]][] = [
  ["full author name", "Jessica Brown", ["care", "inn"]],
  ["any word order and a comma", "Brown, Jessica", ["care", "inn"]],
  ["letter case", "jESSICA bROWN", ["care", "inn"]],
  ["beginning of a word", "Homeless", ["inn"]],
  ["title words", "room at the inn", ["inn"]],
  ["title and author together", "homelessness brown", ["inn"]],
  ["every word must match", "Jessica Evans Ninan", []],
  ["hyphenated name", "Quiroz-Brown", ["game"]],
  ["part of a hyphenated name", "Quiroz", ["game"]],
  ["hyphenated title word", "climate-related", ["green"]],
  ["apostrophe", "O'Brien", ["irish"]],
  ["initials with dots", "T.V. Ninan", ["care"]],
  ["accents typed", "Hélène Dupré", ["french"]],
  ["accents omitted", "helene dupre monetaire", ["french"]],
  ["accents outside French", "Jiri Cech", ["french"]],
  ["letters without an ASCII form", "Søren Łukasz", ["irish"]],
  ["query syntax is plain text", 'brown OR "lee" NOT (', []],
  ["punctuation only", "?! --", []],
  ["unknown name", "zzzz", []],
];

for (const [name, query, expected] of CASES) {
  test(`search: ${name} (${query})`, async () => {
    assert.deepEqual(await search(query), [...expected].sort());
  });
}

test("search combines with conference, institution, JEL and year filters", async () => {
  assert.deepEqual(await search("brown", { p_edition_id: "aea-2027" }), ["care", "inn"]);
  assert.deepEqual(await search("brown", { p_edition_id: "aea-2024" }), ["game"]);
  assert.deepEqual(await search("brown", { p_institution_id: "sc" }), ["care", "game"]);
  assert.deepEqual(await search("brown", { p_jel_codes: ["I3"] }), ["inn"]);
  assert.deepEqual(await search("brown", { p_year: 2024 }), ["game"]);
  assert.deepEqual(await search("brown", { p_series_id: "eea" }), []);
});

test("search pages keep the full match count", async () => {
  const pages = [];
  for (const offset of [0, 1, 2]) {
    pages.push(await searchPapersV2(binding, { p_q: "brown", p_limit: 1, p_offset: offset }));
  }
  assert.deepEqual(pages.map((rows) => rows[0].paper_id), ["inn", "care", "game"]); // newest first, then title
  assert.ok(pages.every((rows) => Number(rows[0].total) === 3));
});

test("a search starts from the text index and never scans the papers table", async () => {
  statements.length = 0;
  await search("monetary transmission", { p_edition_id: "eea-2026" });
  assert.ok(statements.length >= 1 && statements.length <= 2, "at most a count and a page");
  for (const { sql, values } of statements) {
    assert.match(sql, /paper_fts MATCH/);
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as { detail: string }[]).map((r) => r.detail);
    assert.ok(plan.some((step) => step.includes("SEARCH p USING INTEGER PRIMARY KEY")), plan.join(" | "));
    assert.ok(!plan.some((step) => /^SCAN p($| )/.test(step)), plan.join(" | "));
  }
});

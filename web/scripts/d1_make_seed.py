#!/usr/bin/env python3
"""Build the local SQLite corpus seed (`workers/api/src/corpus/seed.sqlite`)
for the Cloudflare D1 `DB_CORPUS` database.

Steps:
  1. Copy the 11 base corpus tables from `data/conferences.sqlite`.
  2. Materialise all serving aggregates (`mv_*`) + `mv_search_entities` +
     `mv_paper_listing` + `mv_edition_paper_rows` directly in SQLite.
  3. Compute the canonical entity slugs with `web/lib/slug.ts` (via a small node
     script) and persist `entity_slug_author` / `entity_slug_institution`.
  4. Re-run `sqlite3 seed.sqlite "VACUUM"` to compact.

Run from the repo root:
  .venv/bin/python web/scripts/d1_make_seed.py
  cd workers/api/src/corpus && python3 ../../../scripts/d1_dump_sql.py seed.sqlite seed.sql
"""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data" / "conferences.sqlite"
SRC_LIVE = ROOT / "data" / "serve" / "supabase" / "live.sqlite"
OUT_DIR = ROOT / "workers" / "api" / "src" / "corpus"
OUT_DB = OUT_DIR / "seed.sqlite"
SCHEMA = OUT_DIR / "schema.sql"

# ---- exact SQLite equivalents of serve/postgres_ddl.py views/materialisations ----
SLUGS_TS = r"""
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const slugPath = process.env.SLUG_TS ?? new URL("../../../../web/lib/slug.ts", import.meta.url).href;
const { assignSlugs, authorSlug, institutionShortId, institutionSlug, shortHash, slugify } = await import(slugPath);
const srcPath = process.argv[2], outPath = process.argv[3];
const sqlite = await import("node:sqlite");
const db = new sqlite.DatabaseSync(srcPath, { readOnly: true });
void slugify;
const instRows = db.prepare("SELECT institution_id, canonical_name, papers FROM mv_institution_summary ORDER BY institution_id").all();
const instSlugs = assignSlugs(instRows.map((r) => ({ key: r.institution_id, base: institutionSlug(r.canonical_name), weight: Number(r.papers) || 0 })), institutionShortId);
const authors = db.prepare("SELECT author_name_raw, appearances FROM mv_author_summary ORDER BY appearances DESC, author_name_raw").all();
const authorSlugs = assignSlugs(authors.map((r) => ({ key: r.author_name_raw, base: authorSlug(r.author_name_raw), weight: Number(r.appearances) || 0 })), (raw) => shortHash(raw.toLowerCase().trim()));
db.close();
writeFileSync(outPath, JSON.stringify({
  institutions: instRows.map((r) => [r.institution_id, instSlugs.get(r.institution_id) ?? `${institutionSlug(r.canonical_name)}-${institutionShortId(r.institution_id)}`]),
  authors: authors.map((r) => [r.author_name_raw.toLowerCase().trim(), r.author_name_raw, authorSlugs.get(r.author_name_raw) ?? authorSlug(r.author_name_raw)]),
}));
"""

MATERIALIZE_SQL = r"""
-- mv_current_paper_jel: not superseded paper_jel rows
INSERT INTO mv_current_paper_jel (paper_jel_id, paper_id, letter, code, code_description)
SELECT pj.paper_jel_id, pj.paper_id, pj.letter, pj.code, pj.code_description
FROM paper_jel pj
WHERE NOT EXISTS (SELECT 1 FROM paper_jel newer WHERE newer.supersedes = pj.paper_jel_id);

-- mv_jel_descriptions
INSERT INTO mv_jel_descriptions (code, description)
SELECT code, MAX(code_description) FROM mv_current_paper_jel GROUP BY code;

-- mv_paper_facts_INSERT
INSERT INTO mv_paper_facts (paper_id, edition_id, series_id, year, jel_letter, jel_code, jel_level2, authors)
SELECT p.paper_id,
       s.edition_id,
       e.series_id,
       e.year,
       j.letter,
       j.code,
       substr(j.code, 1, 2),
       a.authors
FROM paper p
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
LEFT JOIN mv_current_paper_jel j ON j.paper_id = p.paper_id
LEFT JOIN (SELECT paper_id, group_concat(author_name_raw, '; ') AS authors
             FROM (SELECT pa.paper_id, pa.author_name_raw FROM paper_author pa
                    WHERE pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer')
                    ORDER BY pa.paper_id, pa.position)
            GROUP BY paper_id) a ON a.paper_id = p.paper_id;

-- mv_paper_institutions
INSERT OR IGNORE INTO mv_paper_institutions (paper_id, institution_id)
SELECT DISTINCT pa.paper_id, am.institution_id
FROM affiliation_match am
JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
WHERE am.institution_id IS NOT NULL
  AND am.status IN ('auto', 'confirmed')
  AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am.affiliation_match_id)
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));

-- mv_global_jel_baseline
WITH p AS (
  SELECT paper_id, jel_letter, jel_level2, jel_code FROM mv_paper_facts
)
INSERT INTO mv_global_jel_baseline (level, code, level2, papers, share)
SELECT 'level1', jel_letter, NULL, COUNT(*), ROUND(COUNT(*) * 1.0 / (SELECT COUNT(*) FROM p WHERE jel_code IS NOT NULL), 6)
FROM p WHERE jel_code IS NOT NULL GROUP BY jel_letter
UNION ALL
SELECT 'level2', jel_level2, jel_level2, COUNT(*), ROUND(COUNT(*) * 1.0 / (SELECT COUNT(*) FROM p WHERE jel_code IS NOT NULL), 6)
FROM p WHERE jel_code IS NOT NULL AND jel_level2 IS NOT NULL GROUP BY jel_level2;

"""

SEARCH_ENTITIES_SQL = r"""
INSERT INTO mv_search_entities (entity_type, entity_id, label, sublabel, search_text, aliases, weight)
SELECT 'conference', e.edition_id, COALESCE(se.name, e.edition_id) || ' ' || e.year,
       COALESCE(se.short_name, e.series_id),
       lower(COALESCE(se.name, e.edition_id) || ' ' || e.year), '[]', 1
FROM edition e LEFT JOIN series se ON se.series_id = e.series_id;
INSERT INTO mv_search_entities (entity_type, entity_id, label, sublabel, search_text, aliases, weight)
SELECT 'institution', i.institution_id, i.canonical_name, COALESCE(i.country, ''),
       lower(i.canonical_name), '[]', 1
FROM institution i
WHERE i.ror_status = 'matched';
INSERT INTO mv_search_entities (entity_type, entity_id, label, sublabel, search_text, aliases, weight)
SELECT 'jel', d.code, d.code, COALESCE(d.description, ''), lower(d.code || ' ' || COALESCE(d.description, '')), '[]', 1
FROM mv_jel_descriptions d;
INSERT INTO mv_search_entities (entity_type, entity_id, label, sublabel, search_text, aliases, weight)
SELECT 'author', a.author_name_raw, a.author_name_raw, '', lower(a.author_name_raw), '[]', 1
FROM mv_author_summary a;
"""


def split_sql(sql: str) -> list[str]:
    """Split a SQL script on top-level semicolons (respecting quotes)."""
    out: list[str] = []
    buf: list[str] = []
    quote: str | None = None
    i = 0
    while i < len(sql):
        ch = sql[i]
        if quote:
            buf.append(ch)
            if ch == quote:
                if i + 1 < len(sql) and sql[i + 1] == quote:
                    buf.append(sql[i + 1]); i += 1
                else:
                    quote = None
        elif ch in ("'", '"'):
            quote = ch; buf.append(ch)
        elif ch == ";":
            stmt = "".join(buf).strip()
            if stmt: out.append(stmt)
            buf = []
        else:
            buf.append(ch)
        i += 1
    stmt = "".join(buf).strip()
    if stmt: out.append(stmt)
    return out


def run(sql: str, db: Path = OUT_DB) -> None:
    import sqlite3

    conn = sqlite3.connect(db)
    t0 = time.time()
    # Drop full-line comments first (values like '; ' inside strings are safe
    # because SQLite's splitter understands literals).
    cleaned = "\n".join(l for l in sql.splitlines() if not l.strip().startswith("--"))
    for stmt in split_sql(cleaned):
        print(f"    run: {stmt.splitlines()[0][:70]}", flush=True)
        t1 = time.time()
        conn.execute(stmt)
        print(f"    ok ({time.time()-t1:.1f}s)", flush=True)
    conn.commit()
    conn.close()
    print(f"  ran SQL ({len(sql)} chars) in {time.time()-t0:.1f}s", flush=True)


def scrub_nul(db: Path) -> None:
    import sqlite3
    conn = sqlite3.connect(db)
    for table in [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_fts%'")]:
        cols = [r[1] for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()]
        for col in cols:
            rows = conn.execute(f'SELECT rowid FROM "{table}" WHERE instr("{col}", char(0)) > 0').fetchall()
            for (rid,) in rows:
                val = conn.execute(f'SELECT "{col}" FROM "{table}" WHERE rowid=?', (rid,)).fetchone()[0]
                conn.execute(f'UPDATE "{table}" SET "{col}"=? WHERE rowid=?', (str(val).replace('\x00', ''), rid))
    conn.commit()
    conn.close()


def has_col(db: Path, table: str, col: str) -> bool:
    import sqlite3
    conn = sqlite3.connect(db)
    cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()]
    conn.close()
    return col in cols


FOLD_FROM = "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ"
FOLD_TO = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY"
assert len(FOLD_FROM) == len(FOLD_TO)
_FT = {ord(a): b for a, b in zip(FOLD_FROM, FOLD_TO)}


def fold_text(text: str) -> str:
    return " ".join((text or "").translate(_FT).lower().split())


def fold_sql(db: Path) -> None:
    import sqlite3
    conn = sqlite3.connect(db)
    conn.executemany("UPDATE paper SET search_fold_col = ? WHERE paper_id = ?",
                     ((fold_text(t), pid) for pid, t in conn.execute("SELECT paper_id, title FROM paper").fetchall()))
    conn.executemany("UPDATE paper_author SET search_fold_col = ? WHERE paper_author_id = ?",
                     ((fold_text(n), pid) for pid, n in conn.execute("SELECT paper_author_id, author_name_raw FROM paper_author").fetchall()))
    conn.executemany("UPDATE mv_paper_listing SET search_fold_col = ? WHERE paper_id = ?",
                     ((fold_text(t), pid) for pid, t in conn.execute("SELECT paper_id, title FROM mv_paper_listing").fetchall()))
    conn.commit()
    conn.close()



DEADLINE_COLS = ("cfp_deadline", "cfp_status", "cfp_verified_at", "acceptance_date",
                 "registration_deadline", "program_publication")


def apply_deadlines(db: Path) -> None:
    """Carry CFP, acceptance and registration dates into the seed `edition` table.

    The canonical build has no deadline columns, so they come from two repo sources:
    the legacy snapshot in data/deadlines/cfp_baseline.csv, then the registry's
    `administrative` block, which overrides the baseline wherever it has a value.
    A registry submission deadline is owner-supplied, so it is marked `confirmed`.
    """
    import csv
    import sqlite3

    import yaml

    conn = sqlite3.connect(db)
    with (ROOT / "data" / "deadlines" / "cfp_baseline.csv").open(encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            values = [row[col] or None for col in DEADLINE_COLS]
            conn.execute(
                f"UPDATE edition SET {', '.join(c + '=?' for c in DEADLINE_COLS)} WHERE edition_id=?",
                [*values, row["edition_id"]],
            )
    registry = yaml.safe_load((ROOT / "registry" / "conferences.yaml").read_text(encoding="utf-8"))
    for series in registry.get("series", []):
        for edition in series.get("editions", []):
            admin = edition.get("administrative") or {}
            values = {
                "cfp_deadline": admin.get("submission_deadline"),
                "acceptance_date": admin.get("acceptance_date"),
                "registration_deadline": admin.get("registration_deadline"),
                "program_publication": admin.get("program_publication"),
            }
            values = {key: value for key, value in values.items() if value}
            if not values:
                continue
            if "cfp_deadline" in values:
                values["cfp_status"] = "confirmed"
            conn.execute(
                f"UPDATE edition SET {', '.join(key + '=?' for key in values)} WHERE edition_id=?",
                [*values.values(), edition["id"]],
            )
    conn.commit()
    conn.close()


def main() -> int:
    if not SRC.exists():
        print(f"missing {SRC}", file=sys.stderr)
        return 2
    # Remove the DB and any WAL/SHM sidecars left by an interrupted run; a stale -wal
    # next to a fresh file makes SQLite fail with "disk I/O error".
    for stale in (OUT_DB, OUT_DB.with_name(OUT_DB.name + "-wal"), OUT_DB.with_name(OUT_DB.name + "-shm")):
        if stale.exists():
            stale.unlink()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    import sqlite3

    conn = sqlite3.connect(OUT_DB)
    conn.executescript(SCHEMA.read_text(encoding="utf-8"))
    conn.commit()
    conn.execute("PRAGMA journal_mode=WAL")
    # The canonical build is the only source: data/serve/supabase/live.sqlite is a
    # stale snapshot of an older canonical build (it still has the unfixed IFABS/EFA/SFS
    # affiliations), so it must not feed a new seed (CLAUDE.md: regenerate from canonical).
    source = SRC
    print(f"base source: {source}", flush=True)
    conn.execute("ATTACH DATABASE ? AS src", (f"file:{source}?mode=ro",))
    base = ["series", "series_alias", "edition", "raw_file", "session", "paper", "paper_author",
            "paper_jel", "affiliation_match", "institution", "institution_alias",
            "extraction_run", "series_cycle_ref"]
    for table in base:
        src_cols = [r[1] for r in conn.execute(f"PRAGMA src.table_info({table})").fetchall()]
        if not src_cols:
            continue
        dst_cols = [r[1] for r in conn.execute(f"PRAGMA main.table_info({table})").fetchall()]
        cols = [c for c in dst_cols if c in src_cols]
        collist = ", ".join(f'"{c}"' for c in cols)
        conn.execute(f'INSERT INTO main."{table}" ({collist}) SELECT {collist} FROM src."{table}"')
    conn.commit()
    conn.close()
    print("copied base tables", flush=True)
    apply_deadlines(OUT_DB)
    print("deadlines applied", flush=True)

    run(MATERIALIZE_SQL)
    print("materialised facts/jel/baseline", flush=True)

    # Remaining aggregates (institution/conference/jel/author summaries, profiles, openness, paper listings).
    run(AGGREGATES_SQL)
    print("materialised aggregates", flush=True)

    run("ALTER TABLE paper ADD COLUMN search_fold_col TEXT;" if not has_col(OUT_DB, 'paper', 'search_fold_col') else "SELECT 1;")
    run("ALTER TABLE paper_author ADD COLUMN search_fold_col TEXT;" if not has_col(OUT_DB, 'paper_author', 'search_fold_col') else "SELECT 1;")
    run("ALTER TABLE mv_paper_listing ADD COLUMN search_fold_col TEXT;" if not has_col(OUT_DB, 'mv_paper_listing', 'search_fold_col') else "SELECT 1;")
    fold_sql(OUT_DB)
    run("CREATE INDEX IF NOT EXISTS idx_paper_fold ON paper (search_fold_col);")
    run("CREATE INDEX IF NOT EXISTS idx_pa_fold ON paper_author (search_fold_col);")
    print("folded search columns populated", flush=True)

    # Slugs via web/lib/slug.ts.
    script = ROOT / "workers" / "api" / "src" / "corpus" / "_slugs.mts"
    script.write_text(SLUGS_TS, encoding="utf-8")
    out_json = OUT_DIR / "_slugs.json"
    try:
        subprocess.run(["node", str(script), str(OUT_DB), str(out_json)], check=True)
        import json

        slugs = json.loads(out_json.read_text())
        conn = sqlite3.connect(OUT_DB)
        conn.executemany("INSERT OR REPLACE INTO entity_slug_institution (institution_id, slug) VALUES (?, ?)", slugs["institutions"])
        conn.executemany("INSERT OR REPLACE INTO entity_slug_author (author_key, author_name_raw, slug) VALUES (?, ?, ?)", slugs["authors"])
        conn.commit()
        conn.close()
        out_json.unlink()
    finally:
        if script.exists():
            script.unlink()
    print("slugs computed")

    run(SEARCH_ENTITIES_SQL)
    run("CREATE INDEX IF NOT EXISTS idx_mvs_etype ON mv_search_entities (entity_type);")
    # Add generated folded columns (populated by the node folding pass below).
    # (populated by the node folding pass below)

    # FTS5 trigram table for fast substring candidate matching (D1 supports it).
    run("CREATE VIRTUAL TABLE IF NOT EXISTS search_fts_entities USING fts5(entity_type UNINDEXED, entity_id UNINDEXED, search_text, tokenize='trigram');")
    run("INSERT INTO search_fts_entities(entity_type, entity_id, search_text) SELECT entity_type, entity_id, lower(search_text) FROM mv_search_entities;")
    print("search entities materialised")

    # Planner statistics (sqlite_stat1). Without them SQLite guesses join orders and
    # picks a full scan of affiliation_match for the co-authorship query in
    # shared/d1/functions/relations.ts, which hangs on large institutions (e.g. NBER).
    # Must run after every table and index exists.
    run("ANALYZE;")
    print("planner statistics written (ANALYZE)")

    scrub_nul(OUT_DB)
    # Fold the WAL into the main file and return to rollback-journal mode, so the
    # committed seed is one self-contained file (a WAL-mode seed reports ~0.4 MB here
    # while the data sits in seed.sqlite-wal).
    conn = sqlite3.connect(OUT_DB)
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.execute("PRAGMA journal_mode=DELETE")
    conn.close()
    for sidecar in (OUT_DB.with_name(OUT_DB.name + "-wal"), OUT_DB.with_name(OUT_DB.name + "-shm")):
        if sidecar.exists():
            sidecar.unlink()
    size = OUT_DB.stat().st_size / 1e6
    print(f"seed.sqlite ready: {size:.1f} MB")
    return 0


AGGREGATES_SQL = r"""
-- mv_author_summary
INSERT INTO mv_author_summary (author_name_raw, appearances, papers)
SELECT pa.author_name_raw, COUNT(*), COUNT(DISTINCT pa.paper_id)
FROM paper_author pa
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
WHERE pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer')
GROUP BY pa.author_name_raw;

-- mv_institution_summary
INSERT INTO mv_institution_summary (institution_id, canonical_name, ror_id, country, papers, appearances, conferences, editions, ror_status)
SELECT i.institution_id, i.canonical_name, i.ror_id, i.country,
       COUNT(DISTINCT pi.paper_id) AS papers,
       COUNT(*) AS appearances,
       COUNT(DISTINCT f.series_id) AS conferences,
       COUNT(DISTINCT f.edition_id) AS editions,
       i.ror_status
FROM institution i
JOIN mv_paper_institutions pi ON pi.institution_id = i.institution_id
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
GROUP BY i.institution_id;

-- mv_institution_top_conferences
INSERT INTO mv_institution_top_conferences (institution_id, series_id, edition_id, canonical_name, year, papers)
WITH ed AS (
  SELECT pi.institution_id, f.series_id, f.edition_id, f.year, COUNT(DISTINCT pi.paper_id) AS papers
  FROM mv_paper_institutions pi
  JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
  GROUP BY pi.institution_id, f.series_id, f.edition_id, f.year
),
latest AS (
  SELECT institution_id, series_id, MAX(year) AS year FROM ed GROUP BY institution_id, series_id
)
SELECT e.institution_id, e.series_id, e.edition_id, i.canonical_name, e.year, e.papers
FROM ed e
JOIN latest l ON l.institution_id = e.institution_id AND l.series_id = e.series_id AND l.year = e.year
JOIN institution i ON i.institution_id = e.institution_id
GROUP BY e.institution_id, e.series_id
ORDER BY e.institution_id, e.papers DESC;

-- mv_institution_jel_profile
INSERT INTO mv_institution_jel_profile (institution_id, jel_letter, jel_level2, papers)
SELECT pi.institution_id, j.jel_letter, j.jel_level2, COUNT(DISTINCT pi.paper_id)
FROM mv_paper_institutions pi
JOIN mv_paper_facts j ON j.paper_id = pi.paper_id
WHERE j.jel_level2 IS NOT NULL
GROUP BY pi.institution_id, j.jel_level2;

-- mv_conference_summary (mirrors Supabase migration 0015)
INSERT INTO mv_conference_summary (edition_id, series_id, year, papers, institutions, policy_papers)
SELECT f.edition_id, f.series_id, f.year,
       COUNT(DISTINCT f.paper_id) AS papers,
       COUNT(DISTINCT CASE WHEN i.ror_id IS NOT NULL THEN pi.institution_id END) AS institutions,
       COUNT(CASE WHEN i.ror_id LIKE '%ror.org%' THEN 1 END) AS policy_papers
FROM mv_paper_facts f
LEFT JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
LEFT JOIN institution i ON i.institution_id = pi.institution_id
GROUP BY f.edition_id, f.series_id, f.year;

-- mv_conference_top_institutions
INSERT INTO mv_conference_top_institutions (edition_id, institution_id, canonical_name, country, papers, share)
SELECT x.edition_id, x.institution_id, i.canonical_name, i.country, x.papers,
       ROUND(x.papers * 1.0 / SUM(x.papers) OVER (PARTITION BY x.edition_id), 6)
FROM (
  SELECT pi.institution_id, f.edition_id, COUNT(DISTINCT pi.paper_id) AS papers
  FROM mv_paper_institutions pi
  JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
  GROUP BY pi.institution_id, f.edition_id
) x
JOIN institution i ON i.institution_id = x.institution_id;

-- mv_conference_jel_profile
INSERT INTO mv_conference_jel_profile (edition_id, jel_letter, jel_level2, papers)
SELECT edition_id, jel_letter, jel_level2, COUNT(DISTINCT paper_id)
FROM mv_paper_facts
WHERE jel_level2 IS NOT NULL
GROUP BY edition_id, jel_level2;

-- mv_jel_by_conference
INSERT INTO mv_jel_by_conference (edition_id, series_id, year, status, jel_letter, jel_level2, papers)
SELECT p.edition_id, e.series_id, e.year, e.status, substr(p.jel_level2, 1, 1), p.jel_level2, p.papers
FROM mv_conference_jel_profile p
JOIN edition e ON e.edition_id = p.edition_id
WHERE p.jel_level2 IS NOT NULL;

-- mv_conference_openness (mirrors Supabase migrations 0026/0027/0049)
WITH p AS (
  SELECT paper_id, edition_id FROM mv_paper_facts
),
inst AS (
  SELECT p.edition_id, pi.institution_id,
         COUNT(DISTINCT p.paper_id) AS n,
         COUNT(DISTINCT p.paper_id) * 1.0
           / SUM(COUNT(DISTINCT p.paper_id)) OVER (PARTITION BY p.edition_id) AS share
  FROM p JOIN mv_paper_institutions pi ON pi.paper_id = p.paper_id
  JOIN institution i ON i.institution_id = pi.institution_id
  WHERE i.ror_id IS NOT NULL
  GROUP BY p.edition_id, pi.institution_id
),
inst_ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY edition_id ORDER BY share DESC, institution_id) AS rn
  FROM inst
),
inst_stats AS (
  SELECT edition_id,
         ROUND(SUM(share * share), 6) AS hhi,
         ROUND(SUM(CASE WHEN rn <= 3 THEN share ELSE 0 END), 4) AS top3_share
  FROM inst_ranked GROUP BY edition_id
),
country AS (
  SELECT p.edition_id, i.country,
         COUNT(DISTINCT p.paper_id) AS n,
         COUNT(DISTINCT p.paper_id) * 1.0
           / SUM(COUNT(DISTINCT p.paper_id)) OVER (PARTITION BY p.edition_id) AS share
  FROM p JOIN mv_paper_institutions pi ON pi.paper_id = p.paper_id
  JOIN institution i ON i.institution_id = pi.institution_id
  WHERE i.ror_id IS NOT NULL AND i.country IS NOT NULL AND i.country <> ''
  GROUP BY p.edition_id, i.country
),
country_ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY edition_id ORDER BY n DESC, country) AS rn
  FROM country
),
country_stats AS (
  SELECT edition_id,
         ROUND(SUM(share * share), 6) AS hhi,
         ROUND(SUM(CASE WHEN rn <= 3 THEN share ELSE 0 END), 4) AS top3_share
  FROM country_ranked GROUP BY edition_id
),
jel AS (
  SELECT edition_id, jel_level2, COUNT(DISTINCT paper_id) AS n
  FROM mv_paper_facts WHERE jel_level2 IS NOT NULL
  GROUP BY edition_id, jel_level2
),
jel_ranked AS (
  SELECT edition_id, jel_level2, n,
         n * 1.0 / SUM(n) OVER (PARTITION BY edition_id) AS share,
         ROW_NUMBER() OVER (PARTITION BY edition_id ORDER BY n DESC, jel_level2) AS rn
  FROM jel
),
jel_stats AS (
  SELECT edition_id,
         ROUND(SUM(share * share), 6) AS hhi,
         MAX(CASE WHEN rn = 1 THEN jel_level2 END) AS top_jel,
         ROUND(MAX(CASE WHEN rn = 1 THEN share END), 4) AS top_jel_share
  FROM jel_ranked GROUP BY edition_id
)
INSERT INTO mv_conference_openness (edition_id, papers, inst_n, country_n, jel_n, inst_hhi, country_hhi, jel_hhi, host_institution, host_share, institution_top3_share, country_top3_share, top_jel, top_jel_share)
SELECT pc.edition_id, pc.papers,
       COALESCE((SELECT COUNT(DISTINCT institution_id) FROM inst WHERE inst.edition_id = pc.edition_id), 0),
       COALESCE((SELECT COUNT(DISTINCT country) FROM country WHERE country.edition_id = pc.edition_id), 0),
       COALESCE((SELECT COUNT(DISTINCT jel_level2) FROM jel WHERE jel.edition_id = pc.edition_id), 0),
       ih.hhi, ch.hhi, jh.hhi, e.host_institution,
       (SELECT ROUND(SUM(x.share), 4)
          FROM inst x JOIN institution hi ON hi.institution_id = x.institution_id
         WHERE x.edition_id = pc.edition_id
           AND e.host_institution IS NOT NULL
           AND lower(hi.canonical_name) = lower(e.host_institution)),
       ih.top3_share, ch.top3_share, jh.top_jel, jh.top_jel_share
FROM mv_conference_summary pc
JOIN edition e ON e.edition_id = pc.edition_id
LEFT JOIN inst_stats ih ON ih.edition_id = pc.edition_id
LEFT JOIN country_stats ch ON ch.edition_id = pc.edition_id
LEFT JOIN jel_stats jh ON jh.edition_id = pc.edition_id;

-- mv_edition_paper_rows (with authors_detail JSON)
INSERT INTO mv_edition_paper_rows (edition_id, paper_id, series_id, year, series_name, title, session_name, session_ordinal, authors, institutions, institution_ids, jel_codes, authors_detail)
SELECT f.edition_id, f.paper_id, f.series_id, f.year, se.name, p.title, s.name,
       COALESCE(s.ordinal, 2147483647),
       (SELECT group_concat(pa.author_name_raw, '; ')
          FROM (SELECT a.author_name_raw FROM paper_author a
                 WHERE a.paper_id = f.paper_id AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer'))
                 ORDER BY a.position) pa),
       (SELECT group_concat(canonical_name, '; ')
          FROM (SELECT DISTINCT i.canonical_name FROM mv_paper_institutions mi JOIN institution i ON i.institution_id = mi.institution_id WHERE mi.paper_id = f.paper_id ORDER BY i.canonical_name)),
       (SELECT json_group_array(institution_id) FROM (SELECT DISTINCT mi.institution_id FROM mv_paper_institutions mi WHERE mi.paper_id = f.paper_id ORDER BY mi.institution_id)),
       (SELECT json_group_array(code) FROM (SELECT DISTINCT j.code FROM mv_current_paper_jel j WHERE j.paper_id = f.paper_id ORDER BY j.code)),
       (SELECT json_group_array(json_object('name', a.author_name_raw, 'position', a.position, 'institutions',
            (SELECT json_group_array(json_object('id', inst.institution_id, 'name', inst.canonical_name))
               FROM (SELECT am2.institution_id, ii.canonical_name
                     FROM affiliation_match am2 JOIN institution ii ON ii.institution_id = am2.institution_id
                     WHERE am2.paper_author_id = a.paper_author_id AND am2.institution_id IS NOT NULL
                       AND am2.status IN ('auto','confirmed')
                       AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am2.affiliation_match_id)
                     ORDER BY ii.canonical_name) inst)))
          FROM (SELECT pa2.paper_author_id, pa2.author_name_raw, pa2.position FROM paper_author pa2 WHERE pa2.paper_id = f.paper_id ORDER BY pa2.position) a)
FROM mv_paper_facts f
JOIN paper p ON p.paper_id = f.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = f.edition_id
JOIN series se ON se.series_id = e.series_id
LEFT JOIN (SELECT paper_author_id, institution_id, canonical_name FROM (SELECT am.paper_author_id, am.institution_id, i.canonical_name FROM affiliation_match am JOIN institution i ON i.institution_id = am.institution_id WHERE am.institution_id IS NOT NULL AND am.status IN ('auto','confirmed') AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am.affiliation_match_id ORDER BY am.paper_author_id, i.canonical_name) GROUP BY am.paper_author_id, am.institution_id) x) z ON 1=0;

-- mv_paper_listing (scalar view of mv_edition_paper_rows without authors_detail)
INSERT INTO mv_paper_listing (edition_id, paper_id, series_id, year, series_name, title, session_name, authors, institutions, institution_ids, jel_codes)
SELECT edition_id, paper_id, series_id, year, series_name, title, session_name, authors, institutions, institution_ids, jel_codes
FROM mv_edition_paper_rows;
"""

if __name__ == "__main__":
    raise SystemExit(main())

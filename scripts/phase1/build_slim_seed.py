#!/usr/bin/env python3
"""Phase 1 (offline, no D1 writes): build an estimate copy of the proposed slim
serving DB from `workers/api/src/corpus/seed.sqlite` and report:
  - per-table logical row counts
  - per-table index counts + estimated D1 rowsWritten for a full seed
  - FTS5 shadow-table row counts
Also leaves `/tmp/slim-seed.sqlite` for EXPLAIN QUERY PLAN / scanstats tests.

Run: .venv/bin/python scripts/phase1/build_slim_seed.py
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "workers/api/src/corpus/seed.sqlite"
OUT = Path("/tmp/slim-seed.sqlite")

SCHEMA = r"""
PRAGMA journal_mode=OFF;
PRAGMA synchronous=OFF;
CREATE TABLE paper_search (
  id INTEGER PRIMARY KEY,
  paper_id TEXT NOT NULL UNIQUE,
  edition_id TEXT,
  series_id TEXT,
  series_name TEXT,
  year INTEGER,
  title TEXT,
  session_name TEXT,
  authors TEXT,
  institutions TEXT,
  institution_ids TEXT,
  institution_slugs TEXT,
  jel_codes TEXT,
  authors_detail TEXT,
  search_text TEXT
);
CREATE TABLE paper_institution_sort (
  institution_id TEXT,
  year INTEGER,
  edition_id TEXT,
  title TEXT,
  paper_rowid INTEGER,
  PRIMARY KEY (institution_id, year DESC, edition_id, title, paper_rowid)
) WITHOUT ROWID;
CREATE TABLE paper_edition_sort (
  edition_id TEXT,
  year INTEGER,
  title TEXT,
  paper_rowid INTEGER,
  PRIMARY KEY (edition_id, year DESC, title, paper_rowid)
) WITHOUT ROWID;
CREATE TABLE paper_jel_sort (
  jel_code TEXT,
  year INTEGER,
  edition_id TEXT,
  title TEXT,
  paper_rowid INTEGER,
  PRIMARY KEY (jel_code, year DESC, edition_id, title, paper_rowid)
) WITHOUT ROWID;
CREATE TABLE search_entities (
  id INTEGER PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  label TEXT,
  sublabel TEXT,
  search_text TEXT,
  aliases TEXT,
  weight REAL DEFAULT 1
);
CREATE VIRTUAL TABLE paper_fts USING fts5(search_text, content='', tokenize='unicode61', prefix='2 3');
CREATE VIRTUAL TABLE search_entities_fts USING fts5(search_text, content='', tokenize='unicode61', prefix='2 3');
CREATE TABLE slug_institution (
  slug TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE slug_author (
  slug TEXT PRIMARY KEY,
  author_name_raw TEXT NOT NULL,
  author_key TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE institution_basic (
  institution_id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  country TEXT,
  ror_id TEXT
) WITHOUT ROWID;
CREATE TABLE series_alert_signals (
  series_id TEXT PRIMARY KEY,
  latest_edition_id TEXT,
  latest_year INTEGER,
  institution_ids TEXT,
  jel_letters TEXT
) WITHOUT ROWID;
"""


def fold(text: str) -> str:
    FROM = "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ"
    TO = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY"
    return " ".join((text or "").translate(str.maketrans(FROM, TO)).lower().split())


def main() -> int:
    if OUT.exists():
        OUT.unlink()
    src = sqlite3.connect(f"file:{SRC}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    out = sqlite3.connect(OUT)
    out.executescript(SCHEMA)
    out.execute("ATTACH DATABASE ? AS src", (f"file:{SRC}?mode=ro",))

    # canonical slug maps (local seed has author_key/author_name_raw swapped in the
    # earlier build; normalize from seed columns, dedupe).
    inst_slugs = {}
    for r in src.execute("select institution_id, slug from entity_slug_institution"):
        inst_slugs[r["institution_id"]] = r["slug"]
    author_slugs = {}
    for r in src.execute("select author_name_raw, author_key, slug from entity_slug_author order by slug"):
        key = r["author_name_raw"]
        raw = r["author_key"]
        if key not in author_slugs:
            author_slugs[key] = (raw, r["slug"])

    # paper_search
    id_by_paper = {}
    rows = src.execute(
        "select edition_id, paper_id, series_id, year, series_name, title, session_name, authors, institutions, institution_ids, jel_codes, search_fold_col from mv_paper_listing order by paper_id"
    ).fetchall()
    ed_rows = {r["paper_id"]: r["authors_detail"] for r in src.execute("select paper_id, authors_detail from mv_edition_paper_rows")}
    pid = 0
    for r in rows:
        pid += 1
        id_by_paper[r["paper_id"]] = pid
        try:
            inst_ids = json.loads(r["institution_ids"] or "[]")
        except Exception:
            inst_ids = []
        inst_slug_map = {i: inst_slugs[i] for i in inst_ids if i in inst_slugs}
        try:
            detail = json.loads(ed_rows.get(r["paper_id"]) or "[]")
        except Exception:
            detail = []
        enriched = []
        for a in detail:
            key = (a.get("name") or "").strip().lower()
            raw, slug = author_slugs.get(key, (a.get("name"), None))
            enriched.append({
                **a,
                "slug": slug,
                "institutions": [{**inst, "slug": inst_slugs.get(inst.get("id"))} for inst in (a.get("institutions") or [])],
            })
        search_text = fold(f"{r['title'] or ''} {r['authors'] or ''}")
        out.execute(
            "insert into paper_search values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (pid, r["paper_id"], r["edition_id"], r["series_id"], r["series_name"], r["year"], r["title"], r["session_name"],
             r["authors"], r["institutions"], json.dumps(inst_ids, separators=(",", ":")), json.dumps(inst_slug_map, separators=(",", ":")),
             r["jel_codes"], json.dumps(enriched, separators=(",", ":"), ensure_ascii=False), search_text),
        )
        out.execute("insert into paper_fts(rowid, search_text) values (?, ?)", (pid, search_text))

    # sort tables
    out.execute(
        "insert or ignore into paper_institution_sort (institution_id, year, edition_id, title, paper_rowid) "
        "select mi.institution_id, s.year, s.edition_id, s.title, s.id from src.mv_paper_institutions mi join paper_search s on s.paper_id = mi.paper_id"
    )
    out.execute(
        "insert or ignore into paper_edition_sort (edition_id, year, title, paper_rowid) "
        "select edition_id, year, title, id from paper_search"
    )
    out.execute(
        "insert or ignore into paper_jel_sort (jel_code, year, edition_id, title, paper_rowid) "
        "select j.code, s.year, s.edition_id, s.title, s.id from src.mv_current_paper_jel j join paper_search s on s.paper_id = j.paper_id"
    )

    # search entities + FTS
    eid = 0
    for r in src.execute("select entity_type, entity_id, label, sublabel, search_text, aliases, weight from mv_search_entities order by entity_type, entity_id"):
        eid += 1
        text = fold(f"{r['search_text'] or ''} {r['label'] or ''}")
        try:
            aliases = json.loads(r["aliases"] or "[]")
        except Exception:
            aliases = []
        if aliases:
            text = fold(text + " " + " ".join(str(a) for a in aliases))
        out.execute(
            "insert into search_entities values (?,?,?,?,?,?,?,?)",
            (eid, r["entity_type"], r["entity_id"], r["label"], r["sublabel"], r["search_text"], json.dumps(aliases), r["weight"]),
        )
        out.execute("insert into search_entities_fts(rowid, search_text) values (?, ?)", (eid, text))

    # slugs + institution_basic
    out.executemany("insert into slug_institution (slug, institution_id) values (?, ?)", list(inst_slugs.items()))
    out.executemany("insert into slug_author (slug, author_name_raw, author_key) values (?, ?, ?)",
                    [(slug, raw, key) for key, (raw, slug) in author_slugs.items()])
    out.executemany(
        "insert into institution_basic (institution_id, canonical_name, country, ror_id) values (?, ?, ?, ?)",
        [(r["institution_id"], r["canonical_name"], r["country"], r["ror_id"]) for r in src.execute("select institution_id, canonical_name, country, ror_id from institution")],
    )

    # series_alert_signals: latest published edition per series
    summaries = {r["edition_id"]: r["papers"] for r in src.execute("select edition_id, papers from mv_conference_summary")}
    latest = {}
    for r in src.execute("select edition_id, series_id, year from edition where status <> 'gone'"):
        if summaries.get(r["edition_id"], 0) <= 0:
            continue
        cur = latest.get(r["series_id"])
        if cur is None or r["year"] > cur[1]:
            latest[r["series_id"]] = (r["edition_id"], r["year"])
    for series_id, (edition_id, year) in latest.items():
        inst = [r[0] for r in src.execute("select distinct mi.institution_id from mv_paper_institutions mi join mv_paper_facts f on f.paper_id = mi.paper_id where f.edition_id = ?", (edition_id,))]
        jel = [r[0] for r in src.execute("select distinct jel_letter from mv_conference_jel_profile where edition_id = ? and jel_letter is not null", (edition_id,))]
        out.execute(
            "insert into series_alert_signals values (?,?,?,?,?)",
            (series_id, edition_id, year, json.dumps(inst, separators=(",", ":")), json.dumps(jel, separators=(",", ":"))),
        )

    out.commit()

    # report rows + estimated D1 rowsWritten
    print(f"{'table':28} {'rows':>8} {'idx':>4} {'est_writes':>10}")
    total_rows = 0
    total_writes = 0
    tables = [r[0] for r in out.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like 'paper_fts%' and name not like 'search_entities_fts%' order by name")]
    for t in tables:
        n = out.execute(f'select count(*) from "{t}"').fetchone()[0]
        idx = out.execute(f"select count(*) from sqlite_master where type='index' and tbl_name='{t}' and sql is not null").fetchone()[0]
        # rowid tables with non-integer PK have an autoindex (not listed with sql? listed in sqlite_master with sql null)
        auto = out.execute(f"select count(*) from sqlite_master where type='index' and tbl_name='{t}' and sql is null").fetchone()[0]
        is_without_rowid = "WITHOUT ROWID" in (out.execute("select sql from sqlite_master where name=?", (t,)).fetchone()[0] or "").upper()
        has_integer_pk = t == "paper_search" or t == "search_entities"
        # base row + indexes (rowid table: table + all indexes incl autoindex; WITHOUT ROWID: table only + secondary indexes)
        if is_without_rowid:
            writes = n * (1 + idx)
        else:
            writes = n * (1 + idx + auto)
        total_rows += n
        total_writes += writes
        print(f"{t:28} {n:8d} {idx + auto:4d} {writes:10d}")

    print("\nFTS shadow tables:")
    for t in ["paper_fts_data", "paper_fts_idx", "paper_fts_docsize", "paper_fts_config",
              "search_entities_fts_data", "search_entities_fts_idx", "search_entities_fts_docsize", "search_entities_fts_config"]:
        n = out.execute(f'select count(*) from "{t}"').fetchone()[0]
        print(f"  {t:28} rows={n}")
    fts_rows = sum(out.execute(f'select count(*) from "{t}"').fetchone()[0] for t in [
        "paper_fts_data", "paper_fts_idx", "paper_fts_docsize", "paper_fts_config",
        "search_entities_fts_data", "search_entities_fts_idx", "search_entities_fts_docsize", "search_entities_fts_config"])
    print(f"\nlogical rows: {total_rows}")
    print(f"estimated normal-table rowsWritten (table + indexes): {total_writes}")
    print(f"FTS shadow rows (present in local SQLite; D1 FTS writes likely similar order): {fts_rows}")
    print(f"estimated total initial rowsWritten (conservative): {total_writes + fts_rows}")
    out.close()
    src.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

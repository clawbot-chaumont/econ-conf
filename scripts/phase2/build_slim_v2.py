#!/usr/bin/env python3
"""Phase 2 Step 1 (offline only, zero D1 writes/reads): build the proposed
`econ-conf-corpus-v2` slim serving DB from the local canonical seed.

Locked constraints:
  - slug is the only identity for authors and institutions
  - scalar jel_code (1 JEL per paper in this corpus)
  - sort tables use integer paper_rowid and WITHOUT ROWID
  - external-content FTS5 (content='paper_search', content_rowid='id',
    columnsize=0) so incremental deletes are portable on D1 and no text is
    duplicated
  - prefix='2' (to be compared with none / '2 3' in the Step 1 report)

Outputs /tmp/slim-v2.sqlite and prints exact row / estimated rowsWritten /
asset-file-count numbers. Nothing is sent to Cloudflare.

Run: .venv/bin/python scripts/phase2/build_slim_v2.py
"""
from __future__ import annotations

import json
import math
import re
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "workers/api/src/corpus/seed.sqlite"
OUT = Path("/tmp/slim-v2.sqlite")
FILTER_MIGRATION = ROOT / "web/migrations/corpus-v2/0003_filter_sort.sql"

PAGE_SIZE = 40
AUTHOR_BUCKETS = 512

SCHEMA = r"""
PRAGMA journal_mode=OFF;
PRAGMA synchronous=OFF;
PRAGMA foreign_keys=OFF;

CREATE TABLE paper_search (
  id INTEGER PRIMARY KEY,
  paper_id TEXT NOT NULL UNIQUE,
  edition_id TEXT NOT NULL,
  series_id TEXT,
  series_name TEXT,
  year INTEGER,
  title TEXT,
  session_name TEXT,
  authors TEXT,
  institutions TEXT,
  institution_slugs TEXT,
  jel_code TEXT,
  authors_detail TEXT,
  search_text TEXT
);

CREATE TABLE paper_institution_sort (
  institution_slug TEXT NOT NULL,
  year INTEGER,
  edition_id TEXT,
  title TEXT,
  paper_rowid INTEGER NOT NULL,
  PRIMARY KEY (institution_slug, year DESC, edition_id, title, paper_rowid)
) WITHOUT ROWID;

CREATE TABLE paper_edition_sort (
  edition_id TEXT NOT NULL,
  year INTEGER,
  title TEXT,
  paper_rowid INTEGER NOT NULL,
  PRIMARY KEY (edition_id, year DESC, title, paper_rowid)
) WITHOUT ROWID;

CREATE TABLE paper_jel_sort (
  jel_code TEXT NOT NULL,
  year INTEGER,
  edition_id TEXT,
  title TEXT,
  paper_rowid INTEGER NOT NULL,
  PRIMARY KEY (jel_code, year DESC, edition_id, title, paper_rowid)
) WITHOUT ROWID;

-- Explicit covering indexes (same shape as the WITHOUT ROWID PKs) so plans
-- report USING COVERING INDEX; migration 0001_listing_covering_indexes.sql.
CREATE INDEX idx_paper_jel_sort_listing
  ON paper_jel_sort (jel_code, year DESC, edition_id, title, paper_rowid);
CREATE INDEX idx_paper_institution_sort_listing
  ON paper_institution_sort (institution_slug, year DESC, edition_id, title, paper_rowid);
CREATE INDEX idx_paper_edition_sort_listing
  ON paper_edition_sort (edition_id, year DESC, title, paper_rowid);

-- Precomputed listing totals (migration 0002_listing_totals.sql): removes
-- COUNT(*) from the JEL / institution / edition listing request paths.
CREATE TABLE paper_listing_totals (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  year INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (scope, key, year)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE paper_fts USING fts5(
  search_text,
  content='paper_search',
  content_rowid='id',
  tokenize='unicode61',
  prefix='2',
  columnsize=0
);
"""

FOLD_FROM = "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ"
FOLD_TO = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY"
TRANS = str.maketrans(FOLD_FROM, FOLD_TO)


def fold(text: str) -> str:
    return " ".join((text or "").translate(TRANS).lower().split())


def slugify(text: str) -> str:
    s = (text or "").translate(TRANS).lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


def author_bucket(slug: str) -> int:
    # deterministic FNV-1a 32-bit bucket, no Python hash randomisation
    h = 2166136261
    for b in slug.encode("utf-8"):
        h ^= b
        h = (h * 16777619) & 0xFFFFFFFF
    return h % AUTHOR_BUCKETS


def main() -> int:
    if OUT.exists():
        OUT.unlink()
    src = sqlite3.connect(f"file:{SRC}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    out = sqlite3.connect(OUT)
    out.executescript(SCHEMA)
    out.execute("ATTACH DATABASE ? AS src", (f"file:{SRC}?mode=ro",))

    # ---- maps -----------------------------------------------------------
    inst_slug = {}
    inst_id_by_slug = {}
    for r in src.execute("select institution_id, slug from entity_slug_institution"):
        inst_slug[r["institution_id"]] = r["slug"]
        inst_id_by_slug[r["slug"]] = r["institution_id"]

    # Seed (web/scripts/d1_make_seed.py) writes author_key = name.toLowerCase().trim()
    # and author_name_raw = display name. Lookups below use the folded name.
    author_slug_by_key = {}
    author_raw_by_slug = {}
    for r in src.execute("select author_key, author_name_raw, slug from entity_slug_author"):
        folded_key, display_raw, slug = r["author_key"], r["author_name_raw"], r["slug"]
        author_slug_by_key[folded_key] = slug
        author_raw_by_slug[slug] = display_raw

    # ---- paper_search + FTS index --------------------------------------
    detail_by_paper = {}
    for r in src.execute("select paper_id, authors_detail from mv_edition_paper_rows"):
        if r["paper_id"] not in detail_by_paper:
            detail_by_paper[r["paper_id"]] = r["authors_detail"] or "[]"

    jel_by_paper = {}
    for r in src.execute("select paper_id, code from mv_current_paper_jel"):
        jel_by_paper.setdefault(r["paper_id"], r["code"])

    inst_ids_by_paper = defaultdict(list)
    for r in src.execute("select paper_id, institution_id from mv_paper_institutions order by paper_id, institution_id"):
        inst_ids_by_paper[r["paper_id"]].append(r["institution_id"])

    rows = src.execute(
        "select edition_id, paper_id, series_id, year, series_name, title, session_name, authors, institutions from mv_paper_listing order by paper_id"
    ).fetchall()
    rowid_by_paper = {}
    enriched_details = {}
    search_texts = []
    for pid, r in enumerate(rows, start=1):
        paper_id = r["paper_id"]
        rowid_by_paper[paper_id] = pid
        inst_slugs = []
        for iid in inst_ids_by_paper.get(paper_id, []):
            s = inst_slug.get(iid)
            if s and s not in inst_slugs:
                inst_slugs.append(s)
        try:
            detail = json.loads(detail_by_paper.get(paper_id, "[]"))
        except Exception:
            detail = []
        enriched = []
        for a in detail:
            name = (a.get("name") or "").strip()
            slug = author_slug_by_key.get(name.lower())
            insts = []
            for inst in a.get("institutions") or []:
                islug = inst_slug.get(inst.get("id"))
                # Slug is the identity; keep `id` as the slug for existing UI fields.
                insts.append({"id": islug, "name": inst.get("name"), "slug": islug})
            enriched.append({
                "name": a.get("name"),
                "position": a.get("position"),
                "slug": slug,
                "institutions": insts,
            })
        enriched_details[paper_id] = json.dumps(enriched, separators=(",", ":"), ensure_ascii=False)
        stext = fold(f"{r['title'] or ''} {r['authors'] or ''}")
        search_texts.append((pid, stext))
        out.execute(
            "insert into paper_search values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                pid,
                paper_id,
                r["edition_id"],
                r["series_id"],
                r["series_name"],
                r["year"],
                r["title"],
                r["session_name"],
                r["authors"],
                r["institutions"],
                json.dumps(inst_slugs, separators=(",", ":")),
                jel_by_paper.get(paper_id),
                enriched_details[paper_id],
                stext,
            ),
        )

    # External-content FTS: populate index only (paper_search holds the text).
    out.executemany("insert into paper_fts(rowid, search_text) values (?, ?)", search_texts)

    # ---- sort tables (all slugs / integer paper_rowid) -----------------
    out.executemany(
        "insert or ignore into paper_institution_sort (institution_slug, year, edition_id, title, paper_rowid) values (?,?,?,?,?)",
        [
            (inst_slug[iid], r["year"], r["edition_id"], r["title"], rowid_by_paper[r["paper_id"]])
            for r in rows
            for iid in inst_ids_by_paper.get(r["paper_id"], [])
            if iid in inst_slug
        ],
    )
    out.executemany(
        "insert or ignore into paper_edition_sort (edition_id, year, title, paper_rowid) values (?,?,?,?)",
        [(r["edition_id"], r["year"], r["title"], rowid_by_paper[r["paper_id"]]) for r in rows],
    )
    out.executemany(
        "insert or ignore into paper_jel_sort (jel_code, year, edition_id, title, paper_rowid) values (?,?,?,?,?)",
        [
            (jel_by_paper[r["paper_id"]], r["year"], r["edition_id"], r["title"], rowid_by_paper[r["paper_id"]])
            for r in rows
            if r["paper_id"] in jel_by_paper
        ],
    )

    # ---- precomputed listing totals ------------------------------------
    for scope, table, key_col, has_year in (
        ("jel", "paper_jel_sort", "jel_code", True),
        ("institution", "paper_institution_sort", "institution_slug", True),
        ("edition", "paper_edition_sort", "edition_id", True),
    ):
        out.execute(
            f"insert or replace into paper_listing_totals (scope, key, year, n) "
            f"select '{scope}', {key_col}, -9999, count(*) from {table} group by {key_col}"
        )
        if has_year:
            out.execute(
                f"insert or replace into paper_listing_totals (scope, key, year, n) "
                f"select '{scope}', {key_col}, year, count(*) from {table} group by {key_col}, year"
            )
    out.commit()
    # Filter table, year index and year totals: same SQL as the live migration.
    out.executescript(FILTER_MIGRATION.read_text(encoding="utf-8"))
    out.commit()

    # ---- write-count report --------------------------------------------
    print("=== D1 logical / estimated rowsWritten (v2 slim seed) ===")
    total_rows = 0
    total_writes = 0
    tables = [
        r[0]
        for r in out.execute(
            "select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like 'paper_fts%' order by name"
        )
    ]
    for t in tables:
        n = out.execute(f'select count(*) from "{t}"').fetchone()[0]
        idx = out.execute(
            f"select count(*) from sqlite_master where type='index' and tbl_name='{t}' and sql is not null"
        ).fetchone()[0]
        auto = out.execute(
            f"select count(*) from sqlite_master where type='index' and tbl_name='{t}' and sql is null"
        ).fetchone()[0]
        ddl = out.execute("select sql from sqlite_master where name=?", (t,)).fetchone()[0] or ""
        without = "WITHOUT ROWID" in ddl.upper()
        writes = n * (1 + idx) if without else n * (1 + idx + auto)
        total_rows += n
        total_writes += writes
        print(f"  {t:28} rows={n:7d} indexes={idx + auto:2d} est_writes={writes:8d}")

    fts_tables = [
        r[0]
        for r in out.execute(
            "select name from sqlite_master where type='table' and name like 'paper_fts_%' order by name"
        )
    ]
    fts_rows = 0
    print("\n=== FTS shadow tables (external content, columnsize=0, prefix='2') ===")
    for t in fts_tables:
        n = out.execute(f'select count(*) from "{t}"').fetchone()[0]
        fts_rows += n
        print(f"  {t:28} rows={n:7d}")
    print(f"\nlogical normal rows: {total_rows}")
    print(f"estimated normal-table writes: {total_writes}")
    print(f"FTS shadow rows (local proxy): {fts_rows}")
    print(f"TOTAL estimated initial rowsWritten: {total_writes + fts_rows}")
    print(f"with +7% overhead calibration: {round((total_writes + fts_rows) * 1.07)}")

    # ---- asset file-count report ---------------------------------------
    print("\n=== Asset file-count report (Free Tier cap = 20,000 files) ===")
    # author buckets
    author_buckets = set()
    for slug in author_raw_by_slug:
        author_buckets.add(author_bucket(slug))
    n_authors = len(author_raw_by_slug)

    # institution page files (one per slug, bucket option also computed)
    n_inst = len(inst_id_by_slug)

    # papers per edition / per institution (distinct papers)
    per_edition = Counter()
    for r in rows:
        per_edition[r["edition_id"]] += 1
    per_inst = Counter()
    for r in src.execute("select mi.institution_id, count(distinct mi.paper_id) n from mv_paper_institutions mi group by mi.institution_id"):
        s = inst_slug.get(r["institution_id"])
        if s:
            per_inst[s] = r["n"]

    def extra_shards(counts, page=PAGE_SIZE):
        return sum(max(0, math.ceil(n / page) - 1) for n in counts.values() if n > page)

    edition_shards = extra_shards(per_edition)
    # institution pages: page 1 is inside page payload; p2+ emitted only when > PAGE_SIZE
    inst_shards = extra_shards(per_inst)
    inst_with_shards = sum(1 for n in per_inst.values() if n > PAGE_SIZE)

    # suggestions: 2-char prefixes of tokens in search entity search_text (folded)
    # use the same normalization the entity builder will use: label + aliases + search_text
    prefixes_2 = set()
    entities = 0
    for r in src.execute("select entity_type, entity_id, label, sublabel, search_text, aliases from mv_search_entities"):
        entities += 1
        text = fold(f"{r['search_text'] or ''} {r['label'] or ''}")
        try:
            aliases = json.loads(r["aliases"] or "[]")
        except Exception:
            aliases = []
        if aliases:
            text = fold(text + " " + " ".join(str(a) for a in aliases))
        for tok in re.findall(r"[a-z0-9]+", text):
            if len(tok) >= 2:
                prefixes_2.add(tok[:2])
    suggest_2_files = len(prefixes_2)
    # top-N for 1-char queries: one file (or up to 36 small files; reserve 1)
    suggest_top_files = 1

    # JEL browsing payloads: exact codes + 1-char/2-char prefixes
    jel_codes = sorted({c for c in jel_by_paper.values() if c})
    jel_prefixes_1 = sorted({c[0] for c in jel_codes})
    jel_prefixes_2 = sorted({c[:2] for c in jel_codes})
    jel_pages = len(jel_codes) + len(jel_prefixes_1) + len(jel_prefixes_2)
    per_jel_code = Counter(jel_by_paper.values())
    per_jel_prefix2 = Counter()
    per_jel_prefix1 = Counter()
    for c, n in per_jel_code.items():
        per_jel_prefix2[c[:2]] += n
        per_jel_prefix1[c[0]] += n
    jel_extra_shards = extra_shards(per_jel_code) + extra_shards(per_jel_prefix2) + extra_shards(per_jel_prefix1)

    n_series = src.execute("select count(*) from series").fetchone()[0]
    n_editions = src.execute("select count(*) from edition where status <> 'gone'").fetchone()[0]
    n_deadline_pages = n_series  # /deadlines/[slug] per series

    # Series page + edition page. Series/year route can resolve to edition payload.
    page_files = (
        n_series            # /conferences/[series]
        + n_editions        # /conference/[editionId] and /conferences/[series]/[year]
        + n_deadline_pages  # /deadlines/[slug]
        + len(jel_codes)    # /jel/[code] landing pages (full codes)
    )
    misc_files = 6  # manifest, counts, redirects, home payload, indices (institutions/jel), legal/static

    total_individual = (
        len(author_buckets)  # authors bucket files
        + n_inst             # institutions/<slug>.json
        + edition_shards
        + inst_shards
        + suggest_2_files
        + suggest_top_files
        + jel_pages
        + jel_extra_shards
        + page_files
        + misc_files
    )
    # Option B layout: also hash-bucket institution pages (16/bucket) to cut ~3.7k files
    inst_buckets = 256
    total_bucketed_inst = total_individual - n_inst + inst_buckets
    # Option C: opaque auth?? not recommended; show bucketed institution only
    print(f"authors: rows={n_authors}, bucket_files={len(author_buckets)} (fixed bucket space {AUTHOR_BUCKETS})")
    print(f"institutions: rows={n_inst}, individual_page_files={n_inst}, page_files_with_shards={n_inst}+{inst_shards} (of which {inst_with_shards} institutions have p2+ shards)")
    print(f"edition shards p2+: {edition_shards} across {n_editions} editions (page size {PAGE_SIZE})")
    print(f"institution shards p2+: {inst_shards}")
    print(f"suggestion 2-char prefix shards: {suggest_2_files} (+{suggest_top_files} short-query file)")
    print(f"JEL pages: {len(jel_codes)} exact + {len(jel_prefixes_1)} letter + {len(jel_prefixes_2)} level-2 = {jel_pages}; pagination shards p2+: {jel_extra_shards}")
    print(f"series pages={n_series}, edition pages={n_editions}, deadline pages={n_deadline_pages}, jel landing pages={len(jel_codes)}")
    print(f"misc files: {misc_files}")
    print(f"TOTAL files (individual institution pages): {total_individual} / 20000")
    print(f"TOTAL files (hash-bucketed institution pages, 256 files): {total_bucketed_inst} / 20000")

    out.close()
    src.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

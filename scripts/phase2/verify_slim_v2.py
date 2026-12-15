#!/usr/bin/env python3
"""Phase 2 Step 1 offline verification for /tmp/slim-v2.sqlite.

Checks (all local, zero Cloudflare/D1 access):
  - EXPLAIN QUERY PLAN + .scanstats for institution / edition / JEL / FTS pages
  - CROSS JOIN keeps the page CTE as the outer loop (no outer ORDER BY)
  - JEL exact (E52) vs prefix (E5, E) plans
  - external-content FTS5 incremental delete/update works (DELETE command)
  - FTS prefix='2' vs none vs '2 3' shadow-row / result comparison
"""
from __future__ import annotations

import os
import shutil
import sqlite3
import subprocess

DB = "/tmp/slim-v2.sqlite"
SQLITE = "sqlite3"


def run_plan(sql: str, title: str) -> str:
    script = ".scanstats on\n.timer on\n" + sql.strip() + ";\n"
    p = subprocess.run([SQLITE, "-readonly", DB], input=script, text=True, capture_output=True)
    out = p.stdout + p.stderr
    keep = [ln for ln in out.splitlines() if any(k in ln for k in ("QUERY PLAN", "SCAN", "SEARCH", "TEMP B-TREE", "Run Time", "CO-ROUTINE", "loops="))]
    text = "\n".join(keep)
    print(f"\n--- {title} ---\n{text}")
    return text


def main() -> int:
    if not os.path.exists(DB):
        raise SystemExit(f"missing {DB}; run scripts/phase2/build_slim_v2.py first")

    INST = "national-bureau-of-economic-research"  # largest institution (623 papers)
    run_plan(
        f"""
WITH page AS (
  SELECT paper_rowid FROM paper_institution_sort
  WHERE institution_slug = '{INST}'
  ORDER BY year DESC, edition_id, title
  LIMIT 25 OFFSET 0
)
SELECT p.paper_id, p.year, p.edition_id, p.title
FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid
""",
        "institution page limit 25 (largest institution)",
    )
    run_plan(
        """
WITH page AS (
  SELECT paper_rowid FROM paper_edition_sort
  WHERE edition_id = 'aea-2026'
  ORDER BY year DESC, title
  LIMIT 25 OFFSET 0
)
SELECT p.paper_id, p.year, p.edition_id, p.title
FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid
""",
        "edition page limit 25 (AEA-2026)",
    )
    run_plan(
        """
WITH page AS (
  SELECT paper_rowid FROM paper_jel_sort
  WHERE jel_code = 'E52'
  ORDER BY year DESC, edition_id, title
  LIMIT 25 OFFSET 0
)
SELECT p.paper_id, p.year, p.edition_id, p.title
FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid
""",
        "JEL exact code E52",
    )
    run_plan(
        """
WITH page AS (
  SELECT paper_rowid FROM paper_jel_sort
  WHERE jel_code >= 'E5' AND jel_code < 'E6'
  ORDER BY year DESC, edition_id, title
  LIMIT 25 OFFSET 0
)
SELECT p.paper_id, p.year, p.title
FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid
""",
        "JEL level-2 prefix E5 (range; expected temp sort -> use static JEL shards)",
    )
    run_plan(
        """
WITH page AS (
  SELECT paper_rowid FROM paper_jel_sort
  WHERE jel_code >= 'E' AND jel_code < 'F'
  ORDER BY year DESC, edition_id, title
  LIMIT 25 OFFSET 0
)
SELECT p.paper_id, p.year, p.title
FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid
""",
        "JEL letter prefix E (range; expected temp sort -> use static JEL shards)",
    )
    run_plan(
        """
SELECT count(*) FROM paper_fts WHERE paper_fts MATCH 'monetary* AND policy*'
""",
        "FTS count (monetary policy, 502 hits)",
    )
    run_plan(
        """
WITH hits AS MATERIALIZED (
  SELECT rowid FROM paper_fts WHERE paper_fts MATCH 'monetary* AND policy*'
)
SELECT p.paper_id, p.year, p.title
FROM hits CROSS JOIN paper_search p ON p.id = hits.rowid
ORDER BY p.year DESC, p.edition_id, p.title
LIMIT 25 OFFSET 0
""",
        "FTS page (bounded hit set; temp sort over 502 hits)",
    )
    run_plan(
        """
SELECT rowid FROM paper_fts WHERE paper_fts MATCH 'ai*' LIMIT 5
""",
        "FTS short 2-char prefix ai*",
    )

    # ---- incremental external-content FTS delete test -------------------
    tmp = "/tmp/slim-v2-fts-test-verify.sqlite"
    shutil.copy(DB, tmp)
    db = sqlite3.connect(tmp)
    old_text = db.execute("select search_text from paper_search where id = 1").fetchone()[0]
    before = db.execute("select count(*) from paper_fts where paper_fts match 'occupational'").fetchone()[0]
    before_row = db.execute("select count(*) from paper_fts where paper_fts match 'occupational' and rowid = 1").fetchone()[0]
    assert before_row == 1, before_row
    db.execute("INSERT INTO paper_fts(paper_fts, rowid, search_text) VALUES('delete', 1, ?)", (old_text,))
    after = db.execute("select count(*) from paper_fts where paper_fts match 'occupational'").fetchone()[0]
    after_row = db.execute("select count(*) from paper_fts where paper_fts match 'occupational' and rowid = 1").fetchone()[0]
    assert after == before - 1 and after_row == 0, (before, after, after_row)
    new_text = old_text + " zzzuniqueupdate"
    db.execute("update paper_search set search_text = ? where id = 1", (new_text,))
    db.execute("INSERT INTO paper_fts(rowid, search_text) VALUES(1, ?)", (new_text,))
    new_row = db.execute("select count(*) from paper_fts where paper_fts match 'zzzuniqueupdate' and rowid = 1").fetchone()[0]
    assert new_row == 1, new_row
    db.execute("INSERT INTO paper_fts(paper_fts) VALUES('integrity-check')")
    db.commit()
    db.close()
    os.remove(tmp)
    print(f"\n--- external-content FTS incremental delete/update --- PASS (occupational count {before}->{after}, row1 {before_row}->{after_row}, new match {new_row})")

    # ---- prefix variants -------------------------------------------------
    print("\n--- FTS5 prefix variants (shadow rows / bytes / short-query matches) ---")
    queries = ["monetary* AND policy*", '"monetary policy"', "ai*", "mit*", "ecb*"]
    for name, opt in (("none", ""), ("prefix2", ", prefix='2'"), ("prefix23", ", prefix='2 3'")):
        p = f"/tmp/slim-v2-fts-{name}.sqlite"
        shutil.copy(DB, p)
        vdb = sqlite3.connect(p)
        vdb.execute("DROP TABLE paper_fts")
        vdb.execute(
            "CREATE VIRTUAL TABLE paper_fts USING fts5(search_text, content='paper_search', "
            f"content_rowid='id', tokenize='unicode61', columnsize=0{opt})"
        )
        vdb.execute("INSERT INTO paper_fts(rowid, search_text) SELECT id, search_text FROM paper_search")
        vdb.commit()
        shadow = {
            r[0]: vdb.execute(f'select count(*) from "{r[0]}"').fetchone()[0]
            for r in vdb.execute("select name from sqlite_master where name like 'paper_fts_%' and type='table'")
        }
        pages = vdb.execute("pragma page_count").fetchone()[0]
        psize = vdb.execute("pragma page_size").fetchone()[0]
        counts = {q: vdb.execute("SELECT count(*) FROM paper_fts WHERE paper_fts MATCH ?", (q,)).fetchone()[0] for q in queries}
        print(f"  {name:8} bytes={pages*psize} shadow_rows={sum(shadow.values())} {shadow} counts={counts}")
        vdb.close()
        os.remove(p)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Dump SQL chunks for loading the slim v2 D1 tables from /tmp/slim-v2.sqlite.

Usage: .venv/bin/python scripts/phase2/dump_v2_chunks.py [outdir]
Default outdir /tmp/phase2_v2. Day 1 loads structure + sort tables; day 2 loads
paper_search + paper_fts. No network access.

This is a manual one-off admin load, NOT a cron job. D1's free tier allows
100k rows written per day; the script estimates rowsWritten and refuses a dump
that would exceed the safe budget in a single load.
"""
from __future__ import annotations

import pathlib
import sqlite3
import sys

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/phase2_v2")
OUT.mkdir(parents=True, exist_ok=True)
src = sqlite3.connect("file:/tmp/slim-v2.sqlite?mode=ro", uri=True)

# Leave headroom under the 100k/day free-tier write cap.
DAILY_WRITE_BUDGET = 90_000


def lit(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("\x00", "").replace("'", "''") + "'"


def estimate_dump_writes(name: str) -> int:
    """Approximate D1 rowsWritten for one table dump (rows × indexes touched)."""
    row_count = src.execute(f"select count(*) from {name}").fetchone()[0]
    if name == "paper_search":
        # table row + paper_id unique index row
        return row_count * 2
    if name == "paper_fts":
        # external-content FTS shadow rows; measured Day 2 was ~58k total writes
        return row_count
    return row_count


def dump(name: str, cols: list[str], sql: str, chunk: int = 1_200_000) -> None:
    rows = src.execute(sql).fetchall()
    buf = []
    size = 0
    part = 0
    total = 0
    for r in rows:
        stmt = f"INSERT OR IGNORE INTO {name} ({','.join(cols)}) VALUES ({', '.join(lit(v) for v in r)});\n"
        buf.append(stmt)
        size += len(stmt)
        total += 1
        if size >= chunk:
            (OUT / f"{name}_part{part}.sql").write_text("PRAGMA foreign_keys=OFF;\n" + "".join(buf))
            part += 1
            buf = []
            size = 0
    if buf:
        (OUT / f"{name}_part{part}.sql").write_text("PRAGMA foreign_keys=OFF;\n" + "".join(buf))
        part += 1
    print(f"{name}: {total} rows in {part} files")


def main() -> int:
    total_estimate = estimate_dump_writes("paper_search") + estimate_dump_writes("paper_fts")
    print(
        f"Estimated rowsWritten for this dump: paper_search={estimate_dump_writes('paper_search')} "
        f"paper_fts~={estimate_dump_writes('paper_fts')} total~={total_estimate} "
        f"(daily free-tier budget {DAILY_WRITE_BUDGET})"
    )
    if total_estimate > DAILY_WRITE_BUDGET:
        raise SystemExit(
            f"refusing to emit a {total_estimate}-write dump in one run; split it across days"
        )

    dump(
        "paper_search",
        [
            "id", "paper_id", "edition_id", "series_id", "series_name", "year", "title",
            "session_name", "authors", "institutions", "institution_slugs", "jel_code",
            "authors_detail", "search_text",
        ],
        "select id,paper_id,edition_id,series_id,series_name,year,title,session_name,authors,institutions,"
        "institution_slugs,jel_code,authors_detail,search_text from paper_search order by id",
    )
    dump(
        "paper_fts",
        ["rowid", "search_text"],
        "select id,search_text from paper_search order by id",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

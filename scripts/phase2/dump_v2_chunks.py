#!/usr/bin/env python3
"""Dump SQL chunks for loading the slim v2 D1 tables from /tmp/slim-v2.sqlite.

Usage: .venv/bin/python scripts/phase2/dump_v2_chunks.py [outdir]
Default outdir /tmp/phase2_v2. Day 1 loads structure + sort tables; day 2 loads
paper_search + paper_fts. No network access."""
from __future__ import annotations

import pathlib
import sqlite3
import sys

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/phase2_v2")
OUT.mkdir(parents=True, exist_ok=True)
src = sqlite3.connect("file:/tmp/slim-v2.sqlite?mode=ro", uri=True)


def lit(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("\x00", "").replace("'", "''") + "'"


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

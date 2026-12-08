#!/usr/bin/env python3
"""Bulk-load the data/serve/postgres CSV bundle into a Supabase project.

Uses the PostgREST endpoint with the service_role key, which bypasses RLS.
Idempotent enough for a fresh import: tables are expected to be empty.

Usage:
    SUPABASE_URL=https://<ref>.supabase.co \
    SUPABASE_SERVICE_ROLE_KEY=... \
    python supabase/scripts/load_csv.py data/serve/postgres/data
"""
from __future__ import annotations

import csv
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

BATCH = 1000

LOAD_ORDER = [
    "series",
    "series_alias",
    "edition",
    "raw_file",
    "session",
    "paper",
    "paper_author",
    "institution",
    "institution_alias",
    "affiliation_match",
    "extraction_run",
    "audit_event",
    "paper_jel",
    "schema_migration",
]

SKIP_COLUMNS = {"audit_event": {"event_id"}}


def read_rows(path: Path, table: str) -> tuple[list[str], list[dict]]:
    with path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        columns = [c for c in (reader.fieldnames or []) if c not in SKIP_COLUMNS.get(table, set())]
        rows = []
        seen_alias: set[str] = set()
        for raw in reader:
            row = {
                column: (None if raw[column] == "\\N" else raw[column])
                for column in columns
            }
            if table == "institution_alias":
                key = (row["alias"] or "").lower()
                if key in seen_alias:
                    continue
                seen_alias.add(key)
            rows.append(row)
    return columns, rows


def post_batch(url: str, key: str, table: str, rows: list[dict]) -> None:
    request = urllib.request.Request(
        f"{url}/rest/v1/{table}",
        data=json.dumps(rows).encode(),
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            if response.status >= 300:
                raise RuntimeError(response.read().decode())
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"{table}: HTTP {error.code}: {error.read().decode()}") from error


def main(argv: list[str]) -> int:
    data_dir = Path(argv[1] if len(argv) > 1 else "data/serve/postgres/data")
    url = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    for table in LOAD_ORDER:
        path = data_dir / f"{table}.csv"
        if not path.exists():
            print(f"skip {table}: no {path}")
            continue
        columns, rows = read_rows(path, table)
        print(f"{table}: {len(rows)} rows", flush=True)
        for start in range(0, len(rows), BATCH):
            post_batch(url, key, table, rows[start : start + BATCH])
        print(f"{table}: done", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

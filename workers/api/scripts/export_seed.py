#!/usr/bin/env python3
"""Emit a chunked JSON load payload from the local D1 seed SQLite database.

Usage:
  python3 workers/api/scripts/export_seed.py [--chunk-rows 200] [--out DIR]
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SEED = ROOT / "workers" / "api" / "src" / "corpus" / "seed.sqlite"
DEFAULT_OUT = ROOT / "workers" / "api" / "src" / "corpus" / "seed-chunks"

EXCLUDED = {"sqlite_sequence"}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", default=str(DEFAULT_SEED))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--rows", type=int, default=200)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for f in out.glob("chunk-*.json"):
        f.unlink()
    db = sqlite3.connect(args.seed)
    db.row_factory = sqlite3.Row
    tables = [r[0] for r in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'fts_%' AND name <> 'search_fts_entities' AND name NOT LIKE 'search_fts_entities_%' ORDER BY name"
    ).fetchall()]
    fts_table = "search_fts_entities"
    chunks: list[dict] = []
    idx = 0
    for table in tables:
        if table in EXCLUDED:
            continue
        cols = [r[1] for r in db.execute(f'PRAGMA table_info("{table}")').fetchall()]
        cursor = db.execute(f'SELECT * FROM "{table}"')
        while True:
            rows = cursor.fetchmany(args.rows)
            if not rows:
                break
            payload = {"table": table, "cols": cols, "rows": [list(r) for r in rows]}
            p = out / f"chunk-{idx:04d}.json"
            p.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            idx += 1
    n_fts = db.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='fts_entities'").fetchone()[0]
    if n_fts:
        (out / "fts.json").write_text(json.dumps({"fts": fts_table}), encoding="utf-8")
    print(f"wrote {idx} chunks to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

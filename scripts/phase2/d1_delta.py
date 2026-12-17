#!/usr/bin/env python3
"""Incremental update of the live Cloudflare D1 corpus (`econ-conf-corpus-v2`).

Replaces a full reload. It reads the live tables, computes the minimal set of
row changes against the local slim build, rehearses them on a local copy of the
live state, applies them part by part and verifies the result. Runbook:
`docs/d1-delta-update.md` (decision: ADR-037).

Subcommands (run from the repo root, after `build_slim_v2.py`):

  pull     snapshot the live tables into <work>/live/
  delta    diff the snapshot against the local slim build, write <work>/delta/part_*.sql
  rehearse replay the delta on a local copy of the snapshot and compare with the slim build
  apply    re-check that live still equals the snapshot (drift), then run the parts in
           order on the remote database; applied parts are recorded and skipped on rerun
  verify   re-read the live tables and compare with the slim build

Credentials: export CLOUDFLARE_API_TOKEN in the shell. The token is passed to wrangler
through the environment only; it is never written to a file.

Stable IDs: a paper keeps its live `paper_search.id` (its sort-table and FTS key). Only
new papers receive ids above the live maximum. The slim builder numbers rows by position,
so its ids are never copied to the live database.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKER_DIR = ROOT / "workers" / "api"
DB_NAME = "econ-conf-corpus-v2"
DEFAULT_SLIM = Path("/tmp/slim-v2.sqlite")  # written by scripts/phase2/build_slim_v2.py
DEFAULT_WORK = ROOT / "data" / "d1-delta"
PAGE = 2000
PAPER_COLS = [
    "id", "paper_id", "edition_id", "series_id", "series_name", "year", "title",
    "session_name", "authors", "institutions", "institution_slugs", "jel_code",
    "authors_detail", "search_text",
]
DATA_COLS = [c for c in PAPER_COLS if c != "id"]          # includes paper_id
CONTENT_COLS = [c for c in DATA_COLS if c != "paper_id"]  # compared by paper_id
# Writes per remote statement stay well below the free-tier budget (100k rows/day).
DAILY_WRITE_BUDGET = 90_000
SORT_TABLES = {
    # name: (key columns, index of paper_rowid inside the key)
    "paper_edition_sort": (["edition_id", "year", "title", "paper_rowid"], 3),
    "paper_jel_sort": (["jel_code", "year", "edition_id", "title", "paper_rowid"], 4),
    "paper_institution_sort": (["institution_slug", "year", "edition_id", "title", "paper_rowid"], 4),
}
PART_STATEMENTS = 2000


# --------------------------------------------------------------------- wrangler
def _wrangler(args: list[str]) -> list[dict]:
    if not os.environ.get("CLOUDFLARE_API_TOKEN"):
        sys.exit("CLOUDFLARE_API_TOKEN is not set (export it in this shell)")
    env = dict(os.environ, WRANGLER_HIDE_BANNER="true")
    result = subprocess.run(
        ["npx", "--no-install", "wrangler", "d1", "execute", DB_NAME, "--remote", "--json", *args],
        cwd=WORKER_DIR, env=env, capture_output=True, text=True,
    )
    if result.returncode != 0:
        sys.exit(f"wrangler failed: {result.stderr[-800:]}")
    return json.loads(result.stdout[result.stdout.index("["):])


def remote_select(sql: str) -> list[dict]:
    return _wrangler(["--command", sql])[0]["results"]


def remote_file(path: Path) -> dict:
    return _wrangler(["--file", str(path)])[0]


def pull_table(table: str, order_by: str) -> list[dict]:
    rows, offset = [], 0
    while True:
        batch = remote_select(f"SELECT * FROM {table} ORDER BY {order_by} LIMIT {PAGE} OFFSET {offset}")
        rows.extend(batch)
        if len(batch) < PAGE:
            return rows
        offset += PAGE


# ---------------------------------------------------------------------- helpers
def lit(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return repr(value)
    return "'" + str(value).replace("'", "''") + "'"


def open_slim(path: Path) -> sqlite3.Connection:
    if not path.exists():
        sys.exit(f"{path} missing: run scripts/phase2/build_slim_v2.py first")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def snapshot_path(work: Path, name: str) -> Path:
    return work / "live" / f"{name}.json"


def load_snapshot(work: Path, name: str) -> list[dict]:
    path = snapshot_path(work, name)
    if not path.exists():
        sys.exit(f"no snapshot for {name}: run `pull` first")
    return json.loads(path.read_text(encoding="utf-8"))


# ------------------------------------------------------------------- subcommands
def cmd_pull(args) -> int:
    work = Path(args.work)
    (work / "live").mkdir(parents=True, exist_ok=True)
    tables = {"paper_search": "id"}
    tables.update({name: ", ".join(keys) for name, (keys, _) in SORT_TABLES.items()})
    tables["paper_listing_totals"] = "scope, key, year"
    for name, order in tables.items():
        rows = pull_table(name, order)
        snapshot_path(work, name).write_text(json.dumps(rows), encoding="utf-8")
        print(f"pulled {name}: {len(rows)} rows")
    return 0


def build_delta(work: Path, slim: Path) -> dict:
    live_ps = load_snapshot(work, "paper_search")
    live = {r["paper_id"]: r for r in live_ps}
    c = open_slim(slim)
    local = {r["paper_id"]: dict(r) for r in c.execute("SELECT * FROM paper_search")}
    local_pid_by_rowid = {v["id"]: p for p, v in local.items()}

    max_id = max(r["id"] for r in live_ps)
    final_id = {p: live[p]["id"] for p in live if p in local}
    for n, p in enumerate(sorted(p for p in local if p not in live), start=1):
        final_id[p] = max_id + n

    stmts = {"fts_del": [], "del": [], "upd": [], "ins": [], "fts_ins": []}
    added = [p for p in local if p not in live]
    removed = [p for p in live if p not in local]
    changed = [p for p in local if p in live and any(local[p][k] != live[p][k] for k in DATA_COLS)]

    for p in removed:
        r = live[p]
        stmts["fts_del"].append(
            f"INSERT INTO paper_fts(paper_fts, rowid, search_text) VALUES('delete', {r['id']}, {lit(r['search_text'])});")
        stmts["del"].append(f"DELETE FROM paper_search WHERE id = {r['id']} AND paper_id = {lit(p)};")
    for p in changed:
        if local[p]["search_text"] != live[p]["search_text"]:
            sys.exit(f"{p}: search_text changed; FTS rows would need a delete+insert pair (not handled)")
        sets = ", ".join(f"{k} = {lit(local[p][k])}" for k in DATA_COLS if local[p][k] != live[p][k])
        stmts["upd"].append(f"UPDATE paper_search SET {sets} WHERE id = {final_id[p]} AND paper_id = {lit(p)};")
    cols = [r[1] for r in c.execute("PRAGMA table_info(paper_search)")]
    for p in added:
        row = dict(local[p]); row["id"] = final_id[p]
        stmts["ins"].append(
            f"INSERT INTO paper_search ({', '.join(cols)}) VALUES ({', '.join(lit(row[k]) for k in cols)});")
        stmts["fts_ins"].append(
            f"INSERT INTO paper_fts(rowid, search_text) VALUES ({final_id[p]}, {lit(local[p]['search_text'])});")

    for table, (keys, pos) in SORT_TABLES.items():
        live_keys = {tuple(r[k] for k in keys) for r in load_snapshot(work, table)}
        local_keys = set()
        for r in c.execute(f"SELECT {', '.join(keys)} FROM {table}"):
            t = list(tuple(r)); t[pos] = final_id[local_pid_by_rowid[t[pos]]]; local_keys.add(tuple(t))
        for t in sorted(live_keys - local_keys, key=str):
            where = " AND ".join(f"{k} = {lit(v)}" for k, v in zip(keys, t))
            stmts["del"].append(f"DELETE FROM {table} WHERE {where};")
        for t in sorted(local_keys - live_keys, key=str):
            stmts["ins"].append(
                f"INSERT INTO {table} ({', '.join(keys)}) VALUES ({', '.join(lit(v) for v in t)});")

    live_totals = {(r["scope"], r["key"], r["year"]): r["n"] for r in load_snapshot(work, "paper_listing_totals")}
    local_totals = {(r[0], r[1], r[2]): r[3] for r in c.execute("SELECT scope, key, year, n FROM paper_listing_totals")}
    for k in live_totals.keys() - local_totals.keys():
        stmts["del"].append(
            f"DELETE FROM paper_listing_totals WHERE scope = {lit(k[0])} AND key = {lit(k[1])} AND year = {k[2]};")
    for k, n in local_totals.items():
        if live_totals.get(k) != n:
            stmts["ins"].append(
                f"INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n) "
                f"VALUES ({lit(k[0])}, {lit(k[1])}, {k[2]}, {n});")

    seq = [s for name in ("fts_del", "del", "upd", "ins", "fts_ins") for s in stmts[name]]
    delta_dir = work / "delta"
    if delta_dir.exists():
        shutil.rmtree(delta_dir)
    delta_dir.mkdir(parents=True)
    parts = []
    for i in range(0, len(seq), PART_STATEMENTS):
        path = delta_dir / f"part_{i // PART_STATEMENTS:03d}.sql"
        path.write_text("\n".join(seq[i:i + PART_STATEMENTS]) + "\n", encoding="utf-8")
        parts.append(path.name)
    summary = {
        "papers_added": len(added), "papers_removed": len(removed), "papers_changed": len(changed),
        "statements": {k: len(v) for k, v in stmts.items()}, "total_statements": len(seq),
        "estimated_rows_written": len(seq) + len(changed), "parts": parts,
        "slim_source": str(slim),
    }
    (delta_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    (delta_dir / "final_ids.json").write_text(json.dumps(final_id), encoding="utf-8")
    return summary


def cmd_delta(args) -> int:
    summary = build_delta(Path(args.work), Path(args.slim))
    print(json.dumps(summary, indent=2))
    if summary["estimated_rows_written"] > DAILY_WRITE_BUDGET:
        print("WARNING: estimate exceeds the daily write budget; split the parts across days")
    return 0


def _local_snapshot_db(work: Path, slim: Path, path: Path) -> sqlite3.Connection:
    """Local copy of the live state: slim DDL + live snapshot rows, FTS rebuilt."""
    if path.exists():
        path.unlink()
    src = open_slim(slim)
    sim = sqlite3.connect(path)
    for name, ddl in src.execute(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL "
        "AND name IN ('paper_search', 'paper_fts', 'paper_listing_totals', 'paper_edition_sort', "
        "'paper_jel_sort', 'paper_institution_sort')"
    ):
        sim.execute(ddl)
    ps = load_snapshot(work, "paper_search")
    sim.executemany(
        f"INSERT INTO paper_search ({', '.join(PAPER_COLS)}) VALUES ({', '.join('?' * len(PAPER_COLS))})",
        [tuple(r[c] for c in PAPER_COLS) for r in ps])
    for table, (keys, _) in SORT_TABLES.items():
        rows = load_snapshot(work, table)
        sim.executemany(
            f"INSERT INTO {table} ({', '.join(keys)}) VALUES ({', '.join('?' * len(keys))})",
            [tuple(r[k] for k in keys) for r in rows])
    totals = load_snapshot(work, "paper_listing_totals")
    sim.executemany("INSERT INTO paper_listing_totals (scope, key, year, n) VALUES (?, ?, ?, ?)",
                    [(r["scope"], r["key"], r["year"], r["n"]) for r in totals])
    sim.execute("INSERT INTO paper_fts(paper_fts) VALUES('rebuild')")
    sim.commit()
    return sim


def compare_paper_search(db: sqlite3.Connection, loc: sqlite3.Connection) -> list[str]:
    mine = {r[0]: tuple(r[1:]) for r in db.execute(
        f"SELECT paper_id, {', '.join(CONTENT_COLS)} FROM paper_search")}
    theirs = {r[0]: tuple(r[1:]) for r in loc.execute(
        f"SELECT paper_id, {', '.join(CONTENT_COLS)} FROM paper_search")}
    if mine != theirs:
        return [f"paper_search content differs ({len(set(mine) ^ set(theirs))} papers in symmetric difference)"]
    return []


def compare_with_slim(db: sqlite3.Connection, slim: Path) -> list[str]:
    """Return a list of differences between `db` and the slim build (empty = equal)."""
    problems = []
    loc = open_slim(slim)
    problems += compare_paper_search(db, loc)
    id_to_pid_mine = dict(db.execute("SELECT id, paper_id FROM paper_search").fetchall())
    id_to_pid_loc = {r["id"]: r["paper_id"] for r in loc.execute("SELECT id, paper_id FROM paper_search")}
    for table, (keys, pos) in SORT_TABLES.items():
        # Sort tables hold integer ids; map both sides to paper_id before comparing.
        mine_set = {tuple(list(r)[:pos] + [id_to_pid_mine[r[pos]]] + list(r)[pos + 1:])
                    for r in db.execute(f"SELECT {', '.join(keys)} FROM {table}")}
        theirs_set = {tuple(list(r)[:pos] + [id_to_pid_loc[r[pos]]] + list(r)[pos + 1:])
                      for r in loc.execute(f"SELECT {', '.join(keys)} FROM {table}")}
        if mine_set != theirs_set:
            problems.append(f"{table} differs")
    totals_mine = set(db.execute("SELECT scope, key, year, n FROM paper_listing_totals").fetchall())
    totals_loc = set(tuple(r) for r in loc.execute("SELECT scope, key, year, n FROM paper_listing_totals"))
    if totals_mine != totals_loc:
        problems.append("paper_listing_totals differs")
    for q in ("accetturo", "sustainable investing"):
        a = {r[0] for r in db.execute(
            "SELECT p.paper_id FROM paper_fts f JOIN paper_search p ON p.id = f.rowid WHERE paper_fts MATCH ?", (q,))}
        b = {r["paper_id"] for r in loc.execute(
            "SELECT p.paper_id FROM paper_fts f JOIN paper_search p ON p.id = f.rowid WHERE paper_fts MATCH ?", (q,))}
        if a != b:
            problems.append(f"FTS search '{q}' differs")
    return problems


def cmd_rehearse(args) -> int:
    work, slim = Path(args.work), Path(args.slim)
    sim_path = work / "rehearsal.sqlite"
    sim = _local_snapshot_db(work, slim, sim_path)
    for part in sorted((work / "delta").glob("part_*.sql")):
        sim.executescript(part.read_text(encoding="utf-8"))
    sim.commit()
    problems = compare_with_slim(sim, slim)
    sim.close()
    if problems:
        print("REHEARSAL FAILED:", *problems, sep="\n  ")
        return 1
    print("rehearsal matches the slim build")
    return 0


def cmd_apply(args) -> int:
    work, slim = Path(args.work), Path(args.slim)
    # Drift check: the delta is only valid if live still equals the snapshot it was built from.
    current = pull_table("paper_search", "id")
    snapshot = load_snapshot(work, "paper_search")
    if json.dumps(sorted(current, key=lambda r: r["id"]), sort_keys=True) != \
            json.dumps(sorted(snapshot, key=lambda r: r["id"]), sort_keys=True):
        sys.exit("live paper_search changed since `pull`: run pull + delta + rehearse again")
    record_path = work / "delta" / "applied.json"
    applied = json.loads(record_path.read_text()) if record_path.exists() else []
    for part in sorted((work / "delta").glob("part_*.sql")):
        if part.name in applied:
            print(f"skip {part.name} (already applied)")
            continue
        result = remote_file(part)
        written = result["meta"].get("rows_written") if isinstance(result.get("meta"), dict) else None
        applied.append(part.name)
        record_path.write_text(json.dumps(applied, indent=2))
        print(f"applied {part.name}: success={result.get('success')} rows_written={written}")
        if not result.get("success"):
            return 1
    print("all parts applied; run `verify` next")
    return 0


def cmd_verify(args) -> int:
    work, slim = Path(args.work), Path(args.slim)
    rows = pull_table("paper_search", "id")
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE paper_search (id INTEGER PRIMARY KEY, " + ", ".join(DATA_COLS) + ")")
    db.executemany(
        f"INSERT INTO paper_search ({', '.join(PAPER_COLS)}) VALUES ({', '.join('?' * len(PAPER_COLS))})",
        [tuple(r[c] for c in PAPER_COLS) for r in rows])
    problems = compare_paper_search(db, open_slim(slim))
    # Every live row must have the same id mapping as the delta expected.
    final_path = work / "delta" / "final_ids.json"
    if final_path.exists():
        expected = json.loads(final_path.read_text())
        live_ids = {r["paper_id"]: r["id"] for r in rows}
        if any(live_ids.get(p) != i for p, i in expected.items() if p in live_ids):
            problems.append("live ids differ from the ids the delta assigned")
    if problems:
        print("VERIFY FAILED:", *problems, sep="\n  ")
        return 1
    print(f"live paper_search matches the slim build ({len(rows)} rows)")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", default=str(DEFAULT_WORK), help="working directory (git-ignored)")
    parser.add_argument("--slim", default=str(DEFAULT_SLIM), help="slim build from build_slim_v2.py")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, fn in [("pull", cmd_pull), ("delta", cmd_delta), ("rehearse", cmd_rehearse),
                     ("apply", cmd_apply), ("verify", cmd_verify)]:
        sub.add_parser(name).set_defaults(func=fn)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())

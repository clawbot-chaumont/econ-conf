#!/usr/bin/env python3
"""Incremental update of the live Cloudflare D1 corpus (`econ-conf-corpus-v2`).

The tool keeps a local mirror of the live tables (`<work>/mirror.sqlite`) and
diffs the slim build against it, so an update costs D1 reads only for the rows
it changes. Runbook: `docs/d1-delta-update.md` (decisions: ADR-037, ADR-039).

Subcommands (run from the repo root, after `build_slim_v2.py`):

  init-mirror  create the mirror from a local copy of the live state (no D1 reads)
  delta        diff the slim build against the mirror, write <work>/delta/ (no D1 reads)
  rehearse     replay the delta on a copy of the mirror and compare with the slim build
  apply        check the affected live rows against the mirror, then run the parts
  verify       re-read the affected rows, then advance the mirror
  migrate F    run a schema migration file on live and on the mirror
  pull         full resync of the mirror from live, paged by key (reads every row once)

Credentials: export CLOUDFLARE_API_TOKEN in the shell. The token is passed to wrangler
through the environment only; it is never written to a file.

Stable IDs: a paper keeps its live `paper_search.id` (its sort-table and FTS key). Only
new papers receive ids above the live maximum. The slim builder numbers rows by position,
so its ids are never copied to the live database.
"""
from __future__ import annotations

import argparse
import hashlib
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
# Filter table (migration 0003): every column is part of the key.
FILTER_TABLE = "paper_filter_sort"
SORT_TABLES[FILTER_TABLE] = (
    ["scope", "key", "jel_code", "year", "edition_id", "title", "paper_rowid"], 6)
PART_STATEMENTS = 2000
ROWS_PER_SELECT = 100  # ids per IN (...) list, and point lookups per wrangler call
TOTAL_KEYS = ["scope", "key", "year"]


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


def remote_select_many(statements: list[str]) -> list[list[dict]]:
    """Run several SELECTs in one call; one result list per statement."""
    return [r["results"] for r in _wrangler(["--command", " ".join(f"{x};" for x in statements)])]


def remote_file(path: Path) -> dict:
    return _wrangler(["--file", str(path)])[0]


def pull_table(table: str, keys: list[str]) -> list[dict]:
    """Every row once, paged by key. OFFSET would re-read all the skipped rows."""
    rows: list[dict] = []
    order = ", ".join(keys)
    where = ""
    while True:
        batch = remote_select_many([f"SELECT * FROM {table}{where} ORDER BY {order} LIMIT {PAGE}"])[0]
        rows.extend(batch)
        if len(batch) < PAGE:
            return rows
        last = ", ".join(lit(batch[-1][k]) for k in keys)
        where = f" WHERE ({order}) > ({last})"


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


def mirror_path(work: Path) -> Path:
    return work / "mirror.sqlite"


def open_mirror(work: Path) -> sqlite3.Connection:
    path = mirror_path(work)
    if not path.exists():
        sys.exit(f"{path} missing: run `init-mirror` (local) or `pull` (reads all of live)")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def has_table(db: sqlite3.Connection, name: str) -> bool:
    return db.execute("SELECT 1 FROM sqlite_master WHERE name = ?", (name,)).fetchone() is not None


def sort_tables(*dbs: sqlite3.Connection) -> dict:
    """Sort tables present everywhere; the filter table exists only after `migrate`."""
    return {n: v for n, v in SORT_TABLES.items() if all(has_table(d, n) for d in dbs)}


def copy_db(source: Path, target: Path) -> None:
    temp = target.with_suffix(".tmp")
    temp.unlink(missing_ok=True)
    src, dst = sqlite3.connect(source), sqlite3.connect(temp)
    src.backup(dst)
    src.close()
    dst.close()
    os.replace(temp, target)


def parts_digest(delta_dir: Path) -> str:
    digest = hashlib.sha256()
    for part in sorted(delta_dir.glob("part_*.sql")):
        digest.update(part.read_bytes())
    return digest.hexdigest()


def applied_parts(delta_dir: Path) -> list[str]:
    path = delta_dir / "applied.json"
    return json.loads(path.read_text()) if path.exists() else []


# ------------------------------------------------------------------- subcommands
def cmd_init_mirror(args) -> int:
    work = Path(args.work)
    work.mkdir(parents=True, exist_ok=True)
    source = Path(args.source) if args.source else work / "rehearsal.sqlite"
    if not source.exists():
        sys.exit(f"{source} missing")
    copy_db(source, mirror_path(work))
    n = open_mirror(work).execute("SELECT COUNT(*) FROM paper_search").fetchone()[0]
    print(f"mirror created from {source}: {n} papers. It must equal live; `apply` checks each row it changes.")
    return 0


def cmd_pull(args) -> int:
    work, slim = Path(args.work), Path(args.slim)
    work.mkdir(parents=True, exist_ok=True)
    live_tables = remote_select_many(["SELECT name FROM sqlite_master WHERE type = 'table'"])[0]
    present = {r["name"] for r in live_tables}
    tables = {"paper_search": ["id"], "paper_listing_totals": TOTAL_KEYS}
    tables.update({n: keys for n, (keys, _) in SORT_TABLES.items() if n in present})
    src = open_slim(slim)
    temp = work / "mirror.tmp"
    temp.unlink(missing_ok=True)
    db = sqlite3.connect(temp)
    for name in [*tables, "paper_fts"]:
        db.execute(src.execute("SELECT sql FROM sqlite_master WHERE name = ?", (name,)).fetchone()[0])
    for name, keys in tables.items():
        rows = pull_table(name, keys)
        if rows:
            cols = list(rows[0])
            db.executemany(f"INSERT INTO {name} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                           [tuple(r[c] for c in cols) for r in rows])
        print(f"pulled {name}: {len(rows)} rows")
    db.execute("INSERT INTO paper_fts(paper_fts) VALUES('rebuild')")
    db.commit()
    db.close()
    os.replace(temp, mirror_path(work))
    return 0


def build_delta(work: Path, slim: Path) -> dict:
    delta_dir = work / "delta"
    if applied_parts(delta_dir) and not (delta_dir / "verified").exists():
        sys.exit("the previous delta was applied but not verified: run `verify` first")
    mirror = open_mirror(work)
    live = {r["paper_id"]: dict(r) for r in mirror.execute("SELECT * FROM paper_search")}
    c = open_slim(slim)
    local = {r["paper_id"]: dict(r) for r in c.execute("SELECT * FROM paper_search")}
    local_pid_by_rowid = {v["id"]: p for p, v in local.items()}

    max_id = max((r["id"] for r in live.values()), default=0)
    final_id = {p: live[p]["id"] for p in live if p in local}
    for n, p in enumerate(sorted(p for p in local if p not in live), start=1):
        final_id[p] = max_id + n

    stmts: dict[str, list[str]] = {"fts_del": [], "del": [], "upd": [], "ins": [], "fts_ins": []}
    touched: dict[str, list] = {"paper_search": []}
    added = [p for p in local if p not in live]
    removed = [p for p in live if p not in local]
    changed = [p for p in local if p in live and any(local[p][k] != live[p][k] for k in DATA_COLS)]

    # External-content FTS: 'delete' needs exactly the text that was indexed.
    def fts_delete(row):
        stmts["fts_del"].append(
            f"INSERT INTO paper_fts(paper_fts, rowid, search_text) VALUES('delete', {row['id']}, {lit(row['search_text'])});")

    def fts_insert(rowid, text):
        stmts["fts_ins"].append(f"INSERT INTO paper_fts(rowid, search_text) VALUES ({rowid}, {lit(text)});")

    for p in removed:
        fts_delete(live[p])
        stmts["del"].append(f"DELETE FROM paper_search WHERE id = {live[p]['id']} AND paper_id = {lit(p)};")
        touched["paper_search"].append(live[p]["id"])
    for p in changed:
        if local[p]["search_text"] != live[p]["search_text"]:  # title or authors corrected
            fts_delete(live[p])
            fts_insert(final_id[p], local[p]["search_text"])
        sets = ", ".join(f"{k} = {lit(local[p][k])}" for k in DATA_COLS if local[p][k] != live[p][k])
        stmts["upd"].append(f"UPDATE paper_search SET {sets} WHERE id = {final_id[p]} AND paper_id = {lit(p)};")
        touched["paper_search"].append(final_id[p])
    for p in added:
        row = {**local[p], "id": final_id[p]}
        stmts["ins"].append(
            f"INSERT INTO paper_search ({', '.join(PAPER_COLS)}) VALUES ({', '.join(lit(row[k]) for k in PAPER_COLS)});")
        fts_insert(final_id[p], local[p]["search_text"])
        touched["paper_search"].append(final_id[p])

    for table, (keys, pos) in sort_tables(mirror, c).items():
        live_keys = {tuple(r) for r in mirror.execute(f"SELECT {', '.join(keys)} FROM {table}")}
        local_keys = set()
        for r in c.execute(f"SELECT {', '.join(keys)} FROM {table}"):
            t = list(r)
            t[pos] = final_id[local_pid_by_rowid[t[pos]]]
            local_keys.add(tuple(t))
        for t in sorted(live_keys - local_keys, key=str):
            where = " AND ".join(f"{k} = {lit(v)}" for k, v in zip(keys, t))
            stmts["del"].append(f"DELETE FROM {table} WHERE {where};")
        for t in sorted(local_keys - live_keys, key=str):
            stmts["ins"].append(
                f"INSERT INTO {table} ({', '.join(keys)}) VALUES ({', '.join(lit(v) for v in t)});")
        touched[table] = sorted(map(list, live_keys ^ local_keys), key=str)

    totals_sql = "SELECT scope, key, year, n FROM paper_listing_totals"
    live_totals = {(r[0], r[1], r[2]): r[3] for r in mirror.execute(totals_sql)}
    local_totals = {(r[0], r[1], r[2]): r[3] for r in c.execute(totals_sql)}
    touched["paper_listing_totals"] = []
    for k in sorted(live_totals.keys() - local_totals.keys(), key=str):
        stmts["del"].append(
            f"DELETE FROM paper_listing_totals WHERE scope = {lit(k[0])} AND key = {lit(k[1])} AND year = {k[2]};")
        touched["paper_listing_totals"].append(list(k))
    for k, n in sorted(local_totals.items(), key=str):
        if live_totals.get(k) != n:
            stmts["ins"].append(
                f"INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n) "
                f"VALUES ({lit(k[0])}, {lit(k[1])}, {k[2]}, {n});")
            touched["paper_listing_totals"].append(list(k))

    seq = [s for name in ("fts_del", "del", "upd", "ins", "fts_ins") for s in stmts[name]]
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
    (delta_dir / "touched.json").write_text(json.dumps(touched), encoding="utf-8")
    return summary


def cmd_delta(args) -> int:
    summary = build_delta(Path(args.work), Path(args.slim))
    print(json.dumps(summary, indent=2))
    if summary["estimated_rows_written"] > DAILY_WRITE_BUDGET:
        print("WARNING: estimate exceeds the daily write budget; split the parts across days")
    return 0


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
    for table, (keys, pos) in sort_tables(db, loc).items():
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
    delta_dir = work / "delta"
    sim_path = work / "rehearsal.sqlite"
    (delta_dir / "rehearsed").unlink(missing_ok=True)
    copy_db(mirror_path(work), sim_path)
    sim = sqlite3.connect(sim_path)
    for part in sorted(delta_dir.glob("part_*.sql")):
        sim.executescript(part.read_text(encoding="utf-8"))
    sim.commit()
    problems = compare_with_slim(sim, slim)
    try:
        sim.execute("INSERT INTO paper_fts(paper_fts, rank) VALUES('integrity-check', 1)")
    except sqlite3.DatabaseError as error:
        problems.append(f"FTS integrity check failed: {error}")
    sim.close()
    if problems:
        print("REHEARSAL FAILED:", *problems, sep="\n  ")
        return 1
    (delta_dir / "rehearsed").write_text(parts_digest(delta_dir))
    print("rehearsal matches the slim build")
    return 0


def lookups(touched: dict) -> list[tuple[str, str]]:
    """Indexed SELECTs covering exactly the rows a delta touches."""
    out: list[tuple[str, str]] = []
    ids = touched["paper_search"]
    for i in range(0, len(ids), ROWS_PER_SELECT):
        chunk = ", ".join(map(str, ids[i:i + ROWS_PER_SELECT]))
        out.append(("paper_search", f"SELECT {', '.join(PAPER_COLS)} FROM paper_search WHERE id IN ({chunk})"))
    for table, rows in touched.items():
        if table == "paper_search":
            continue
        keys = TOTAL_KEYS if table == "paper_listing_totals" else SORT_TABLES[table][0]
        cols = [*keys, "n"] if table == "paper_listing_totals" else keys
        for row in rows:
            where = " AND ".join(f"{k} = {lit(v)}" for k, v in zip(keys, row))
            out.append((table, f"SELECT {', '.join(cols)} FROM {table} WHERE {where}"))
    return out


def fetch_local(path: Path, queries: list[tuple[str, str]]) -> list[list[dict]]:
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    out = [[dict(r) for r in db.execute(sql)] for _, sql in queries]
    db.close()
    return out


def fetch_live(queries: list[tuple[str, str]]) -> list[list[dict]]:
    out: list[list[dict]] = []
    for i in range(0, len(queries), ROWS_PER_SELECT):
        out += remote_select_many([sql for _, sql in queries[i:i + ROWS_PER_SELECT]])
    return out


def same_rows(a: list[dict], b: list[dict]) -> bool:
    return sorted(json.dumps(r, sort_keys=True) for r in a) == sorted(json.dumps(r, sort_keys=True) for r in b)


def cmd_apply(args) -> int:
    work = Path(args.work)
    delta_dir = work / "delta"
    marker = delta_dir / "rehearsed"
    if not marker.exists() or marker.read_text() != parts_digest(delta_dir):
        sys.exit("run `rehearse` successfully before `apply`")
    applied = applied_parts(delta_dir)
    parts = sorted(delta_dir.glob("part_*.sql"))
    if not applied:
        # Drift check, limited to the rows about to change.
        queries = lookups(json.loads((delta_dir / "touched.json").read_text()))
        live = fetch_live(queries)
        before = fetch_local(mirror_path(work), queries)
        drifted = [queries[i][0] for i in range(len(queries)) if not same_rows(live[i], before[i])]
        if drifted:
            sys.exit(f"live differs from the mirror in {sorted(set(drifted))}: run `pull`, then delta again")
    for part in parts:
        if part.name in applied:
            print(f"skip {part.name} (already applied)")
            continue
        result = remote_file(part)
        if not result.get("success"):
            print(f"FAILED {part.name}")
            return 1
        applied.append(part.name)
        (delta_dir / "applied.json").write_text(json.dumps(applied, indent=2))
        meta = result.get("meta") if isinstance(result.get("meta"), dict) else {}
        print(f"applied {part.name}: rows_written={meta.get('rows_written')}")
    print("all parts applied; run `verify` next")
    return 0


def cmd_verify(args) -> int:
    work = Path(args.work)
    delta_dir = work / "delta"
    queries = lookups(json.loads((delta_dir / "touched.json").read_text()))
    live = fetch_live(queries)
    after = fetch_local(work / "rehearsal.sqlite", queries)
    wrong = [queries[i][0] for i in range(len(queries)) if not same_rows(live[i], after[i])]
    if wrong:
        print("VERIFY FAILED: changed rows differ in", sorted(set(wrong)))
        return 1
    copy_db(work / "rehearsal.sqlite", mirror_path(work))
    (delta_dir / "verified").write_text("ok")
    print(f"verified {len(queries)} lookups; mirror updated")
    return 0


def cmd_migrate(args) -> int:
    work, migration = Path(args.work), Path(args.file)
    open_mirror(work).close()
    result = remote_file(migration)
    if not result.get("success"):
        return 1
    db = sqlite3.connect(mirror_path(work))
    db.executescript(migration.read_text(encoding="utf-8"))
    db.commit()
    db.close()
    print(f"migrated live and mirror with {migration.name}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", default=str(DEFAULT_WORK), help="working directory (git-ignored)")
    parser.add_argument("--slim", default=str(DEFAULT_SLIM), help="slim build from build_slim_v2.py")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, fn in [("pull", cmd_pull), ("delta", cmd_delta), ("rehearse", cmd_rehearse),
                     ("apply", cmd_apply), ("verify", cmd_verify)]:
        sub.add_parser(name).set_defaults(func=fn)
    init = sub.add_parser("init-mirror")
    init.add_argument("--from", dest="source")
    init.set_defaults(func=cmd_init_mirror)
    migrate = sub.add_parser("migrate")
    migrate.add_argument("file")
    migrate.set_defaults(func=cmd_migrate)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())

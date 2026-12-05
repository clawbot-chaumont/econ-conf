"""Rebuild the database by wiping it and replaying all migrations.

At Stage 0 the only replayable layer is the schema itself, so a rebuild removes the
SQLite file (and its WAL/SHM sidecars) and re-applies every migration. The raw
archive under ``data/raw/`` is never touched. Stage 1 adds a raw-replay hook after
the schema replay.
"""
from __future__ import annotations

import argparse
from pathlib import Path

from schema.db import DEFAULT_DB_PATH
from schema.migrate import MIGRATIONS_DIR, migrate


def rebuild(
    db_path: str | Path = DEFAULT_DB_PATH,
    directory: str | Path = MIGRATIONS_DIR,
) -> list[str]:
    path = Path(db_path)
    for suffix in ("", "-wal", "-shm"):
        candidate = Path(f"{path}{suffix}")
        if candidate.exists():
            candidate.unlink()
    return migrate(path, directory)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Rebuild the SQLite database.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH), help="database file")
    parser.add_argument(
        "--migrations", default=str(MIGRATIONS_DIR), help="migration directory"
    )
    args = parser.parse_args(argv)
    applied = rebuild(args.db, args.migrations)
    print(f"rebuilt {args.db} (applied: {', '.join(applied) or 'none'})")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

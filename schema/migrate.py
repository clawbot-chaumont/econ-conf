"""Apply ordered SQL migrations and record them in ``schema_migration``.

Migrations are ``schema/migrations/*.sql`` applied in filename order. The ledger
stores the version (filename prefix), name, checksum and application timestamp. A
rerun is a no-op; changing an applied file is an error (add a new migration instead).
"""
from __future__ import annotations

import argparse
import hashlib
import sqlite3
import sys
from pathlib import Path

from schema.db import DEFAULT_DB_PATH, connect, utc_now

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"

LEDGER_SQL = """
CREATE TABLE IF NOT EXISTS schema_migration (
    version    TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    checksum   TEXT NOT NULL
)
"""


class MigrationError(RuntimeError):
    """Raised when an applied migration changed or ordering is invalid."""


def ensure_ledger(connection: sqlite3.Connection) -> None:
    connection.execute(LEDGER_SQL)
    connection.commit()


def migration_files(directory: str | Path = MIGRATIONS_DIR) -> list[Path]:
    return sorted(Path(directory).glob("*.sql"))


def checksum(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def applied_migrations(connection: sqlite3.Connection) -> dict[str, str]:
    rows = connection.execute("SELECT version, checksum FROM schema_migration").fetchall()
    return {row["version"]: row["checksum"] for row in rows}


def apply_migrations(
    connection: sqlite3.Connection, directory: str | Path = MIGRATIONS_DIR
) -> list[str]:
    """Apply unapplied migrations and return the versions applied by this call."""
    ensure_ledger(connection)
    applied = applied_migrations(connection)
    newly_applied: list[str] = []

    for path in migration_files(directory):
        version = path.stem.split("_", 1)[0]
        digest = checksum(path)
        if version in applied:
            if applied[version] != digest:
                raise MigrationError(
                    f"migration {path.name} changed after it was applied; "
                    "add a new migration instead of editing it"
                )
            continue
        sql = path.read_text(encoding="utf-8")
        connection.executescript(sql)
        connection.execute(
            "INSERT INTO schema_migration (version, name, applied_at, checksum) "
            "VALUES (?, ?, ?, ?)",
            (version, path.name, utc_now(), digest),
        )
        connection.commit()
        newly_applied.append(version)

    return newly_applied


def migrate(
    db_path: str | Path = DEFAULT_DB_PATH,
    directory: str | Path = MIGRATIONS_DIR,
) -> list[str]:
    connection = connect(db_path)
    try:
        return apply_migrations(connection, directory)
    finally:
        connection.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Apply SQLite migrations.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH), help="database file")
    parser.add_argument(
        "--migrations", default=str(MIGRATIONS_DIR), help="migration directory"
    )
    args = parser.parse_args(argv)
    try:
        applied = migrate(args.db, args.migrations)
    except MigrationError as error:
        print(error, file=sys.stderr)
        return 1
    if applied:
        print(f"applied migrations: {', '.join(applied)} -> {args.db}")
    else:
        print(f"database is up to date: {args.db}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

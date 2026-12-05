"""Connection helpers for the local SQLite database.

Every writable connection enables ``PRAGMA foreign_keys = ON`` and WAL journaling.
Read-only connections open the file through a ``mode=ro`` URI so the app and
analytics code cannot mutate the database (docs/spec.md §5.3).
"""
from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

DEFAULT_DB_PATH = Path("data/conferences.sqlite")


def utc_now() -> str:
    """Return the current UTC timestamp in ISO-8601 form."""
    return datetime.now(UTC).isoformat()


def connect(
    db_path: str | Path = DEFAULT_DB_PATH, *, readonly: bool = False
) -> sqlite3.Connection:
    """Open the SQLite database with the project defaults.

    ``readonly=True`` opens ``file:<path>?mode=ro``; writes then fail at the SQLite
    layer. The file must already exist in read-only mode.
    """
    path = Path(db_path)
    if readonly:
        uri = f"file:{path.resolve()}?mode=ro"
        connection = sqlite3.connect(uri, uri=True)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(path)
        connection.execute("PRAGMA journal_mode = WAL")
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection

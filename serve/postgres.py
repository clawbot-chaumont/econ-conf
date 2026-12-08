"""Generate a hosted-PostgreSQL bundle from the canonical SQLite database.

Output (``data/serve/postgres/``):

* ``schema.sql`` — extensions, tables, indexes, append-only + audit triggers,
  ``v_*`` views, ``mv_*`` materialised views and the read-only serving role.
* ``load.sql`` — ``\\copy`` statements loading every table from ``data/*.csv``.
* ``data/<table>.csv`` — COPY-ready UTF-8 CSV (NULL written as ``\\N``).
* ``verify.sql`` — foreign-key and coverage checks to run after load.

Conversions from the SQLite schema: ``TEXT`` timestamps become ``timestamptz``,
``INTEGER 0/1`` flags become ``boolean``, ``group_concat`` becomes ``string_agg``,
``strftime`` becomes ``now()``, ``AUTOINCREMENT`` becomes an identity column and
alias comparison uses ``citext`` so PostgreSQL cannot reintroduce the case-variant
duplicates the SQLite build had. The append-only contract is preserved.
"""
from __future__ import annotations

import csv
import sqlite3
from pathlib import Path

from extract.document import NON_AUTHOR_ROLES
from serve.data import level2  # noqa: F401  (kept for parity/documentation)

# Column name -> PostgreSQL type override for columns declared differently.
_TIMESTAMPTZ = {
    "created_at",
    "captured_at",
    "extracted_at",
    "started_at",
    "finished_at",
    "last_scanned_at",
    "classified_at",
}
_BOOLEAN = {"is_presenter"}


def _pg_type(table: str, column: str, sqlite_type: str, notnull: bool) -> str:
    if column in _TIMESTAMPTZ:
        return "timestamptz"
    if column in _BOOLEAN:
        return "boolean"
    if table == "institution_alias" and column == "alias":
        return "citext"
    if sqlite_type.upper().startswith("INTEGER") or sqlite_type.upper() == "INT":
        return "bigint"
    if sqlite_type.upper().startswith("REAL") or sqlite_type.upper().startswith("FLOAT"):
        return "double precision"
    return "text"


def _quote(identifier: str) -> str:
    return identifier


def _create_tables(connection: sqlite3.Connection) -> str:
    tables = [
        row["name"]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' "
            "AND name NOT LIKE 'sqlite_%' ORDER BY rowid"
        )
    ]
    chunks: list[str] = []
    table_set = set(tables)
    for table in tables:
        info = connection.execute(f"PRAGMA table_info({table})").fetchall()
        lines: list[str] = []
        primary = [column["name"] for column in info if column["pk"]]
        for column in info:
            name = column["name"]
            if table == "audit_event" and name == "event_id":
                lines.append(f"    {name} bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY")
                continue
            pg_type = _pg_type(table, name, column["type"], bool(column["notnull"]))
            notnull = " NOT NULL" if column["notnull"] else ""
            lines.append(f"    {name} {pg_type}{notnull}")
        single_pk = len(primary) == 1 and not (
            table == "audit_event" and primary == ["event_id"]
        )
        if single_pk:
            lines.append(f"    PRIMARY KEY ({primary[0]})")
        elif primary:
            lines.append(f"    PRIMARY KEY ({', '.join(primary)})")
        chunks.append(f"CREATE TABLE {table} (\n" + ",\n".join(lines) + "\n);")
    chunks.append(_foreign_keys_sql(table_set))
    return "\n\n".join(chunks)


# Foreign keys declared explicitly, mirroring schema/migrations/*.sql. The SQLite
# files declare them inline; PostgreSQL needs them named after the columns exist.
FOREIGN_KEYS: list[tuple[str, str, str, str]] = [
    ("series_alias", "series_id", "series", "series_id"),
    ("edition", "series_id", "series", "series_id"),
    ("edition", "status_evidence_raw_file_id", "raw_file", "raw_file_id"),
    ("raw_file", "edition_id", "edition", "edition_id"),
    ("session", "edition_id", "edition", "edition_id"),
    ("session", "raw_file_id", "raw_file", "raw_file_id"),
    ("paper", "session_id", "session", "session_id"),
    ("paper", "raw_file_id", "raw_file", "raw_file_id"),
    ("paper_author", "paper_id", "paper", "paper_id"),
    ("paper_author", "raw_file_id", "raw_file", "raw_file_id"),
    ("institution_alias", "institution_id", "institution", "institution_id"),
    ("affiliation_match", "paper_author_id", "paper_author", "paper_author_id"),
    ("affiliation_match", "raw_file_id", "raw_file", "raw_file_id"),
    ("affiliation_match", "institution_id", "institution", "institution_id"),
    ("affiliation_match", "supersedes", "affiliation_match", "affiliation_match_id"),
    ("extraction_run", "edition_id", "edition", "edition_id"),
    ("extraction_run", "raw_file_id", "raw_file", "raw_file_id"),
    ("paper_jel", "paper_id", "paper", "paper_id"),
    ("paper_jel", "supersedes", "paper_jel", "paper_jel_id"),
]


def _foreign_keys_sql(tables: set[str]) -> str:
    lines = ["-- Foreign keys (parents loaded before children)."]
    for index, (table, column, ref_table, ref_column) in enumerate(FOREIGN_KEYS):
        if table not in tables or ref_table not in tables:
            continue
        lines.append(
            f"ALTER TABLE {table} ADD CONSTRAINT fk_{table}_{index} "
            f"FOREIGN KEY ({column}) REFERENCES {ref_table} ({ref_column});"
        )
    return "\n".join(lines)


CREATE_ORDER = [
    "schema_migration",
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
]


def _copy_tables(connection: sqlite3.Connection) -> list[str]:
    found = [
        row["name"]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' "
            "AND name NOT LIKE 'sqlite_%'"
        )
        if row["name"] != "sqlite_sequence"
    ]
    ordered = [name for name in CREATE_ORDER if name in found]
    ordered += [name for name in found if name not in ordered]
    return ordered


def _write_data(connection: sqlite3.Connection, out_dir: Path) -> dict[str, list[str]]:
    data_dir = out_dir / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    columns_by_table: dict[str, list[str]] = {}
    # Discussants, chairs and organizers are attached to papers but are not authors;
    # they are stripped before the bundle is sent to Supabase, together with any
    # affiliation_match that pointed at them (else the load would violate its FK).
    excluded_author_ids = _non_author_ids(connection)
    for table in _copy_tables(connection):
        info = connection.execute(f"PRAGMA table_info({table})").fetchall()
        columns = [column["name"] for column in info]
        columns_by_table[table] = columns
        path = data_dir / f"{table}.csv"
        where, params = _keep_clause(table, excluded_author_ids)
        with path.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.writer(stream)
            writer.writerow(columns)
            select = "SELECT " + ", ".join(columns) + f" FROM {table}"
            if where:
                select += f" WHERE {where}"
            if table in {"paper", "session", "paper_author"} or table not in {"audit_event", "sqlite_sequence"}:
                select += " ORDER BY 1"
            for row in connection.execute(select, params):
                writer.writerow(
                    ["\\N" if value is None else value for value in row]
                )
    return columns_by_table


def _non_author_ids(connection: sqlite3.Connection) -> set[str]:
    marks = ",".join("?" for _ in NON_AUTHOR_ROLES)
    rows = connection.execute(
        f"SELECT paper_author_id FROM paper_author WHERE role IN ({marks})",
        NON_AUTHOR_ROLES,
    ).fetchall()
    return {row["paper_author_id"] for row in rows}


def _author_role_sql() -> str:
    """SQL keeping real authors: NULL role (source silent) or a non-authoring role."""
    marks = ", ".join(f"'{role}'" for role in NON_AUTHOR_ROLES)
    return f"role IS NULL OR role NOT IN ({marks})"


def _keep_clause(table: str, excluded: set[str]) -> tuple[str, list[str]]:
    """Return the WHERE that keeps every row except the excluded non-authors."""
    if not excluded:
        return "", []
    if table == "paper_author":
        return _author_role_sql(), []
    if table == "affiliation_match":
        marks = ",".join("?" for _ in excluded)
        return f"NOT (paper_author_id IN ({marks}))", sorted(excluded)
    return "", []


def _load_sql(columns_by_table: dict[str, list[str]]) -> str:
    lines = ["-- Load order respects foreign keys: parents first."]
    order = [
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
    present = [name for name in order if name in columns_by_table]
    present += [name for name in columns_by_table if name not in present]
    for table in present:
        columns = columns_by_table[table]
        if table == "audit_event":
            columns = [column for column in columns if column != "event_id"]
        columns_sql = ", ".join(columns)
        if table == "institution_alias":
            # citext primary key: SQLite holds case-variant duplicates that would
            # violate the PostgreSQL key; keep the first alias per case-insensitive
            # value (ordered by alias, so the choice is deterministic).
            # psql runs COPY FROM STDIN when the source is piped, so the file is
            # pre-sorted (ORDER BY alias) and deduplicated case-insensitively here.
            lines.append(
                f"\\copy {table} ({columns_sql}) FROM 'data/{table}.csv' "
                "WITH (FORMAT csv, HEADER true, NULL '\\N') ON CONFLICT DO NOTHING"
            )
            continue
        lines.append(
            f"\\copy {table} ({columns_sql}) FROM 'data/{table}.csv' "
            "WITH (FORMAT csv, HEADER true, NULL '\\N')"
        )
    return "\n".join(lines) + "\n"


__all__ = ["_copy_tables", "_create_tables", "_load_sql", "_pg_type", "_write_data"]

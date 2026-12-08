"""Stage 2 migration 0002: paper source fields and the paper_author rebuild."""
from __future__ import annotations

import hashlib
import shutil
import sqlite3
from pathlib import Path

import pytest

from schema import migrate as migrate_mod
from schema import rebuild as rebuild_mod
from schema.db import connect
from schema.migrate import MIGRATIONS_DIR

NOW = "2026-12-05T00:00:00+00:00"
SHA = "b" * 64

# The frozen 0001 checksum: ADR-024 and the plan require 0001 to stay untouched.
INITIAL_CHECKSUM = "00c7df9a932520d86c8e56e1e8fe4d58894e7794a01b4e6d7ef851707b5c9239"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "conferences.sqlite"


@pytest.fixture
def conn(db_path: Path):
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    yield connection
    connection.close()


def seed(connection: sqlite3.Connection) -> dict[str, str]:
    ids = {
        "series": "series-test",
        "edition": "series-test-2026",
        "raw_file": "raw-1",
        "session": "session-1",
        "paper": "paper-1",
        "paper_author": "author-1",
        "institution": "inst-1",
    }
    connection.execute(
        "INSERT INTO series (series_id, name, short_name, notes, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (ids["series"], "Test Conference", "TEST", None, NOW),
    )
    connection.execute(
        "INSERT INTO edition (edition_id, series_id, year, status, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (ids["edition"], ids["series"], 2026, "collected", NOW),
    )
    connection.execute(
        "INSERT INTO raw_file (raw_file_id, edition_id, source_url, captured_at, sha256, "
        "storage_path, byte_size, fetch_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            ids["raw_file"],
            ids["edition"],
            "https://example.test/program",
            NOW,
            SHA,
            f"data/raw/{ids['edition']}/{SHA}.html",
            1234,
            "static",
        ),
    )
    connection.execute(
        "INSERT INTO session (session_id, edition_id, raw_file_id, name, extractor_name, "
        "extractor_version, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (ids["session"], ids["edition"], ids["raw_file"], "Session 1",
         "extract.test", "0.1.0", NOW),
    )
    connection.execute(
        "INSERT INTO paper (paper_id, session_id, raw_file_id, title, extractor_name, "
        "extractor_version, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (ids["paper"], ids["session"], ids["raw_file"], "A Paper",
         "extract.test", "0.1.0", NOW),
    )
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, author_name_raw, "
        "affiliation_raw, position, is_presenter, extractor_name, extractor_version, "
        "extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (ids["paper_author"], ids["paper"], ids["raw_file"], "Ada Lovelace",
         "Test University", 1, 1, "extract.test", "0.1.0", NOW),
    )
    connection.execute(
        "INSERT INTO institution (institution_id, ror_id, canonical_name, country, source, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (ids["institution"], None, "Test University", "France", "manual", NOW),
    )
    connection.commit()
    return ids


def schema_snapshot(connection: sqlite3.Connection) -> list[tuple[str, str, str]]:
    rows = connection.execute(
        "SELECT type, name, sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
    ).fetchall()
    return [(row["type"], row["name"], row["sql"]) for row in rows]


def columns(connection: sqlite3.Connection, table: str) -> dict[str, sqlite3.Row]:
    return {
        row["name"]: row
        for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
    }


def test_initial_migration_is_untouched():
    path = MIGRATIONS_DIR / "0001_initial.sql"
    assert hashlib.sha256(path.read_bytes()).hexdigest() == INITIAL_CHECKSUM


def test_migrate_applies_0002_to_an_existing_0001_database(db_path: Path, tmp_path: Path):
    only_0001 = tmp_path / "migrations_0001"
    only_0001.mkdir()
    shutil.copy(MIGRATIONS_DIR / "0001_initial.sql", only_0001 / "0001_initial.sql")

    assert migrate_mod.migrate(db_path, only_0001) == ["0001"]
    connection = connect(db_path)
    try:
        ids = seed(connection)
    finally:
        connection.close()

    assert migrate_mod.migrate(db_path) == ["0002", "0003", "0004", "0005", "0006", "0007"]

    connection = connect(db_path)
    try:
        row = connection.execute(
            "SELECT title, paper_url, doi, external_paper_id FROM paper WHERE paper_id = ?",
            (ids["paper"],),
        ).fetchone()
        assert tuple(row) == ("A Paper", None, None, None)
        author = connection.execute(
            "SELECT author_name_raw, affiliation_raw, position, is_presenter, role "
            "FROM paper_author WHERE paper_author_id = ?",
            (ids["paper_author"],),
        ).fetchone()
        assert tuple(author) == ("Ada Lovelace", "Test University", 1, 1, None)
        ledger = connection.execute(
            "SELECT version, checksum FROM schema_migration ORDER BY version"
        ).fetchall()
        assert [row["version"] for row in ledger] == ["0001", "0002", "0003", "0004", "0005", "0006", "0007"]
        assert all(len(row["checksum"]) == 64 for row in ledger)
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        connection.close()


def test_paper_accepts_null_and_populated_source_fields(conn: sqlite3.Connection):
    ids = seed(conn)
    conn.execute(
        "INSERT INTO paper (paper_id, session_id, raw_file_id, title, paper_url, doi, "
        "external_paper_id, extractor_name, extractor_version, extracted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            "paper-2",
            ids["session"],
            ids["raw_file"],
            "Another Paper",
            "https://example.test/paper.pdf",
            "10.1234/example",
            "ext-42",
            "extract.test",
            "0.1.0",
            NOW,
        ),
    )
    conn.commit()
    row = conn.execute(
        "SELECT paper_url, doi, external_paper_id FROM paper WHERE paper_id = 'paper-2'"
    ).fetchone()
    assert tuple(row) == (
        "https://example.test/paper.pdf",
        "10.1234/example",
        "ext-42",
    )


def test_paper_author_is_presenter_and_role_are_honest(conn: sqlite3.Connection):
    ids = seed(conn)
    assert columns(conn, "paper_author")["is_presenter"]["notnull"] == 0
    assert columns(conn, "paper_author")["role"]["notnull"] == 0

    conn.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, author_name_raw, "
        "position, is_presenter, role, extractor_name, extractor_version, extracted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ("author-2", ids["paper"], ids["raw_file"], "Grace Hopper", 2, None,
         "discussant", "extract.test", "0.1.0", NOW),
    )
    conn.commit()
    row = conn.execute(
        "SELECT is_presenter, role FROM paper_author WHERE paper_author_id = 'author-2'"
    ).fetchone()
    assert tuple(row) == (None, "discussant")

    for bad_is_presenter, bad_role in ((2, None), (None, "keynote")):
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
                "author_name_raw, position, is_presenter, role, extractor_name, "
                "extractor_version, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    "author-bad",
                    ids["paper"],
                    ids["raw_file"],
                    "Bad Row",
                    3,
                    bad_is_presenter,
                    bad_role,
                    "extract.test",
                    "0.1.0",
                    NOW,
                ),
            )
        conn.rollback()


def test_multi_affiliation_rows_both_persist(conn: sqlite3.Connection):
    ids = seed(conn)
    conn.execute(
        "INSERT INTO institution (institution_id, ror_id, canonical_name, country, source, "
        "created_at) VALUES ('inst-2', NULL, 'NBER', 'United States', 'manual', ?)",
        (NOW,),
    )
    for match_id, institution_id in (("match-1", ids["institution"]), ("match-2", "inst-2")):
        conn.execute(
            "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
            "raw_file_id, affiliation_raw, institution_id, method, confidence, status, "
            "evidence_json, supersedes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                match_id,
                ids["paper_author"],
                ids["raw_file"],
                "MIT and NBER",
                institution_id,
                "manual",
                1.0,
                "confirmed",
                "{}",
                None,
                NOW,
            ),
        )
    conn.commit()

    rows = conn.execute(
        "SELECT am.affiliation_raw, i.canonical_name FROM affiliation_match am "
        "JOIN institution i ON i.institution_id = am.institution_id "
        "WHERE am.paper_author_id = ? ORDER BY i.canonical_name",
        (ids["paper_author"],),
    ).fetchall()
    assert [(row["affiliation_raw"], row["canonical_name"]) for row in rows] == [
        ("MIT and NBER", "NBER"),
        ("MIT and NBER", "Test University"),
    ]


def test_rebuild_restores_triggers_indexes_and_clean_foreign_keys(db_path: Path, tmp_path: Path):
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    try:
        ids = seed(connection)
    finally:
        connection.close()

    rebuild_mod.rebuild(db_path)

    rebuilt = connect(db_path)
    fresh_path = tmp_path / "fresh.sqlite"
    migrate_mod.migrate(fresh_path)
    fresh = connect(fresh_path)
    try:
        assert schema_snapshot(rebuilt) == schema_snapshot(fresh)
        triggers = {
            row["name"]
            for row in rebuilt.execute(
                "SELECT name FROM sqlite_master WHERE type = 'trigger' "
                "AND tbl_name = 'paper_author'"
            ).fetchall()
        }
        assert triggers == {"paper_author_no_update", "paper_author_no_delete"}
        indexes = {
            row["name"]
            for row in rebuilt.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index' "
                "AND tbl_name = 'paper_author'"
            ).fetchall()
        }
        assert "paper_author_paper_idx" in indexes
        assert rebuilt.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        rebuilt.close()
        fresh.close()

    # The rebuilt paper_author is still append-only.
    connection = connect(db_path)
    try:
        seed(connection)
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            connection.execute(
                "UPDATE paper_author SET role = 'chair' WHERE paper_author_id = ?",
                (ids["paper_author"],),
            )
        connection.rollback()
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            connection.execute("DELETE FROM paper_author")
        connection.rollback()
    finally:
        connection.close()

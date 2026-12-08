"""Stage 0 schema: migrations, constraints, append-only, audit and rebuild."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from schema import migrate as migrate_mod
from schema import rebuild as rebuild_mod
from schema.audit import (
    add_institution_alias,
    record_event,
    set_edition_status,
    upsert_institution,
)
from schema.db import connect
from schema.migrate import MigrationError

NOW = "2026-12-05T00:00:00+00:00"
SHA = "a" * 64

EXPECTED_TABLES = {
    "series",
    "series_alias",
    "edition",
    "raw_file",
    "session",
    "paper",
    "paper_author",
    "paper_jel",
    "institution",
    "institution_alias",
    "affiliation_match",
    "extraction_run",
    "schema_migration",
    "audit_event",
}

APPEND_ONLY = ("raw_file", "session", "paper", "paper_author", "extraction_run", "affiliation_match")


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
        "match": "match-1",
        "run": "run-1",
    }
    connection.execute(
        "INSERT INTO series (series_id, name, short_name, notes, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (ids["series"], "Test Conference", "TEST", None, NOW),
    )
    connection.execute(
        "INSERT INTO edition (edition_id, series_id, year, status, program_url, "
        "website_url, host_institution, city, country, start_date, end_date, "
        "last_scanned_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            ids["edition"],
            ids["series"],
            2026,
            "discovered",
            "https://example.test/program",
            "https://example.test/",
            "Test University",
            "Paris",
            "France",
            "2026-06-01",
            "2026-06-02",
            None,
            NOW,
        ),
    )
    connection.execute(
        "INSERT INTO raw_file (raw_file_id, edition_id, source_url, final_url, captured_at, "
        "http_status, content_type, sha256, storage_path, byte_size, headers_json, fetch_method) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            ids["raw_file"],
            ids["edition"],
            "https://example.test/program",
            "https://example.test/program",
            NOW,
            200,
            "text/html",
            SHA,
            f"data/raw/{ids['edition']}/{SHA}.html",
            1234,
            "{}",
            "static",
        ),
    )
    connection.execute(
        "INSERT INTO session (session_id, edition_id, raw_file_id, name, starts_at, room, "
        "ordinal, extractor_name, extractor_version, extracted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            ids["session"],
            ids["edition"],
            ids["raw_file"],
            "Session 1",
            "2026-06-01T09:00:00+00:00",
            "A",
            1,
            "extract.test",
            "0.1.0",
            NOW,
        ),
    )
    connection.execute(
        "INSERT INTO paper (paper_id, session_id, raw_file_id, title, abstract, "
        "verify_status, extractor_name, extractor_version, extracted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (ids["paper"], ids["session"], ids["raw_file"], "A Paper", None, "verified",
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
    connection.execute(
        "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, raw_file_id, "
        "affiliation_raw, institution_id, method, confidence, status, evidence_json, "
        "supersedes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (ids["match"], ids["paper_author"], ids["raw_file"], "Test University",
         ids["institution"], "exact", 1.0, "auto", "{}", None, NOW),
    )
    connection.execute(
        "INSERT INTO extraction_run (run_id, edition_id, raw_file_id, extractor_name, "
        "extractor_version, status, metrics_json, started_at, finished_at, error) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (ids["run"], ids["edition"], ids["raw_file"], "extract.test", "0.1.0",
         "succeeded", "{}", NOW, NOW, None),
    )
    connection.commit()
    return ids


def tables(connection: sqlite3.Connection) -> set[str]:
    rows = connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    return {row["name"] for row in rows}


def schema_snapshot(connection: sqlite3.Connection) -> list[tuple[str, str, str]]:
    rows = connection.execute(
        "SELECT type, name, sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
    ).fetchall()
    return [(row["type"], row["name"], row["sql"]) for row in rows]


# S0-01 -------------------------------------------------------------------


def test_migrate_creates_database_and_ledger(db_path: Path):
    applied = migrate_mod.migrate(db_path)
    assert applied == ["0001", "0002", "0003", "0004", "0005", "0006", "0007"]
    assert db_path.is_file()
    connection = connect(db_path)
    try:
        rows = connection.execute(
            "SELECT version, name, applied_at, checksum FROM schema_migration "
            "ORDER BY version"
        ).fetchall()
        assert [row["version"] for row in rows] == ["0001", "0002", "0003", "0004", "0005", "0006", "0007"]
        assert rows[0]["name"] == "0001_initial.sql"
        assert rows[1]["name"] == "0002_stage2_source_fields.sql"
        assert rows[2]["name"] == "0003_institution_ror_status.sql"
        assert rows[3]["name"] == "0004_views.sql"
        for row in rows:
            assert row["applied_at"]
            assert len(row["checksum"]) == 64
    finally:
        connection.close()


def test_migrate_rerun_is_a_noop(db_path: Path):
    assert migrate_mod.migrate(db_path) == ["0001", "0002", "0003", "0004", "0005", "0006", "0007"]
    assert migrate_mod.migrate(db_path) == []
    connection = connect(db_path)
    try:
        count = connection.execute("SELECT COUNT(*) FROM schema_migration").fetchone()[0]
        assert count == 7
    finally:
        connection.close()


def test_changed_applied_migration_is_rejected(conn: sqlite3.Connection):
    conn.execute("UPDATE schema_migration SET checksum = 'deadbeef' WHERE version = '0001'")
    conn.commit()
    with pytest.raises(MigrationError, match="changed after it was applied"):
        migrate_mod.apply_migrations(conn)


def test_migration_files_are_ordered():
    files = migrate_mod.migration_files()
    assert [path.name for path in files] == sorted(path.name for path in files)
    assert files[0].name == "0001_initial.sql"


def test_migrations_are_non_destructive():
    for path in migrate_mod.migration_files():
        text = path.read_text(encoding="utf-8").upper()
        for token in ("DELETE FROM", "TRUNCATE"):
            assert token not in text, (path.name, token)
        if "DROP TABLE" in text:
            # A table may only be dropped as part of a copy-then-rename rebuild.
            assert "INSERT INTO PAPER_AUTHOR_NEW" in text, path.name
            assert "ALTER TABLE PAPER_AUTHOR_NEW RENAME TO PAPER_AUTHOR" in text, path.name


def test_migrate_cli_and_error_path(db_path: Path, capsys):
    assert migrate_mod.main(["--db", str(db_path)]) == 0
    assert "applied migrations" in capsys.readouterr().out
    assert migrate_mod.main(["--db", str(db_path)]) == 0
    assert "up to date" in capsys.readouterr().out

    connection = connect(db_path)
    try:
        connection.execute("UPDATE schema_migration SET checksum = 'bad'")
        connection.commit()
    finally:
        connection.close()
    assert migrate_mod.main(["--db", str(db_path)]) == 1
    assert "changed after it was applied" in capsys.readouterr().err


# S0-02 -------------------------------------------------------------------


def test_all_tables_exist(conn: sqlite3.Connection):
    assert tables(conn) == EXPECTED_TABLES


# S0-03 -------------------------------------------------------------------


@pytest.mark.parametrize(
    "table", ["session", "paper", "paper_author", "extraction_run", "affiliation_match"]
)
def test_derived_records_require_raw_file_id(conn: sqlite3.Connection, table: str):
    columns = {
        row["name"]: row for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
    }
    raw = columns["raw_file_id"]
    assert raw["notnull"] == 1
    assert raw["pk"] == 0


# S0-04 -------------------------------------------------------------------


@pytest.mark.parametrize("table", APPEND_ONLY)
def test_append_only_tables_abort_update(conn: sqlite3.Connection, table: str):
    seed(conn)
    column = {
        "raw_file": "source_url",
        "session": "name",
        "paper": "title",
        "paper_author": "author_name_raw",
        "extraction_run": "status",
        "affiliation_match": "confidence",
    }[table]
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        conn.execute(f"UPDATE {table} SET {column} = {column} WHERE 1 = 1")


@pytest.mark.parametrize("table", APPEND_ONLY)
def test_append_only_tables_abort_delete(conn: sqlite3.Connection, table: str):
    seed(conn)
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        conn.execute(f"DELETE FROM {table}")


# S0-05 -------------------------------------------------------------------


def test_edition_status_change_is_audited(conn: sqlite3.Connection):
    ids = seed(conn)
    set_edition_status(
        conn,
        ids["edition"],
        "gone",
        reason="program_not_published",
        evidence_raw_file_id=ids["raw_file"],
    )
    rows = conn.execute(
        "SELECT field, old_value, new_value FROM audit_event "
        "WHERE entity = 'edition' AND entity_id = ? ORDER BY event_id",
        (ids["edition"],),
    ).fetchall()
    fields = {row["field"]: (row["old_value"], row["new_value"]) for row in rows}
    assert fields["status"] == ("discovered", "gone")
    assert fields["status_reason"] == (None, "program_not_published")
    assert fields["status_evidence_raw_file_id"] == (None, ids["raw_file"])


def test_institution_and_alias_changes_are_audited(conn: sqlite3.Connection):
    upsert_institution(
        conn,
        institution_id="inst-2",
        canonical_name="Example University",
        source="manual",
        country="France",
    )
    upsert_institution(
        conn,
        institution_id="inst-2",
        canonical_name="Example University (renamed)",
        source="manual",
        country="France",
    )
    add_institution_alias(
        conn, alias="example univ", institution_id="inst-2", source="manual"
    )
    conn.execute("DELETE FROM institution_alias WHERE alias = 'example univ'")
    conn.commit()

    rows = conn.execute(
        "SELECT entity, field, old_value, new_value FROM audit_event ORDER BY event_id"
    ).fetchall()
    assert any(
        row["entity"] == "institution"
        and row["field"] == "canonical_name"
        and row["new_value"] == "Example University"
        for row in rows
    )
    assert any(
        row["entity"] == "institution"
        and row["field"] == "canonical_name"
        and row["new_value"] == "Example University (renamed)"
        for row in rows
    )
    assert any(row["entity"] == "institution_alias" and row["new_value"] == "inst-2" for row in rows)
    assert any(
        row["entity"] == "institution_alias" and row["old_value"] == "inst-2" for row in rows
    )


def test_set_edition_status_clears_terminal_fields_for_non_gone(conn: sqlite3.Connection):
    ids = seed(conn)
    set_edition_status(
        conn,
        ids["edition"],
        "gone",
        reason="program_not_published",
        evidence_raw_file_id=ids["raw_file"],
    )
    set_edition_status(conn, ids["edition"], "extracted")
    row = conn.execute(
        "SELECT status, status_reason, status_evidence_raw_file_id FROM edition "
        "WHERE edition_id = ?",
        (ids["edition"],),
    ).fetchone()
    assert tuple(row) == ("extracted", None, None)


def test_set_edition_status_unknown_edition_raises(conn: sqlite3.Connection):
    with pytest.raises(KeyError, match="unknown edition"):
        set_edition_status(conn, "missing-2026", "extracted")


def test_record_event_helper(conn: sqlite3.Connection):
    record_event(
        conn,
        entity="series",
        entity_id="series-test",
        field="notes",
        old_value=None,
        new_value="added",
        actor="owner",
    )
    row = conn.execute(
        "SELECT entity, entity_id, field, old_value, new_value, actor FROM audit_event"
    ).fetchone()
    assert tuple(row) == ("series", "series-test", "notes", None, "added", "owner")


# S0-06 -------------------------------------------------------------------


def test_edition_status_vocabulary_and_gone_evidence(conn: sqlite3.Connection):
    ids = seed(conn)

    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO edition (edition_id, series_id, year, status, created_at) "
            "VALUES ('bad-2026', ?, 2027, 'bogus', ?)",
            (ids["series"], NOW),
        )
    conn.rollback()

    with pytest.raises(sqlite3.IntegrityError):
        set_edition_status(conn, ids["edition"], "gone", reason="program_not_published")
    conn.rollback()

    with pytest.raises(sqlite3.IntegrityError):
        set_edition_status(conn, ids["edition"], "gone", evidence_raw_file_id=ids["raw_file"])
    conn.rollback()

    set_edition_status(
        conn,
        ids["edition"],
        "gone",
        reason="program_not_published",
        evidence_raw_file_id=ids["raw_file"],
    )
    row = conn.execute(
        "SELECT status, status_reason, status_evidence_raw_file_id FROM edition "
        "WHERE edition_id = ?",
        (ids["edition"],),
    ).fetchone()
    assert tuple(row) == ("gone", "program_not_published", ids["raw_file"])


# S0-07 -------------------------------------------------------------------


def test_example_record_is_traceable_to_raw_file(conn: sqlite3.Connection):
    ids = seed(conn)
    row = conn.execute(
        "SELECT p.title, pa.author_name_raw, rf.sha256, rf.storage_path, "
        "rf.source_url, rf.captured_at "
        "FROM paper_author pa "
        "JOIN paper p ON p.paper_id = pa.paper_id "
        "JOIN session s ON s.session_id = p.session_id "
        "JOIN raw_file rf ON rf.raw_file_id = pa.raw_file_id "
        "WHERE pa.paper_author_id = ?",
        (ids["paper_author"],),
    ).fetchone()
    assert row["title"] == "A Paper"
    assert row["author_name_raw"] == "Ada Lovelace"
    assert row["sha256"] == SHA
    assert row["storage_path"].endswith(f"{SHA}.html")
    assert row["source_url"] == "https://example.test/program"
    assert row["captured_at"] == NOW


# S0-08 -------------------------------------------------------------------


def test_foreign_keys_are_enforced_and_clean(conn: sqlite3.Connection):
    ids = seed(conn)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO paper (paper_id, session_id, raw_file_id, title, extractor_name, "
            "extractor_version, extracted_at) VALUES ('paper-bad', 'missing-session', ?, "
            "'x', 'extract.test', '0.1.0', ?)",
            (ids["raw_file"], NOW),
        )
    conn.rollback()


def test_readonly_connection_cannot_write(db_path: Path):
    migrate_mod.migrate(db_path)
    connection = connect(db_path, readonly=True)
    try:
        with pytest.raises(sqlite3.OperationalError):
            connection.execute(
                "INSERT INTO series (series_id, name, short_name, created_at) "
                "VALUES ('ro', 'Read Only', 'RO', ?)",
                (NOW,),
            )
    finally:
        connection.close()


# S0-09 -------------------------------------------------------------------


def test_rebuild_wipes_derived_data_and_replays_migrations(db_path: Path, tmp_path: Path):
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    ids = seed(connection)
    connection.close()

    assert ids["paper"]
    applied = rebuild_mod.rebuild(db_path)
    assert applied == ["0001", "0002", "0003", "0004", "0005", "0006", "0007"]

    rebuilt = connect(db_path)
    fresh_path = tmp_path / "fresh.sqlite"
    migrate_mod.migrate(fresh_path)
    fresh = connect(fresh_path)
    try:
        for table in ("raw_file", "session", "paper", "paper_author", "affiliation_match",
                      "extraction_run"):
            assert rebuilt.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
        assert rebuilt.execute("SELECT COUNT(*) FROM schema_migration").fetchone()[0] == 7
        assert schema_snapshot(rebuilt) == schema_snapshot(fresh)
    finally:
        rebuilt.close()
        fresh.close()


def test_rebuild_cli(db_path: Path, capsys):
    assert rebuild_mod.main(["--db", str(db_path)]) == 0
    assert "rebuilt" in capsys.readouterr().out

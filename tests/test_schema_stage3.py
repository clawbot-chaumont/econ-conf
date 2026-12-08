"""Migration 0003: institution ROR flag for matched vs local unmatched rows."""
from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path

import pytest

from schema import migrate as migrate_mod
from schema.db import connect
from schema.migrate import MIGRATIONS_DIR

NOW = "2026-12-05T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "db.sqlite"


def test_ror_status_defaults_to_unmatched(db_path: Path):
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    try:
        connection.execute(
            "INSERT INTO institution (institution_id, canonical_name, source, created_at) "
            "VALUES ('local-1', 'Local Institute', 'local', ?)",
            (NOW,),
        )
        connection.commit()
        assert connection.execute(
            "SELECT ror_status FROM institution WHERE institution_id = 'local-1'"
        ).fetchone()["ror_status"] == "unmatched"
    finally:
        connection.close()


def test_ror_status_accepts_matched_and_rejects_other_values(db_path: Path):
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    try:
        connection.execute(
            "INSERT INTO institution (institution_id, ror_id, canonical_name, source, "
            "ror_status, created_at) VALUES ('ror-1', 'https://ror.org/x', 'ROR Inst', "
            "'ror', 'matched', ?)",
            (NOW,),
        )
        connection.commit()
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                "INSERT INTO institution (institution_id, canonical_name, source, "
                "ror_status, created_at) VALUES ('bad', 'Bad', 'local', 'maybe', ?)",
                (NOW,),
            )
        connection.rollback()
    finally:
        connection.close()


def test_migrate_flags_existing_ror_rows(db_path: Path, tmp_path: Path):
    partial = tmp_path / "migrations_0001_0002"
    partial.mkdir()
    for name in ("0001_initial.sql", "0002_stage2_source_fields.sql"):
        shutil.copy(MIGRATIONS_DIR / name, partial / name)
    assert migrate_mod.migrate(db_path, partial) == ["0001", "0002"]

    connection = connect(db_path)
    try:
        connection.execute(
            "INSERT INTO institution (institution_id, ror_id, canonical_name, source, "
            "created_at) VALUES ('ror-1', 'https://ror.org/x', 'ROR Inst', 'ror', ?)",
            (NOW,),
        )
        connection.execute(
            "INSERT INTO institution (institution_id, canonical_name, source, created_at) "
            "VALUES ('local-1', 'Local Inst', 'local', ?)",
            (NOW,),
        )
        connection.commit()
    finally:
        connection.close()

    assert migrate_mod.migrate(db_path) == ["0003", "0004", "0005", "0006", "0007"]
    connection = connect(db_path)
    try:
        rows = {
            row["institution_id"]: row["ror_status"]
            for row in connection.execute(
                "SELECT institution_id, ror_status FROM institution"
            ).fetchall()
        }
        assert rows == {"ror-1": "matched", "local-1": "unmatched"}
    finally:
        connection.close()

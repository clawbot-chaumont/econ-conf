"""Stage 4 app query layer: read-only, alias-aware, approved-only."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from app.query import (
    autocomplete,
    available_years,
    connect_readonly,
    main,
    resolve_institution,
    search,
    to_csv,
)
from schema import migrate as migrate_mod
from schema.db import connect
from tests.test_views import seed


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "app.sqlite"
    migrate_mod.migrate(path)
    connection = connect(path)
    seed(connection)
    connection.execute(
        "INSERT INTO institution_alias (alias, institution_id, source, created_at) "
        "VALUES ('Tech Institute', 'mit', 'manual', '2026-12-05T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()
    return path


@pytest.fixture
def db(db_path: Path):
    connection = connect_readonly(db_path)
    yield connection
    connection.close()


def test_connection_is_read_only(db):
    with pytest.raises(sqlite3.OperationalError):
        db.execute("DELETE FROM paper")


def test_autocomplete_and_alias_resolution(db):
    assert autocomplete(db, "MIT")[0]["institution_id"] == "mit"
    assert autocomplete(db, "") == []
    assert autocomplete(db, "Tech")[0]["matched_alias"] == "Tech Institute"
    assert resolve_institution(db, "MIT")["institution_id"] == "mit"
    assert resolve_institution(db, "Tech Institute")["institution_id"] == "mit"
    assert resolve_institution(db, "") is None
    assert resolve_institution(db, "No Such Place") is None
    assert resolve_institution(db, "SSA") is None


def test_resolve_unique_partial_match(db):
    assert resolve_institution(db, "Mass") is None


def test_search_groups_authors_for_a_paper(db):
    rows = search(db, "mit", year=2026)
    assert len(rows) == 1
    assert rows[0]["paper_title"] == "Paper"
    assert rows[0]["authors"] == "Ada; Grace"
    assert rows[0]["affiliations"] == "MIT and NBER; Local Place"
    assert rows[0]["ror_status"] == "matched"


def test_search_year_filter_and_review_only(db):
    assert search(db, "mit", year=2025) == []
    assert search(db, "secret") == []


def test_available_years_and_csv(db):
    assert available_years(db) == [2026]
    text = to_csv(search(db, "mit"))
    assert text.splitlines()[0].startswith('"series_id","edition_id","year"')
    assert "'=cmd" not in text


def test_search_unknown_institution_returns_empty(db):
    assert search(db, "missing") == []


def test_duplicate_author_matches_do_not_duplicate_paper(db_path: Path):
    connection = connect(db_path)
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, affiliation_raw, position, extractor_name, extractor_version, "
        "extracted_at) VALUES ('pa3', 'paper', 'raw', 'Alan', 'MIT', 3, 'x', '1', "
        "'2026-12-05T00:00:00+00:00')"
    )
    connection.execute(
        "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
        "raw_file_id, affiliation_raw, institution_id, method, confidence, status, "
        "evidence_json, created_at) VALUES ('m8', 'pa3', 'raw', 'MIT', 'mit', "
        "'manual', 1.0, 'auto', '{}', '2026-12-05T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()
    connection = connect_readonly(db_path)
    try:
        assert len(search(connection, "mit", year=2026)) == 1
    finally:
        connection.close()


def test_csv_neutralizes_formula():
    text = to_csv([{"paper_title": "=cmd|calc"}])
    assert "'=cmd|calc" in text


def test_cli_prints_rows_and_csv(tmp_path: Path, db_path: Path, capsys):
    assert main(["MIT", "--db", str(db_path)]) == 0
    assert "Paper" in capsys.readouterr().out
    out = tmp_path / "result.csv"
    assert main(["MIT", "--db", str(db_path), "--csv", str(out)]) == 0
    assert out.read_text().splitlines()[0].startswith('"series_id"')
    assert main(["No Such Place", "--db", str(db_path)]) == 1

"""Stage 4 export: stable CSVs, manifest hashes, approved-only data."""
from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path

import pytest

from schema import migrate as migrate_mod
from schema.db import connect
from schema.export import EXPORTS, export_database
from tests.test_views import seed


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "export.sqlite"
    migrate_mod.migrate(path)
    connection = connect(path)
    seed(connection)
    connection.execute(
        "INSERT INTO institution (institution_id, canonical_name, source, ror_status, "
        "created_at) VALUES ('secret', 'Secret Review U', 'ror', 'matched', "
        "'2026-12-05T00:00:00+00:00')"
    )
    connection.execute(
        "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
        "raw_file_id, affiliation_raw, institution_id, method, confidence, status, "
        "evidence_json, created_at) VALUES ('m7', 'pa2', 'raw', 'Secret Review U', "
        "'secret', 'manual', 1.0, 'review', '{}', '2026-12-05T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()
    return path


def test_export_writes_all_tables_with_manifest(tmp_path: Path, db_path: Path):
    manifest = export_database(db_path, tmp_path / "out")
    assert {item["file"] for item in manifest["files"]} == {
        f"tables/{name}" for name in EXPORTS
    }
    stored = json.loads((tmp_path / "out" / "manifest.json").read_text())
    assert stored["filter"] == manifest["filter"]
    assert len(stored["view_sql_hash"]) == 64
    for item in manifest["files"]:
        path = tmp_path / "out" / item["file"]
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        assert digest == item["sha256"]
        with path.open(newline="", encoding="utf-8") as stream:
            rows = list(csv.reader(stream))
        assert rows[0] == item["columns"]
        assert len(rows) - 1 == item["rows"]


def test_export_excludes_review_only_institution(tmp_path: Path, db_path: Path):
    export_database(db_path, tmp_path / "out")
    text = (tmp_path / "out" / "tables" / "institutions.csv").read_text()
    assert "Secret Review U" not in text
    assert "secret" not in text


def test_export_neutralizes_formula_cells(tmp_path: Path, db_path: Path):
    connection = connect(db_path)
    connection.execute(
        "INSERT INTO paper (paper_id, session_id, raw_file_id, title, extractor_name, "
        "extractor_version, extracted_at) VALUES ('formula', 'sess', 'raw', '=cmd|calc', "
        "'x', '1', '2026-12-05T00:00:00+00:00')"
    )
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, position, extractor_name, extractor_version, extracted_at) "
        "VALUES ('pa3', 'formula', 'raw', 'Ada', 1, 'x', '1', "
        "'2026-12-05T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()
    export_database(db_path, tmp_path / "out")
    with (tmp_path / "out" / "tables" / "paper_authors.csv").open(
        newline="", encoding="utf-8"
    ) as stream:
        rows = list(csv.DictReader(stream))
    assert [row["paper_title"] for row in rows if row["paper_id"] == "formula"] == [
        "'=cmd|calc"
    ]


def test_export_cli(tmp_path: Path, db_path: Path, capsys):
    from schema.export import main

    assert main(["--db", str(db_path), "--out", str(tmp_path / "cli")]) == 0
    assert f"exported {len(EXPORTS)} tables" in capsys.readouterr().out

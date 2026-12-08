"""Offline tests for the production serving build (Postgres bundle, JSON, HTML)."""
from __future__ import annotations

import gzip
import json
from pathlib import Path

import pytest

from schema import migrate as migrate_mod
from schema.db import connect
from serve import build as build_mod
from serve import postgres, postgres_ddl
from tests.test_views import add_non_authors, seed


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "serve.sqlite"
    migrate_mod.migrate(path)
    connection = connect(path)
    seed(connection)
    connection.close()
    return path


def test_build_writes_postgres_bundle(tmp_path: Path, db_path: Path):
    out = tmp_path / "serve"
    manifest = build_mod.build(db_path, out)
    schema = (out / "postgres" / "schema.sql").read_text()
    for fragment in (
        "CREATE EXTENSION IF NOT EXISTS citext",
        "CREATE TABLE paper_author",
        "CREATE OR REPLACE VIEW v_approved_match",
        "CREATE MATERIALIZED VIEW IF NOT EXISTS mv_institution_summary",
        "CREATE OR REPLACE FUNCTION reject_mutation",
        "FOREIGN KEY (paper_id) REFERENCES paper (paper_id)",
    ):
        assert fragment in schema, fragment
    load = (out / "postgres" / "load.sql").read_text()
    assert "\\copy series (" in load
    assert "ON CONFLICT DO NOTHING" in load  # citext alias dedupe
    assert any(name.startswith("postgres/schema.sql") for name in manifest["files"])


def test_build_writes_json_and_html(tmp_path: Path, db_path: Path):
    out = tmp_path / "serve"
    manifest = build_mod.build(db_path, out)
    baseline = json.loads((out / "json" / "global_jel_baseline.json").read_text())
    assert baseline["total_papers"] >= 1
    assert (out / "html" / "index.html").read_text().startswith("<!doctype html>")
    assert (out / "html" / "conferences" / "index.html").exists()
    search = json.loads(gzip.decompress((out / "json" / "search_index.json.gz").read_bytes()))
    assert {entity["type"] for entity in search} <= {
        "conference",
        "institution",
        "jel",
        "author",
    }
    assert manifest["counts"]["search_entities"] == len(search)


def test_search_index_excludes_non_author_roles(tmp_path: Path, db_path: Path):
    out = tmp_path / "serve"
    build_mod.build(db_path, out)
    search = json.loads(gzip.decompress((out / "json" / "search_index.json.gz").read_bytes()))
    author_labels = {
        entity["label"] for entity in search if entity["type"] == "author"
    }
    assert "Ada" in author_labels and "Grace" in author_labels
    assert "Jean" not in author_labels  # discussant
    assert "Chair One" not in author_labels  # chair


def test_build_is_deterministic(tmp_path: Path, db_path: Path):
    first = tmp_path / "a"
    second = tmp_path / "b"
    build_mod.build(db_path, first)
    build_mod.build(db_path, second)
    for path in sorted(first.rglob("*")):
        if not path.is_file() or path.name == "manifest.json":
            continue
        other = second / path.relative_to(first)
        assert path.read_bytes() == other.read_bytes(), path


def test_postgres_bundle_strips_non_author_roles(tmp_path: Path, db_path: Path):
    # Give the discussant (pa3) an approved affiliation so it also has an
    # affiliation_match that must be dropped from the bundle.
    connection = connect(db_path)
    add_non_authors(connection)
    connection.execute(
        "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
        "raw_file_id, affiliation_raw, institution_id, method, confidence, status, "
        "evidence_json, created_at) VALUES ('m9', 'pa3', 'raw', 'NBER', 'nber', "
        "'manual', 1.0, 'auto', '{}', ?)",
        ("2026-12-05T00:00:00+00:00",),
    )
    connection.commit()
    connection.close()

    out = tmp_path / "serve"
    build_mod.build(db_path, out)
    data = out / "postgres" / "data"

    import csv

    with (data / "paper_author.csv").open(newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert {row["paper_author_id"] for row in rows} == {"pa1", "pa2"}
    assert all(row["role"] in ("", "\\N") for row in rows)

    with (data / "affiliation_match.csv").open(newline="") as handle:
        matches = list(csv.DictReader(handle))
    assert "pa3" not in {row["paper_author_id"] for row in matches}
    assert "m9" not in {row["affiliation_match_id"] for row in matches}


def test_postgres_types_map_sqlite_conventions():
    assert postgres._pg_type("paper", "extracted_at", "TEXT", True) == "timestamptz"
    assert postgres._pg_type("paper_author", "is_presenter", "INTEGER", False) == "boolean"
    assert postgres._pg_type("institution_alias", "alias", "TEXT", True) == "citext"
    assert postgres._pg_type("edition", "year", "INTEGER", True) == "bigint"


def test_schema_ddl_converts_group_concat_to_string_agg():
    schema = postgres_ddl.build_schema_sql("CREATE TABLE t (id text);")
    assert "string_agg" in schema
    assert "group_concat" not in schema
    assert "strftime" not in schema

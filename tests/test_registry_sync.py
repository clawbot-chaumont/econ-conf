"""Stage 1 S1-01: registry sync inserts/updates every record with audit events."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from collect import registry as registry_mod
from schema import migrate as migrate_mod
from schema.db import connect


def write_registry(path: Path, *, status: str = "discovered") -> Path:
    document = {
        "schema_version": 1,
        "settings": {"default_year": 2025},
        "series": [
            {
                "id": "test",
                "name": "Test Conference",
                "short_name": "TEST",
                "aliases": ["TST"],
                "notes": "notes",
                "editions": [
                    {
                        "id": "test-2026",
                        "year": 2026,
                        "status": status,
                        "program_url": "https://example.test/program",
                        "website_url": "https://example.test/",
                        "host_institution": "Test University",
                        "location": {"city": "Paris", "country": "France"},
                        "dates": {"start": "2026-06-01", "end": "2026-06-02"},
                        "source_family": "static_html",
                        "last_scanned_at": None,
                    }
                ],
            }
        ],
    }
    path.write_text(yaml.safe_dump(document, sort_keys=False), encoding="utf-8")
    return path


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "conferences.sqlite"
    migrate_mod.migrate(path)
    return path


def test_sync_inserts_series_aliases_and_editions(db_path: Path, tmp_path: Path):
    registry_path = write_registry(tmp_path / "registry.yaml")
    connection = connect(db_path)
    try:
        stats = registry_mod.sync_registry(connection, registry_path)
        assert stats["series_inserted"] == 1
        assert stats["aliases_inserted"] == 1
        assert stats["editions_inserted"] == 1

        series = connection.execute("SELECT * FROM series").fetchone()
        assert tuple(series) == ("test", "Test Conference", "TEST", "notes", series["created_at"])
        alias = connection.execute("SELECT * FROM series_alias").fetchone()
        assert tuple(alias) == ("test", "TST")
        edition = connection.execute("SELECT * FROM edition").fetchone()
        assert edition["edition_id"] == "test-2026"
        assert edition["series_id"] == "test"
        assert edition["status"] == "discovered"
        assert edition["program_url"] == "https://example.test/program"
        assert edition["city"] == "Paris"
        assert edition["start_date"] == "2026-06-01"

        events = connection.execute(
            "SELECT entity, entity_id, field, new_value FROM audit_event ORDER BY event_id"
        ).fetchall()
        assert ("series", "test", "registered", "TEST") in [tuple(row) for row in events]
        assert ("series_alias", "TST", "series_id", "test") in [
            tuple(row) for row in events
        ]
        assert ("edition", "test-2026", "registered", "discovered") in [
            tuple(row) for row in events
        ]
    finally:
        connection.close()


def test_sync_is_idempotent(db_path: Path, tmp_path: Path):
    registry_path = write_registry(tmp_path / "registry.yaml")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        events_before = connection.execute("SELECT COUNT(*) FROM audit_event").fetchone()[0]
        stats = registry_mod.sync_registry(connection, registry_path)
        events_after = connection.execute("SELECT COUNT(*) FROM audit_event").fetchone()[0]
        assert stats == {
            "series_inserted": 0,
            "series_updated": 0,
            "aliases_inserted": 0,
            "editions_inserted": 0,
            "editions_updated": 0,
            "status_advanced": 0,
        }
        assert events_after == events_before
    finally:
        connection.close()


def test_sync_records_updates(db_path: Path, tmp_path: Path):
    registry_path = write_registry(tmp_path / "registry.yaml")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        write_registry(tmp_path / "registry.yaml", status="collected")
        document = yaml.safe_load(registry_path.read_text(encoding="utf-8"))
        document["series"][0]["name"] = "Renamed Conference"
        document["series"][0]["editions"][0]["location"]["city"] = "Lyon"
        registry_path.write_text(
            yaml.safe_dump(document, sort_keys=False), encoding="utf-8"
        )
        stats = registry_mod.sync_registry(connection, registry_path)
        assert stats["series_updated"] == 1
        assert stats["editions_updated"] == 1
        assert stats["status_advanced"] == 1
        row = connection.execute("SELECT status, city FROM edition").fetchone()
        assert tuple(row) == ("collected", "Lyon")
        fields = {
            row["field"]
            for row in connection.execute(
                "SELECT field FROM audit_event WHERE entity = 'series'"
            ).fetchall()
        }
        assert "name" in fields
        assert "status" in {
            row["field"]
            for row in connection.execute(
                "SELECT field FROM audit_event WHERE entity = 'edition'"
            ).fetchall()
        }
    finally:
        connection.close()


def test_sync_never_downgrades_collection_progress(db_path: Path, tmp_path: Path):
    registry_path = write_registry(tmp_path / "registry.yaml", status="collected")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        write_registry(tmp_path / "registry.yaml", status="discovered")
        stats = registry_mod.sync_registry(connection, registry_path)
        assert stats["status_advanced"] == 0
        assert connection.execute("SELECT status FROM edition").fetchone()[0] == "collected"
    finally:
        connection.close()


def test_merge_status_rules():
    assert registry_mod.merge_status("discovered", "collected") == "collected"
    assert registry_mod.merge_status("collected", "discovered") == "collected"
    assert registry_mod.merge_status("collected", "extracted") == "extracted"
    assert registry_mod.merge_status("extracted", "collected") == "extracted"
    assert registry_mod.merge_status("gone", "extracted") == "gone"
    assert registry_mod.merge_status("discovered", "gone") == "discovered"


def test_sync_real_registry_loads_all_registered_editions(db_path: Path, repo_root: Path):
    connection = connect(db_path)
    try:
        stats = registry_mod.sync_registry(
            connection, repo_root / "registry" / "conferences.yaml"
        )
        series_count = connection.execute("SELECT COUNT(*) FROM series").fetchone()[0]
        edition_count = connection.execute("SELECT COUNT(*) FROM edition").fetchone()[0]
        assert series_count == 60
        assert edition_count == 102
        assert stats["series_inserted"] == 60
        assert stats["editions_inserted"] == 102
        assert (
            connection.execute("PRAGMA foreign_key_check").fetchall() == []
        )
    finally:
        connection.close()


def test_registry_sync_cli(db_path: Path, tmp_path: Path, capsys):
    registry_path = write_registry(tmp_path / "registry.yaml")
    assert registry_mod.main(["--db", str(db_path), "--registry", str(registry_path)]) == 0
    assert "registry synced" in capsys.readouterr().out

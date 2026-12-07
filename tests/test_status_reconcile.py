"""Stage 1 status reconciliation: DB evidence, not the YAML, decides ``extracted``."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from collect import registry as registry_mod
from collect import status as status_mod
from schema import migrate as migrate_mod
from schema.audit import set_edition_status
from schema.db import connect

NOW = "2026-12-05T00:00:00+00:00"
SHA = "c" * 64


def write_registry(path: Path, *, status: str = "collected") -> Path:
    document = {
        "schema_version": 1,
        "settings": {"default_year": 2025},
        "series": [
            {
                "id": "test",
                "name": "Test Conference",
                "short_name": "TEST",
                "aliases": [],
                "notes": None,
                "editions": [
                    {
                        "id": "test-2026",
                        "year": 2026,
                        "status": status,
                        "program_url": "https://example.test/program",
                        "website_url": "https://example.test/",
                        "dates": {"start": "2026-06-01", "end": "2026-06-02"},
                        "source_family": "static_html",
                        "last_scanned_at": None,
                    }
                ],
            }
        ],
    }
    path.write_text(
        "# hand-edited registry comment\n" + yaml.safe_dump(document, sort_keys=False),
        encoding="utf-8",
    )
    return path


def add_evidence(connection, edition_id: str = "test-2026", papers: int = 1) -> None:
    connection.execute(
        "INSERT INTO raw_file (raw_file_id, edition_id, source_url, captured_at, sha256, "
        "storage_path, byte_size, fetch_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ("raw-1", edition_id, "https://example.test/program", NOW, SHA,
         f"data/raw/{edition_id}/{SHA}.html", 4000, "static"),
    )
    connection.execute(
        "INSERT INTO extraction_run (run_id, edition_id, raw_file_id, extractor_name, "
        "extractor_version, status, metrics_json, started_at, finished_at, error) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        ("run-1", edition_id, "raw-1", "extract.test", "0.1.0", "succeeded", "{}",
         NOW, NOW),
    )
    for index in range(papers):
        session_id = f"session-{index}"
        connection.execute(
            "INSERT INTO session (session_id, edition_id, raw_file_id, name, "
            "extractor_name, extractor_version, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (session_id, edition_id, "raw-1", f"Session {index}", "extract.test",
             "0.1.0", NOW),
        )
        connection.execute(
            "INSERT INTO paper (paper_id, session_id, raw_file_id, title, extractor_name, "
            "extractor_version, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (f"paper-{index}", session_id, "raw-1", f"Paper {index}", "extract.test",
             "0.1.0", NOW),
        )
    connection.commit()


def test_registry_never_asserts_extracted_without_evidence(tmp_path: Path):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="extracted")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        assert connection.execute("SELECT status FROM edition").fetchone()["status"] == "collected"
        # A resync still cannot promote it: extraction has no DB evidence yet.
        registry_mod.sync_registry(connection, registry_path)
        assert connection.execute("SELECT status FROM edition").fetchone()["status"] == "collected"
    finally:
        connection.close()


def test_resync_does_not_re_promote_demoted_edition(tmp_path: Path):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="extracted")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        set_edition_status(connection, "test-2026", "extracted")
        # A YAML-only extracted status cannot move a collected edition forward.
        set_edition_status(connection, "test-2026", "collected")
        registry_mod.sync_registry(connection, registry_path)
        assert connection.execute("SELECT status FROM edition").fetchone()["status"] == "collected"
    finally:
        connection.close()


def test_reconcile_demotes_unsupported_extracted_status(tmp_path: Path):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="collected")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        set_edition_status(connection, "test-2026", "extracted")
        result = status_mod.reconcile_extracted(
            connection, minimums={}, registry_path=registry_path
        )
        assert result["checked"] == 1
        assert result["kept"] == []
        assert result["demoted"][0]["edition_id"] == "test-2026"
        assert "no succeeded extraction_run" in result["demoted"][0]["reason"]
        assert connection.execute("SELECT status FROM edition").fetchone()["status"] == "collected"
        fields = {
            row["field"]
            for row in connection.execute(
                "SELECT field FROM audit_event WHERE entity = 'edition'"
            ).fetchall()
        }
        assert {"status", "status_reconciliation"} <= fields
    finally:
        connection.close()

    written = registry_path.read_text(encoding="utf-8")
    assert "status: collected" in written
    assert "# hand-edited registry comment" in written


def test_reconcile_keeps_extracted_editions_with_sufficient_evidence(tmp_path: Path):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="extracted")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        set_edition_status(connection, "test-2026", "extracted")
        add_evidence(connection, papers=3)
        result = status_mod.reconcile_extracted(
            connection, minimums={"test-2026": 3}, registry_path=registry_path
        )
        assert result["kept"] == ["test-2026"]
        assert result["demoted"] == []
        assert result["yaml_updated"] == []
    finally:
        connection.close()


def test_reconcile_demotes_when_paper_minimum_is_not_met(tmp_path: Path):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="extracted")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        set_edition_status(connection, "test-2026", "extracted")
        add_evidence(connection, papers=1)
        result = status_mod.reconcile_extracted(
            connection,
            minimums={"test-2026": 2},
            registry_path=registry_path,
            write_registry=False,
        )
        assert result["demoted"][0]["papers"] == 1
        assert "minimum 2" in result["demoted"][0]["reason"]
        assert connection.execute("SELECT status FROM edition").fetchone()["status"] == "collected"
    finally:
        connection.close()


def test_report_counts_evidence_and_flags_non_terminal(tmp_path: Path):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="collected")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
        add_evidence(connection)
        report = status_mod.edition_report(connection)
        assert len(report) == 1
        row = report[0]
        assert row["status"] == "collected"
        assert row["raw_files"] == 1
        assert row["succeeded_runs"] == 1
        assert row["papers"] == 1
        assert status_mod.summarize_statuses(report) == {"collected": 1}
        assert "test-2026" in status_mod.render_table(report)
    finally:
        connection.close()


def test_load_minimums_handles_missing_and_nested_yaml(tmp_path: Path):
    assert status_mod.load_minimums(tmp_path / "missing.yaml") == {}
    flat = tmp_path / "flat.yaml"
    flat.write_text("a-2026: 3\nb-2026: 1\n", encoding="utf-8")
    assert status_mod.load_minimums(flat) == {"a-2026": 3, "b-2026": 1}
    nested = tmp_path / "nested.yaml"
    nested.write_text("minimums:\n  a-2026: 5\n", encoding="utf-8")
    assert status_mod.load_minimums(nested) == {"a-2026": 5}
    broken = tmp_path / "broken.yaml"
    broken.write_text("- just\n- a list\n", encoding="utf-8")
    assert status_mod.load_minimums(broken) == {}


def test_set_registry_status_rejects_unknown_edition(tmp_path: Path):
    registry = write_registry(tmp_path / "registry.yaml")
    with pytest.raises(KeyError, match="not found in registry"):
        status_mod.set_registry_edition_status(registry, {"missing-2026": "collected"})


def test_main_prints_json_and_table(tmp_path: Path, capsys):
    db_path = tmp_path / "db.sqlite"
    migrate_mod.migrate(db_path)
    registry_path = write_registry(tmp_path / "registry.yaml", status="collected")
    connection = connect(db_path)
    try:
        registry_mod.sync_registry(connection, registry_path)
    finally:
        connection.close()

    assert status_mod.main([
        "--db", str(db_path), "--registry", str(registry_path),
        "--minimums", str(tmp_path / "none.yaml"), "--json",
    ]) == 0
    payload = yaml.safe_load(capsys.readouterr().out)
    assert payload["reconcile"]["checked"] == 0
    assert payload["report"][0]["edition_id"] == "test-2026"

    assert status_mod.main([
        "--db", str(db_path), "--registry", str(registry_path),
        "--minimums", str(tmp_path / "none.yaml"),
    ]) == 0
    out = capsys.readouterr().out
    assert "statuses: collected=1" in out
    assert "| `test-2026` | collected" in out

"""Stage 1 S1-02/S1-05: raw-file registration and terminal status driving."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from collect.archive import FetchResult, archive_page, write_run_report
from collect.register import drive_statuses, register_raw_files, write_evidence_artifact
from schema import migrate as migrate_mod
from schema.db import connect


def write_registry(path: Path, edition_id: str = "test-2026") -> Path:
    document = {
        "series": [
            {
                "id": "test",
                "name": "Test Conference",
                "short_name": "TEST",
                "aliases": [],
                "editions": [
                    {
                        "id": edition_id,
                        "year": 2026,
                        "status": "discovered",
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


@pytest.fixture
def connection(db_path: Path):
    conn = connect(db_path)
    yield conn
    conn.close()


def sync(connection, tmp_path: Path, edition_id: str = "test-2026") -> None:
    from collect.registry import sync_registry

    sync_registry(connection, write_registry(tmp_path / "registry.yaml", edition_id))


def add_page(archive: Path, edition_id: str, body: bytes, *, status: int = 200):
    result = FetchResult(
        url="https://example.test/program",
        final_url="https://example.test/program",
        http_status=status,
        content_type="text/html",
        body=body,
        captured_at="2026-12-05T00:00:00+00:00",
    )
    return archive_page(result, archive, edition_id, "program")


def test_register_raw_file_metadata(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    archived = add_page(archive, "test-2026", b"<html>" + b"x" * 3000 + b"</html>")
    stats = register_raw_files(connection, archive)
    assert stats == {"inserted": 1, "existing": 0, "skipped": 0}

    row = connection.execute("SELECT * FROM raw_file").fetchone()
    assert row["edition_id"] == "test-2026"
    assert row["source_url"] == "https://example.test/program"
    assert row["final_url"] == "https://example.test/program"
    assert row["captured_at"] == "2026-12-05T00:00:00+00:00"
    assert row["http_status"] == 200
    assert row["content_type"] == "text/html"
    assert row["sha256"] == archived.sha256
    assert row["storage_path"] == str(archived.storage_path)
    assert row["byte_size"] == len(b"<html>" + b"x" * 3000 + b"</html>")
    assert row["fetch_method"] == "static"
    assert row["headers_json"]


def test_register_deduplicates_identical_payloads(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    add_page(archive, "test-2026", b"<html>" + b"y" * 3000 + b"</html>")
    assert register_raw_files(connection, archive)["inserted"] == 1
    assert register_raw_files(connection, archive) == {
        "inserted": 0,
        "existing": 1,
        "skipped": 0,
    }
    assert connection.execute("SELECT COUNT(*) FROM raw_file").fetchone()[0] == 1


def test_changed_bytes_keep_both_payloads(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    add_page(archive, "test-2026", b"<html>" + b"a" * 3000 + b"</html>")
    add_page(archive, "test-2026", b"<html>" + b"b" * 3000 + b"</html>")
    assert register_raw_files(connection, archive)["inserted"] == 2
    assert connection.execute("SELECT COUNT(*) FROM raw_file").fetchone()[0] == 2


def test_drive_collected_with_usable_2xx_page(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    add_page(archive, "test-2026", b"<html>" + b"z" * 3000 + b"</html>")
    register_raw_files(connection, archive)
    stats = drive_statuses(connection, archive)
    assert stats["collected"] == 1
    row = connection.execute(
        "SELECT status, status_reason, status_evidence_raw_file_id FROM edition"
    ).fetchone()
    assert tuple(row) == ("collected", None, None)


def test_drive_collected_for_owner_supplied_pdf(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    # Owner-supplied files have no HTTP status; a real payload is still usable.
    add_page(archive, "test-2026", b"%PDF-1.4\n" + b"x" * 3000, status=None)
    register_raw_files(connection, archive)
    stats = drive_statuses(connection, archive)
    assert stats["collected"] == 1
    row = connection.execute("SELECT status FROM edition").fetchone()
    assert row["status"] == "collected"


def test_drive_gone_program_not_published_for_thin_page(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    add_page(archive, "test-2026", b"<html>empty</html>")
    register_raw_files(connection, archive)
    stats = drive_statuses(connection, archive)
    assert stats["gone"] == 1
    row = connection.execute(
        "SELECT status, status_reason, status_evidence_raw_file_id FROM edition"
    ).fetchone()
    assert row["status"] == "gone"
    assert row["status_reason"] == "program_not_published"
    assert row["status_evidence_raw_file_id"]


def test_drive_ignores_non_2xx_even_when_large(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    add_page(archive, "test-2026", b"<html>" + b"x" * 3000 + b"</html>", status=403)
    register_raw_files(connection, archive)
    stats = drive_statuses(connection, archive)
    assert stats["gone"] == 1
    row = connection.execute(
        "SELECT status, status_reason FROM edition"
    ).fetchone()
    assert tuple(row) == ("gone", "unreachable")


def test_drive_unreachable_writes_evidence_artifact(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    write_run_report(
        {
            "edition_id": "test-2026",
            "program_url": "https://example.test/program",
            "errors": [
                {
                    "url": "https://example.test/program",
                    "error": "URLError('Name or service not known')",
                }
            ],
        },
        archive,
        "test-2026",
    )
    stats = drive_statuses(connection, archive)
    assert stats["gone"] == 1
    row = connection.execute(
        "SELECT status, status_reason, status_evidence_raw_file_id FROM edition"
    ).fetchone()
    assert row["status"] == "gone"
    assert row["status_reason"] == "unreachable"
    evidence = connection.execute(
        "SELECT * FROM raw_file WHERE raw_file_id = ?",
        (row["status_evidence_raw_file_id"],),
    ).fetchone()
    assert evidence["content_type"] == "application/json"
    assert evidence["fetch_method"] == "api"
    assert Path(evidence["storage_path"]).is_file()


def test_drive_ignores_evidence_artifacts_on_rebuild(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    report = {
        "edition_id": "test-2026",
        "program_url": "https://example.test/program",
        "errors": [{"url": "https://example.test/program", "error": "HTTP 404 not found"}],
        "padding": "x" * 4000,
    }
    write_run_report(report, archive, "test-2026")
    # A large (>2000 B) evidence artifact with no HTTP status must never count as
    # a collected payload, and must not change the reason on a later rebuild.
    write_evidence_artifact(
        archive, "test-2026", source_url="https://example.test/program", report=report
    )
    register_raw_files(connection, archive)

    stats = drive_statuses(connection, archive)
    assert stats["gone"] == 1

    def outcome():
        row = connection.execute("SELECT status, status_reason FROM edition").fetchone()
        return tuple(row)

    assert outcome() == ("gone", "removed")

    connection.execute(
        "UPDATE edition SET status='discovered', status_reason=NULL, "
        "status_evidence_raw_file_id=NULL WHERE edition_id='test-2026'"
    )
    connection.commit()
    drive_statuses(connection, archive)
    assert outcome() == ("gone", "removed")


def test_drive_leaves_extracted_and_gone_untouched(connection, tmp_path: Path):
    sync(connection, tmp_path)
    connection.execute("UPDATE edition SET status = 'extracted'")
    connection.commit()
    archive = tmp_path / "raw"
    archive.mkdir()
    stats = drive_statuses(connection, archive)
    assert stats["unchanged"] == 1
    assert connection.execute("SELECT status FROM edition").fetchone()[0] == "extracted"


def test_drive_reports_editions_without_a_run(connection, tmp_path: Path):
    sync(connection, tmp_path)
    archive = tmp_path / "raw"
    archive.mkdir()
    stats = drive_statuses(connection, archive)
    assert stats["no_run"] == ["test-2026"]
    assert connection.execute("SELECT status FROM edition").fetchone()[0] == "discovered"


def test_register_cli(connection, tmp_path: Path, capsys):
    from collect import register as register_mod

    sync(connection, tmp_path)
    connection.close()
    archive = tmp_path / "raw"
    add_page(archive, "test-2026", b"<html>" + b"q" * 3000 + b"</html>")
    code = register_mod.main(
        ["--db", str(tmp_path / "conferences.sqlite"), "--archive-root", str(archive)]
    )
    assert code == 0
    out = capsys.readouterr().out
    assert "raw files:" in out
    assert "collected=1" in out

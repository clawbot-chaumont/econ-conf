"""Stage 2 audit gate checks extracted editions against DB evidence."""
from __future__ import annotations

from pathlib import Path

import yaml

from extract.audit import audit, main
from schema import migrate as migrate_mod
from schema.db import connect
from tests.test_views import seed


def build(tmp_path: Path) -> tuple[Path, Path]:
    db_path = tmp_path / "extract.sqlite"
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    seed(connection)
    connection.commit()
    connection.close()
    minimums = tmp_path / "minimums.yaml"
    minimums.write_text(yaml.safe_dump({"ed-2026": 1}))
    return db_path, minimums


def test_audit_flags_missing_successful_run(tmp_path: Path):
    db_path, minimums = build(tmp_path)
    result = audit(db_path, minimums)
    assert result["failures"][0]["reason"] == "no succeeded extraction_run"
    assert main(["--db", str(db_path), "--minimums", str(minimums)]) == 1


def test_audit_passes_with_run_and_minimum(tmp_path: Path):
    db_path, minimums = build(tmp_path)
    connection = connect(db_path)
    connection.execute(
        "INSERT INTO extraction_run (run_id, edition_id, raw_file_id, "
        "extractor_name, extractor_version, status, started_at) "
        "VALUES ('run', 'ed-2026', 'raw', 'x', '1', 'succeeded', "
        "'2026-12-05T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()
    result = audit(db_path, minimums)
    assert result["failures"] == []
    assert result["checked"][0]["papers"] == 1
    assert main(["--db", str(db_path), "--minimums", str(minimums)]) == 0

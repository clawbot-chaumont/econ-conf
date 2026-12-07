"""Stage 3 audit gate accepts documented reviews and fails real gaps."""
from __future__ import annotations

from pathlib import Path

import yaml

from normalize.audit import audit, main
from schema import migrate as migrate_mod
from schema.db import connect
from tests.test_views import seed


def build(tmp_path: Path) -> tuple[Path, Path]:
    db_path = tmp_path / "audit.sqlite"
    migrate_mod.migrate(db_path)
    connection = connect(db_path)
    seed(connection)
    connection.commit()
    connection.close()
    exceptions = tmp_path / "exceptions.yaml"
    exceptions.write_text(
        yaml.safe_dump({"version": 1, "exceptions": {"Local Place": "documented"}})
    )
    return db_path, exceptions


def test_audit_reports_documented_review(tmp_path: Path):
    db_path, exceptions = build(tmp_path)
    result = audit(db_path, exceptions)
    assert result["unmatched_author_rows"] == 0
    assert result["review"] == {"Local Place": 1}
    assert result["undocumented_review"] == []
    assert main(["--db", str(db_path), "--exceptions", str(exceptions)]) == 0


def test_audit_fails_undocumented_and_unmatched(tmp_path: Path):
    db_path, _ = build(tmp_path)
    empty = tmp_path / "empty.yaml"
    empty.write_text("version: 1\nexceptions: {}\n")
    assert audit(db_path, empty)["undocumented_review"] == ["Local Place"]
    assert main(["--db", str(db_path), "--exceptions", str(empty)]) == 1

    connection = connect(db_path)
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, affiliation_raw, position, extractor_name, extractor_version, "
        "extracted_at) VALUES ('pa9', 'paper', 'raw', 'Nobody', 'Nowhere', 9, 'x', '1', "
        "'2026-12-05T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()
    result = audit(db_path, empty)
    assert result["unmatched_author_rows"] == 1
    assert main(["--db", str(db_path), "--exceptions", str(empty)]) == 1

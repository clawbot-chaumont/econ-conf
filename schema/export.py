"""Stage 4 CSV export + manifest (Python standard library only).

Only approved matches are exported: ``affiliation_match.status IN ('auto','confirmed')``
and not superseded. Review/rejected rows and superseded rows never appear. Every CSV is
UTF-8, quoted, with a stable column order; the manifest records row counts and SHA-256
hashes.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from schema.db import DEFAULT_DB_PATH, connect

DEFAULT_OUT = Path("data/exports")
EXPORTS: dict[str, str] = {
    "editions.csv": (
        "SELECT edition_id, series_id, year, status, city, country, start_date, "
        "end_date, program_url, last_scanned_at FROM edition ORDER BY edition_id"
    ),
    "institutions.csv": (
        "SELECT i.institution_id, i.canonical_name, i.ror_id, i.ror_status, i.country, "
        "i.source FROM institution i WHERE EXISTS ("
        "  SELECT 1 FROM v_paper_author_institutions v "
        "  WHERE v.institution_id = i.institution_id"
        ") ORDER BY i.canonical_name, i.institution_id"
    ),
    "institution_aliases.csv": (
        "SELECT v.alias, v.institution_id, v.canonical_name, v.ror_id, v.ror_status, "
        "v.source FROM v_institution_aliases v WHERE EXISTS ("
        "  SELECT 1 FROM institutions_export i WHERE i.institution_id = v.institution_id"
        ") ORDER BY v.alias"
    ),
    "paper_authors.csv": (
        "SELECT series_id, edition_id, year, session_id, session_name, starts_at, room, "
        "paper_id, paper_title, paper_author_id, author_name_raw, position, is_presenter, "
        "role, affiliation_raw, institution_names, institution_ids, pending_review_matches "
        "FROM v_paper_authors ORDER BY edition_id, session_id, paper_id, position"
    ),
    "paper_author_institutions.csv": (
        "SELECT series_id, edition_id, year, session_id, session_name, paper_id, "
        "paper_title, paper_author_id, author_name_raw, position, is_presenter, role, "
        "affiliation_raw, method, confidence, institution_id, canonical_name, ror_id, "
        "ror_status FROM v_paper_author_institutions "
        "ORDER BY edition_id, session_id, paper_id, position, institution_id"
    ),
    "edition_summaries.csv": (
        "SELECT series_id, edition_id, year, status, sessions, papers, authorships, "
        "authors_with_approved_affiliations, approved_matches, distinct_institutions, "
        "ror_matched_institutions, unmatched_institutions "
        "FROM v_edition_summaries ORDER BY edition_id"
    ),
    "institution_papers.csv": (
        "SELECT institution_id, canonical_name, ror_id, ror_status, series_id, "
        "edition_id, year, session_id, session_name, paper_id, paper_title, "
        "paper_author_id, author_name_raw, position, is_presenter, role, affiliation_raw "
        "FROM v_institution_papers ORDER BY canonical_name, edition_id, paper_id, position"
    ),
    "paper_jel.csv": (
        "SELECT series_id, edition_id, year, session_id, session_name, paper_id, "
        "paper_title, authors, letter, code, code_description, score, letter_confidence, "
        "program_jel, program_jel_source, model, classified_at "
        "FROM v_paper_jel ORDER BY edition_id, session_id, paper_id"
    ),
}
FILTER_DESCRIPTION = (
    "affiliation_match.status IN ('auto','confirmed') and not superseded by a newer "
    "match; review/rejected and superseded rows excluded"
)


def _safe(value):
    if isinstance(value, str) and value[:1] in {"=", "+", "-", "@"}:
        return "'" + value
    return value


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _view_sql_hash(connection: sqlite3.Connection) -> str:
    rows = connection.execute(
        "SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name"
    ).fetchall()
    payload = "\n".join(row["sql"] or "" for row in rows)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def export_database(
    db_path: str | Path = DEFAULT_DB_PATH,
    out_dir: str | Path = DEFAULT_OUT,
) -> dict:
    out = Path(out_dir)
    tables = out / "tables"
    tables.mkdir(parents=True, exist_ok=True)
    connection = connect(db_path, readonly=True)
    try:
        # A temporary view over the approved institution set keeps aliases consistent.
        connection.execute(
            "CREATE TEMP VIEW institutions_export AS "
            "SELECT DISTINCT institution_id FROM v_paper_author_institutions"
        )
        files: list[dict] = []
        for name, sql in EXPORTS.items():
            path = tables / name
            cursor = connection.execute(sql)
            columns = [description[0] for description in cursor.description]
            rows = 0
            with path.open("w", newline="", encoding="utf-8") as stream:
                writer = csv.writer(stream, quoting=csv.QUOTE_ALL)
                writer.writerow(columns)
                for row in cursor:
                    writer.writerow([_safe(value) for value in row])
                    rows += 1
            files.append(
                {
                    "file": f"tables/{name}",
                    "rows": rows,
                    "sha256": _sha256(path),
                    "columns": columns,
                }
            )
        manifest = {
            "schema_version": "v0",
            "generated_at": datetime.now(UTC).isoformat(),
            "source_db": str(db_path),
            "filter": FILTER_DESCRIPTION,
            "view_sql_hash": _view_sql_hash(connection),
            "files": files,
        }
        (out / "manifest.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        return manifest
    finally:
        connection.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export approved tables to CSV.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args(argv)
    manifest = export_database(args.db, args.out)
    total = sum(item["rows"] for item in manifest["files"])
    print(f"exported {len(manifest['files'])} tables, {total} rows -> {args.out}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

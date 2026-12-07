"""Read-only query layer for the Stage 4 app (standard library only).

The Streamlit page is a thin layer over these functions so the search and export
contract can be tested without importing Streamlit. Only ``v_*`` views are queried;
those views expose approved (``auto``/``confirmed``, non-superseded) matches.
"""
from __future__ import annotations

import argparse
import csv
import io
import sqlite3
from pathlib import Path

from schema.db import DEFAULT_DB_PATH, connect

DEFAULT_YEAR = 2025
RESULT_COLUMNS = [
    "series_id",
    "edition_id",
    "year",
    "session_name",
    "paper_title",
    "authors",
    "affiliations",
    "institution_name",
    "ror_status",
]


def connect_readonly(db_path: str | Path = DEFAULT_DB_PATH) -> sqlite3.Connection:
    connection = connect(db_path, readonly=True)
    connection.execute("PRAGMA query_only = ON")
    return connection


def autocomplete(
    connection: sqlite3.Connection, text: str, *, limit: int = 20
) -> list[dict]:
    """Return institutions whose canonical name or alias contains ``text``."""
    needle = text.strip().casefold()
    if not needle:
        return []
    patterns = (f"{needle}%", f"% {needle}%")
    rows = connection.execute(
        "SELECT v.alias, v.institution_id, v.canonical_name, v.ror_id, v.ror_status "
        "FROM v_institution_aliases v "
        "WHERE (lower(v.alias) LIKE ? OR lower(v.alias) LIKE ? "
        "   OR lower(v.canonical_name) LIKE ? OR lower(v.canonical_name) LIKE ?) "
        "  AND EXISTS (SELECT 1 FROM v_paper_author_institutions x "
        "              WHERE x.institution_id = v.institution_id) "
        "UNION "
        "SELECT i.canonical_name, i.institution_id, i.canonical_name, i.ror_id, "
        "i.ror_status FROM institution i "
        "WHERE (lower(i.canonical_name) LIKE ? OR lower(i.canonical_name) LIKE ?) "
        "  AND EXISTS (SELECT 1 FROM v_paper_author_institutions x "
        "              WHERE x.institution_id = i.institution_id) "
        "ORDER BY canonical_name, alias LIMIT ?",
        (*patterns, *patterns, *patterns, limit),
    ).fetchall()
    seen: dict[str, dict] = {}
    for row in rows:
        seen.setdefault(
            row["institution_id"],
            {
                "institution_id": row["institution_id"],
                "canonical_name": row["canonical_name"],
                "ror_id": row["ror_id"],
                "ror_status": row["ror_status"],
                "matched_alias": row["alias"],
            },
        )
    return list(seen.values())


def resolve_institution(connection: sqlite3.Connection, text: str) -> dict | None:
    """Resolve an exact canonical name, alias, or institution id to one institution."""
    value = text.strip()
    if not value:
        return None
    row = connection.execute(
        "SELECT i.institution_id, i.canonical_name, i.ror_id, i.ror_status "
        "FROM institution i "
        "WHERE (i.institution_id = ? OR lower(i.canonical_name) = lower(?)) "
        "  AND EXISTS (SELECT 1 FROM v_paper_author_institutions x "
        "              WHERE x.institution_id = i.institution_id) "
        "ORDER BY (i.ror_status = 'matched') DESC LIMIT 1",
        (value, value),
    ).fetchone()
    if row is None:
        row = connection.execute(
            "SELECT i.institution_id, i.canonical_name, i.ror_id, i.ror_status "
            "FROM institution_alias ia JOIN institution i "
            "ON i.institution_id = ia.institution_id "
            "WHERE lower(ia.alias) = lower(?) "
            "  AND EXISTS (SELECT 1 FROM v_paper_author_institutions x "
            "              WHERE x.institution_id = i.institution_id) "
            "ORDER BY (i.ror_status = 'matched') DESC, i.canonical_name LIMIT 1",
            (value,),
        ).fetchone()
    if row is None:
        matches = autocomplete(connection, value, limit=2)
        return matches[0] if len(matches) == 1 else None
    return dict(row)


def available_years(connection: sqlite3.Connection) -> list[int]:
    rows = connection.execute(
        "SELECT DISTINCT year FROM v_edition_summaries ORDER BY year DESC"
    ).fetchall()
    return [row["year"] for row in rows]


def search(
    connection: sqlite3.Connection,
    institution_id: str,
    *,
    year: int | None = None,
    limit: int = 500,
) -> list[dict]:
    """Return one row per paper linked to ``institution_id``, grouped by paper."""
    params: list[object] = [institution_id]
    clause = ""
    if year is not None:
        clause = "AND year = ?"
        params.append(year)
    rows = connection.execute(
        "SELECT paper_id, series_id, edition_id, year, session_name, paper_title, "
        "canonical_name, ror_status FROM v_institution_papers "
        f"WHERE institution_id = ? {clause} "
        "ORDER BY year DESC, edition_id, session_name, paper_title "
        "LIMIT ?",
        (*params, limit),
    ).fetchall()
    if not rows:
        return []
    paper_ids = list(dict.fromkeys(row["paper_id"] for row in rows))
    marks = ",".join("?" for _ in paper_ids)
    authors: dict[str, list[sqlite3.Row]] = {}
    for row in connection.execute(
        "SELECT paper_id, author_name_raw, affiliation_raw, institution_names "
        f"FROM v_paper_authors WHERE paper_id IN ({marks}) "
        "ORDER BY paper_id, position",
        paper_ids,
    ):
        authors.setdefault(row["paper_id"], []).append(row)
    results: list[dict] = []
    seen_papers: set[str] = set()
    for row in rows:
        if row["paper_id"] in seen_papers:
            continue
        seen_papers.add(row["paper_id"])
        people = authors.get(row["paper_id"], [])
        results.append(
            {
                "series_id": row["series_id"],
                "edition_id": row["edition_id"],
                "year": row["year"],
                "session_name": row["session_name"],
                "paper_title": row["paper_title"],
                "authors": "; ".join(
                    dict.fromkeys(person["author_name_raw"] for person in people)
                ),
                "affiliations": "; ".join(
                    dict.fromkeys(
                        person["affiliation_raw"]
                        for person in people
                        if person["affiliation_raw"]
                    )
                ),
                "institution_name": row["canonical_name"],
                "ror_status": row["ror_status"],
            }
        )
    return results


def to_csv(rows: list[dict], columns: list[str] | None = None) -> str:
    columns = columns or RESULT_COLUMNS
    buffer = io.StringIO()
    writer = csv.DictWriter(
        buffer, fieldnames=columns, quoting=csv.QUOTE_ALL, extrasaction="ignore"
    )
    writer.writeheader()
    for row in rows:
        writer.writerow({column: _safe(row.get(column, "")) for column in columns})
    return buffer.getvalue()


def _safe(value):
    if isinstance(value, str) and value[:1] in {"=", "+", "-", "@"}:
        return "'" + value
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Query approved institution results.")
    parser.add_argument("institution")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--year", type=int)
    parser.add_argument("--csv", type=Path)
    args = parser.parse_args(argv)
    connection = connect_readonly(args.db)
    try:
        institution = resolve_institution(connection, args.institution)
        if institution is None:
            print("institution not found")
            return 1
        rows = search(connection, institution["institution_id"], year=args.year)
    finally:
        connection.close()
    if args.csv:
        args.csv.write_text(to_csv(rows), encoding="utf-8")
        print(f"wrote {len(rows)} rows -> {args.csv}")
    else:
        for row in rows:
            print(f"{row['year']} {row['edition_id']}: {row['paper_title']}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

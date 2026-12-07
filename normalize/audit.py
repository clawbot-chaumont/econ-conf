"""Stage 3 gate: every non-null affiliation has a current match, reviews documented.

Run after ``python -m normalize.run``. Fails when an author/raw pair has no current
match, or when a current ``review`` string is not in the documented exception list.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import yaml

from schema.db import DEFAULT_DB_PATH, connect

DEFAULT_EXCEPTIONS = Path("tests/fixtures/review_exceptions.yaml")
CURRENT = (
    "NOT EXISTS (SELECT 1 FROM affiliation_match newer "
    "WHERE newer.supersedes = am.affiliation_match_id)"
)


def audit(
    db_path: str | Path = DEFAULT_DB_PATH,
    exceptions_path: str | Path = DEFAULT_EXCEPTIONS,
) -> dict:
    document = yaml.safe_load(Path(exceptions_path).read_text(encoding="utf-8")) or {}
    exceptions = set((document.get("exceptions") or {}).keys())
    connection = connect(db_path, readonly=True)
    try:
        unmatched = connection.execute(
            "SELECT COUNT(*) FROM paper_author pa "
            "WHERE pa.affiliation_raw IS NOT NULL AND TRIM(pa.affiliation_raw) != '' "
            "AND NOT EXISTS (SELECT 1 FROM affiliation_match am "
            "                WHERE am.paper_author_id = pa.paper_author_id "
            "                AND am.affiliation_raw = pa.affiliation_raw "
            f"                AND {CURRENT})"
        ).fetchone()[0]
        review_rows = connection.execute(
            "SELECT am.affiliation_raw, COUNT(*) AS n FROM affiliation_match am "
            f"WHERE am.status = 'review' AND {CURRENT} "
            "GROUP BY am.affiliation_raw ORDER BY n DESC"
        ).fetchall()
        review_strings = {row["affiliation_raw"] for row in review_rows}
        undocumented = sorted(review_strings - exceptions)
        stale_exceptions = sorted(exceptions - review_strings)
        status_counts = {
            row["status"]: row["count"]
            for row in connection.execute(
                "SELECT am.status, COUNT(*) AS count FROM affiliation_match am "
                f"WHERE {CURRENT} GROUP BY am.status"
            ).fetchall()
        }
        flag_counts = {
            row["ror_status"]: row["count"]
            for row in connection.execute(
                "SELECT ror_status, COUNT(*) AS count FROM institution GROUP BY ror_status"
            ).fetchall()
        }
        matches = connection.execute(
            f"SELECT COUNT(*) FROM affiliation_match am WHERE {CURRENT}"
        ).fetchone()[0]
        return {
            "unmatched_author_rows": unmatched,
            "matches": matches,
            "status_counts": status_counts,
            "institution_flags": flag_counts,
            "review": {row["affiliation_raw"]: row["n"] for row in review_rows},
            "undocumented_review": undocumented,
            "stale_exceptions": stale_exceptions,
        }
    finally:
        connection.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Audit Stage 3 affiliation coverage.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--exceptions", default=str(DEFAULT_EXCEPTIONS))
    args = parser.parse_args(argv)
    result = audit(args.db, args.exceptions)
    print(
        f"matches={result['matches']} statuses={result['status_counts']} "
        f"flags={result['institution_flags']}"
    )
    print(f"unmatched author rows={result['unmatched_author_rows']}")
    for raw, count in result["review"].items():
        print(f"  review {count}x {raw}")
    failures = False
    if result["unmatched_author_rows"]:
        print("FAIL: every non-null affiliation must have a current match")
        failures = True
    if result["undocumented_review"]:
        print(f"FAIL: undocumented review strings: {result['undocumented_review']}")
        failures = True
    if result["stale_exceptions"]:
        print(
            "NOTE: exceptions no longer in the queue: "
            f"{result['stale_exceptions']}"
        )
    return 1 if failures else 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

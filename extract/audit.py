"""Stage 2 quality gate over the current database.

Fails when an ``extracted`` edition has no succeeded ``extraction_run`` or fewer papers
than its hand-verified minimum. This is the DB-evidence check that makes a green
``make stage2-check`` meaningful.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from extract.cli import DEFAULT_MINIMUMS, load_minimum
from schema.db import DEFAULT_DB_PATH, connect


def audit(db_path: str | Path = DEFAULT_DB_PATH, minimums: str | Path = DEFAULT_MINIMUMS) -> dict:
    connection = connect(db_path, readonly=True)
    try:
        rows = connection.execute(
            "SELECT e.edition_id, "
            "(SELECT COUNT(*) FROM extraction_run er WHERE er.edition_id = e.edition_id "
            "AND er.status = 'succeeded') AS runs, "
            "(SELECT COUNT(*) FROM paper p JOIN session s ON s.session_id = p.session_id "
            "WHERE s.edition_id = e.edition_id) AS papers "
            "FROM edition e WHERE e.status = 'extracted' ORDER BY e.edition_id"
        ).fetchall()
        failures: list[dict] = []
        checked: list[dict] = []
        for row in rows:
            minimum = load_minimum(minimums, row["edition_id"])
            item = {
                "edition_id": row["edition_id"],
                "runs": row["runs"],
                "papers": row["papers"],
                "minimum": minimum,
            }
            checked.append(item)
            if row["runs"] < 1:
                failures.append({**item, "reason": "no succeeded extraction_run"})
            elif row["papers"] < minimum:
                failures.append(
                    {**item, "reason": f"papers {row['papers']} < minimum {minimum}"}
                )
        counts = {
            row["status"]: row["count"]
            for row in connection.execute(
                "SELECT status, COUNT(*) AS count FROM edition GROUP BY status"
            ).fetchall()
        }
        return {"checked": checked, "failures": failures, "statuses": counts}
    finally:
        connection.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Audit extracted editions against DB evidence.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--minimums", default=str(DEFAULT_MINIMUMS))
    args = parser.parse_args(argv)
    result = audit(args.db, args.minimums)
    print(
        "statuses: "
        + ", ".join(f"{key}={value}" for key, value in sorted(result["statuses"].items()))
    )
    for item in result["checked"]:
        print(
            f"  {item['edition_id']}: {item['papers']} papers "
            f"(min {item['minimum']}), {item['runs']} succeeded run(s)"
        )
    for failure in result["failures"]:
        print(
            f"FAIL {failure['edition_id']}: {failure['reason']}",
            file=sys.stderr,
        )
    return 1 if result["failures"] else 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

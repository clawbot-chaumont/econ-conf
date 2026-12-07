"""Read-only candidate audit for current local-unmatched institutions.

For every unmatched institution in an edition, search the local ROR snapshot using
all structured names (display, labels, aliases, acronyms), transliteration variants
and country context. This never writes or merges; it is a review queue helper.

Usage::

    python -m normalize.candidates --edition eea-2026
"""
from __future__ import annotations

import argparse

from normalize.matcher import resolve
from normalize.ror import DEFAULT_ROR_CSV, RorIndex
from schema.db import DEFAULT_DB_PATH, connect

ROWS_SQL = """
SELECT i.canonical_name AS raw,
       COUNT(DISTINCT v.paper_id) AS papers,
       COUNT(DISTINCT v.paper_author_id) AS author_rows
FROM v_paper_author_institutions AS v
JOIN institution AS i ON i.institution_id = v.institution_id
WHERE v.edition_id = ? AND i.ror_status = 'unmatched'
GROUP BY i.institution_id
ORDER BY author_rows DESC, papers DESC, i.canonical_name
LIMIT ?
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--ror-csv", default=str(DEFAULT_ROR_CSV))
    parser.add_argument("--edition", default="eea-2026")
    parser.add_argument("--limit", type=int, default=25)
    parser.add_argument("--candidates", type=int, default=5)
    parser.add_argument("--min-score", type=float, default=0.55)
    args = parser.parse_args(argv)

    index = RorIndex.build(args.ror_csv)
    connection = connect(args.db, readonly=True)
    try:
        rows = connection.execute(ROWS_SQL, (args.edition, args.limit)).fetchall()
    finally:
        connection.close()

    for row in rows:
        raw = row["raw"]
        print(
            f"{raw}  ({row['papers']} papers / {row['author_rows']} author rows)"
        )
        resolution = resolve(raw, index)
        if resolution.ror_status == "matched" and resolution.institutions:
            names = ", ".join(item.name for item in resolution.institutions)
            print(f"  NOW MATCHES: {names} (run normalize.run --refresh-unmatched)")
        candidates = index.search(raw, limit=args.candidates, min_score=args.min_score)
        if not candidates:
            print("  no candidate above threshold")
        for score, institution, _name in candidates:
            print(
                f"  {score:.3f}  {institution.name} "
                f"({institution.ror_id}) [{institution.country}]"
            )
        print()
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

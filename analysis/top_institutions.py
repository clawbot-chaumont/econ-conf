"""Render a horizontal bar chart of the most represented institutions at an edition.

Reads only the approved-only SQLite views (``v_paper_author_institutions``) with a
read-only connection. The database is never written to.

Example::

    python analysis/top_institutions.py --edition eea-2026
"""
from __future__ import annotations

import argparse
import sqlite3
import textwrap
from datetime import date
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Patch

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "data" / "conferences.sqlite"
DEFAULT_OUT_DIR = ROOT / "data" / "analysis"

ROWS_SQL = """
SELECT i.institution_id,
       i.canonical_name,
       i.ror_status,
       i.country,
       COUNT(DISTINCT v.paper_id) AS papers,
       COUNT(DISTINCT v.paper_author_id) AS author_slots
FROM v_paper_author_institutions AS v
JOIN institution AS i ON i.institution_id = v.institution_id
WHERE v.edition_id = ?
GROUP BY i.institution_id
ORDER BY papers DESC, author_slots DESC, i.canonical_name ASC
"""

EDITION_SQL = """
SELECT se.name, se.short_name, e.year, e.city, e.country, e.start_date, e.end_date
FROM edition AS e
JOIN series AS se ON se.series_id = e.series_id
WHERE e.edition_id = ?
"""

TOTALS_SQL = """
SELECT (SELECT COUNT(*) FROM paper AS p
        JOIN session AS s ON s.session_id = p.session_id
        WHERE s.edition_id = :edition) AS papers,
       (SELECT COUNT(*) FROM paper_author AS pa
        JOIN paper AS p ON p.paper_id = pa.paper_id
        JOIN session AS s ON s.session_id = p.session_id
        WHERE s.edition_id = :edition) AS author_slots,
       (SELECT COUNT(DISTINCT v.paper_author_id)
        FROM v_paper_author_institutions AS v
        WHERE v.edition_id = :edition) AS matched_author_slots,
       (SELECT COUNT(DISTINCT v.institution_id)
        FROM v_paper_author_institutions AS v
        WHERE v.edition_id = :edition) AS institutions
"""

MATCHED_COLOR = "#2f5d8a"
UNMATCHED_COLOR = "#c97b2e"


def connect_readonly(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(f"file:{path.resolve()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def format_dates(start: str | None, end: str | None) -> str:
    if not start:
        return ""
    first = date.fromisoformat(start)
    last = date.fromisoformat(end) if end else first
    header = f"{first.day}–{last.day} {last:%b %Y}" if first.month == last.month else (
        f"{first.day} {first:%b} – {last.day} {last:%b %Y}"
    )
    return header


def short_label(name: str, width: int = 58) -> str:
    if len(name) <= width:
        return name
    return textwrap.shorten(name, width=width, placeholder="…")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--edition", default="eea-2026", help="edition_id to analyse")
    parser.add_argument("--top", type=int, default=20, help="number of institutions")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="SQLite database")
    parser.add_argument("--out", type=Path, help="output PNG path")
    parser.add_argument("--dpi", type=int, default=200, help="PNG resolution")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if not args.db.is_file():
        raise SystemExit(f"database not found: {args.db}")

    with connect_readonly(args.db) as connection:
        edition = connection.execute(EDITION_SQL, (args.edition,)).fetchone()
        if edition is None:
            raise SystemExit(f"unknown edition: {args.edition}")
        rows = connection.execute(ROWS_SQL, (args.edition,)).fetchall()[: args.top]
        totals = connection.execute(TOTALS_SQL, {"edition": args.edition}).fetchone()

    if not rows:
        raise SystemExit(f"no approved affiliations for {args.edition}")

    out = args.out or DEFAULT_OUT_DIR / f"{args.edition}_top_institutions.png"
    out.parent.mkdir(parents=True, exist_ok=True)

    names = [short_label(row["canonical_name"]) for row in rows]
    papers = [row["papers"] for row in rows]
    colors = [
        MATCHED_COLOR if row["ror_status"] == "matched" else UNMATCHED_COLOR
        for row in rows
    ]
    positions = list(range(len(rows)))

    fig = plt.figure(figsize=(11.5, 8.6))
    ax = fig.add_axes([0.38, 0.13, 0.55, 0.68])

    ax.barh(positions, papers, color=colors, height=0.72, zorder=3)
    ax.invert_yaxis()
    ax.set_yticks(positions, names)
    ax.tick_params(axis="y", length=0, labelsize=9.5)
    ax.tick_params(axis="x", labelsize=9)
    ax.set_xlabel("Papers presented (distinct papers with an affiliated author)", fontsize=9.5)
    ax.xaxis.grid(True, color="#d9d9d9", linewidth=0.8, zorder=0)
    ax.set_axisbelow(True)
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_color("#b0b0b0")
    ax.set_xlim(0, max(papers) * 1.14)

    for position, value in zip(positions, papers):
        ax.text(value + max(papers) * 0.015, position, str(value), va="center", fontsize=9)

    handles = [Patch(facecolor=MATCHED_COLOR, label="ROR-matched institution")]
    if any(row["ror_status"] != "matched" for row in rows):
        handles.append(Patch(facecolor=UNMATCHED_COLOR, label="Local / ROR-unmatched"))
    ax.legend(handles=handles, loc="lower right", frameon=False, fontsize=9)

    dates = format_dates(edition["start_date"], edition["end_date"])
    venue = ", ".join(part for part in (edition["city"], edition["country"]) if part)
    subtitle = " · ".join(part for part in (edition["name"], venue, dates) if part)
    fig.text(
        0.04,
        0.955,
        f"{edition['short_name']} {edition['year']} — most represented institutions",
        fontsize=18,
        fontweight="bold",
        color="#1a1a1a",
    )
    fig.text(0.04, 0.925, subtitle, fontsize=10.5, color="#555555")

    matched_share = 100 * totals["matched_author_slots"] / totals["author_slots"]
    fig.text(
        0.04,
        0.055,
        f"Showing top {len(rows)} of {totals['institutions']} institutions. "
        f"{totals['papers']:,} papers · {totals['author_slots']:,} author slots, "
        f"{totals['matched_author_slots']:,} with an approved affiliation "
        f"({matched_share:.0f}%).",
        fontsize=8.5,
        color="#555555",
    )
    unmatched_note = (
        "Amber names are local institutions not matched to ROR and are shown as captured."
        if any(row["ror_status"] != "matched" for row in rows)
        else "All institutions shown are matched to ROR."
    )
    fig.text(
        0.04,
        0.032,
        "Source: data/conferences.sqlite, approved matches only (auto/confirmed). "
        + unmatched_note,
        fontsize=8,
        color="#777777",
    )

    fig.savefig(out, dpi=args.dpi, facecolor="white")
    plt.close(fig)

    print(f"{'institution':<70} {'papers':>6} {'authors':>7}  ror_status")
    for row in rows:
        print(
            f"{short_label(row['canonical_name'], 68):<70} {row['papers']:>6} "
            f"{row['author_slots']:>7}  {row['ror_status']}"
        )
    print(f"\nwrote {out}")


if __name__ == "__main__":
    main()

"""Deterministic, offline JEL classification for rows the model run could not use.

The three-stage model classifier (``classify.pipeline``) is the primary path. A
small number of extracted rows are not research papers at all (bare job-market or
panel speaker names, whose "title" is a person) or are short posters the model batch
never reached. These are assigned a conservative inferred code from the bundled AEA
taxonomy, recorded exactly like any other classification so the append-only
``paper_jel`` table, export and JEL views stay complete and traceable.

The rules are an explicit, reviewable table keyed by ``paper_id``. A row is only
written when its code exists in the taxonomy; every write states letter, code,
group description and a fixed ``model`` marker so the inference is visible.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from classify.persist import save_rows
from classify.taxonomy import Taxonomy

INFERRED_MODEL = "rule/inferred-jel-v1"

# paper_id -> (3-character code, reason)
INFERRED_CODES: dict[str, tuple[str, str]] = {
    # AEA 2026 — model batch never reached these short poster/session rows.
    "paper_9c9b486d66ba180d78d7": ("O33", "Memory/generative AI as a technology → diffusion"),
    "paper_78c3ab608bd33f989c07": ("G22", "Insurance costs for commercial property"),
    "paper_f0b7391de126bee1fc9a": ("O33", "Social learning and energy-efficient motor adoption"),
    "paper_c37073aabfbd66a0caac": ("D01", "Theory of complexity aversion (micro behavior)"),
    # EEA 2026 — "title" is a person name (job market / panel speaker slots).
    # A00 (General) is not a level-3 code; A1 (General Economics) is the honest
    # "no discernible research topic" assignment for these artefact rows.
    "paper_f0c3caf8d5438856d2ed": ("A10", "Bare speaker name; job-market slot"),
    "paper_90c6dfaa34a705d6d35f": ("A10", "Bare speaker name; job-market slot"),
    "paper_a6f208acb660c4311211": ("A10", "Bare speaker name; ESM defence panel"),
    "paper_26d0bab06827b5255cac": ("A10", "Bare speaker name; ESM defence panel"),
    "paper_a4c14ffcda64a155419f": ("A10", "Bare speaker name; ESM defence panel"),
    "paper_824c0007c4dbaa82006a": ("A10", "Bare speaker name; competition/regulation session"),
    "paper_919185808d76622cea74": ("A10", "Bare speaker name; EEA-ECB monetary panel"),
    "paper_77fa99dacf4b35e11fb9": ("A10", "Bare speaker name; experiments session"),
    "paper_6e3651a4f609c120f8d5": ("A10", "Bare speaker name; open-economy Ireland session"),
    # RES 2026 — poster titles the model batch missed.
    "paper_9e9a77f574177a5be6d2": ("G21", "Invoice digitisation and small-business credit"),
    "paper_eae9bed200948f6b0858": ("Q56", "Video games and pro-environmental behaviour"),
    # WEAI 2026 — finance forecasts the model batch missed.
    "paper_508b811da3557c891a35": ("G17", "Forecasting and portfolio allocation to G10 ETFs"),
    "paper_3a9aa6890bf27663faeb": ("F41", "Geopolitical risk and supply shocks in open economies"),
}


def _rows(database: Path | str, taxonomy: Taxonomy) -> list[dict]:
    connection = sqlite3.connect(f"file:{database}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        missing = {
            row["paper_id"]: row
            for row in connection.execute(
                "SELECT p.paper_id, s.edition_id, p.title, s.name "
                "FROM paper p JOIN session s ON s.session_id = p.session_id "
                "WHERE NOT EXISTS (SELECT 1 FROM v_current_paper_jel j "
                "                  WHERE j.paper_id = p.paper_id)"
            )
        }
    finally:
        connection.close()

    unknown = sorted(set(INFERRED_CODES) - set(missing))
    if unknown:
        raise SystemExit(
            f"inferred codes target papers that are already classified "
            f"or missing from the database: {unknown}"
        )

    now = datetime.now(UTC).isoformat(timespec="seconds")
    rows: list[dict] = []
    for paper_id, (code, _reason) in INFERRED_CODES.items():
        row = missing.get(paper_id)
        if row is None:
            raise SystemExit(f"paper {paper_id} not found in the database")
        letter = code[0]
        if not taxonomy.has_code(code):
            raise SystemExit(f"code {code} is not in the bundled JEL taxonomy")
        rows.append(
            {
                "paper_id": paper_id,
                "edition_id": row["edition_id"],
                "title": row["title"] or "",
                "session": row["name"] or "",
                "program_jel": "",
                "program_jel_source": "",
                "letter": letter,
                "code": code,
                "code_description": taxonomy.code_meaning(code),
                "letter_confidence": "",
                "code_confidence": "",
                "model": INFERRED_MODEL,
                "classified_at": now,
            }
        )
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Persist deterministic inferred JEL codes for known gaps."
    )
    parser.add_argument("--database", default="data/conferences.sqlite")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--only-if-no-key",
        action="store_true",
        help=(
            "Skip when AI_GATEWAY_API_KEY is set: the rules are an offline fallback "
            "and must never replace a model decision."
        ),
    )
    args = parser.parse_args(argv)
    if args.only_if_no_key and os.environ.get("AI_GATEWAY_API_KEY"):
        print("AI_GATEWAY_API_KEY is set; run the model classifier, skipping inferred rules")
        return 0
    taxonomy = Taxonomy.load()
    rows = _rows(args.database, taxonomy)
    for row in rows:
        print(f"{row['paper_id']} {row['edition_id']} {row['code']} {row['title'][:60]}")
    if args.dry_run:
        return 0
    inserted = save_rows(rows, args.database)
    print(f"inserted {inserted} inferred classifications")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

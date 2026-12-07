"""Command-line entry point: ``python -m classify``."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from classify.client import DEFAULT_BASE_URL, DEFAULT_MODEL, DecisionClient
from classify.persist import load_jsonl, save_rows
from classify.pipeline import (
    apply_program_jel,
    classify_papers,
    load_papers,
)
from classify.program_jel import harvest_aea, load_csv
from classify.taxonomy import Taxonomy


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m classify",
        description=(
            "Classify conference papers into one JEL code using a three-stage decision "
            "(letter, level-2 group, then the 3-character code) on the Vercel AI Gateway."
        ),
    )
    parser.add_argument("--database", default="data/conferences.sqlite")
    parser.add_argument(
        "--editions",
        help="Comma-separated edition ids to classify (default: all).",
    )
    parser.add_argument("--limit", type=int, help="Only the first N papers.")
    parser.add_argument("--batch-size", type=int, default=20)
    parser.add_argument("--out-dir", default="data/jel")
    parser.add_argument("--taxonomy", help="Path to jel_codes.json (default: bundled).")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL)
    parser.add_argument("--api-key", help="Defaults to AI_GATEWAY_API_KEY.")
    parser.add_argument("--program-jel-csv", help="CSV with paper_id,jel hints.")
    parser.add_argument(
        "--harvest-aea",
        action="store_true",
        help="Read JEL hints from archived AEA paper pages.",
    )
    parser.add_argument("--raw-root", default="data/raw")
    parser.add_argument("--max-input-tokens", type=int, default=30_000)
    parser.add_argument("--input-price", type=float, default=0.01, help="$ per 1M input tokens.")
    parser.add_argument("--dry-run", action="store_true", help="Estimate size and cost only.")
    parser.add_argument(
        "--persist",
        dest="persist",
        action="store_true",
        help="Write results to the append-only paper_jel table (default).",
    )
    parser.add_argument("--no-persist", dest="persist", action="store_false")
    parser.set_defaults(persist=True)
    parser.add_argument(
        "--persist-only",
        action="store_true",
        help="Persist the existing JSONL to paper_jel without calling the model.",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Ignore existing classifications and redo every paper.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    taxonomy = Taxonomy.load(args.taxonomy) if args.taxonomy else Taxonomy.load()

    editions = None
    if args.editions:
        editions = [item.strip() for item in args.editions.split(",") if item.strip()]

    if args.persist_only:
        jsonl_path = Path(args.out_dir) / "classifications.jsonl"
        if not jsonl_path.exists():
            print(f"no classifications at {jsonl_path}", file=sys.stderr)
            return 1
        rows = load_jsonl(jsonl_path)
        if editions:
            rows = [row for row in rows if row.get("edition_id") in editions]
        inserted = save_rows(rows, args.database)
        print(f"persisted {inserted} new classifications to {args.database}")
        return 0

    papers = load_papers(args.database, editions=editions, limit=args.limit)
    if not papers:
        print("no papers found", file=sys.stderr)
        return 1

    hints: dict[str, tuple[str, str]] = {}
    if args.program_jel_csv:
        hints.update(load_csv(args.program_jel_csv))
    if args.harvest_aea:
        hints.update(harvest_aea(args.raw_root, papers))
    papers = apply_program_jel(papers, hints)

    if args.dry_run:
        classify_papers(
            papers,
            taxonomy,
            client=None,
            batch_size=args.batch_size,
            out_dir=args.out_dir,
            resume=not args.no_resume,
            database=args.database,
            max_input_tokens=args.max_input_tokens,
            input_price_per_mtok=args.input_price,
            dry_run=True,
        )
        return 0

    with DecisionClient(
        api_key=args.api_key,
        base_url=args.base_url,
        model=args.model,
    ) as client:
        rows = classify_papers(
            papers,
            taxonomy,
            client=client,
            batch_size=args.batch_size,
            out_dir=args.out_dir,
            resume=not args.no_resume,
            database=args.database,
            persist=args.persist,
            max_input_tokens=args.max_input_tokens,
            input_price_per_mtok=args.input_price,
        )
    print(f"classified {len(rows)} papers")
    print(f"usage: {client.total_usage}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

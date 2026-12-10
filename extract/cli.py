"""``python -m extract --edition <id>``: build a Document and persist it (Stage 2).

The command is offline: it reads the registry YAML and archived raw files (through the
family extractor outputs) and writes SQLite rows. It never fetches a URL.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import yaml

from extract.persist import persist_document
from extract.router import EDITION_ADAPTERS, build_document, family_for
from schema.audit import set_edition_status
from schema.db import DEFAULT_DB_PATH, connect

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
DEFAULT_MINIMUMS = Path("tests/fixtures/extraction_minimums.yaml")


def load_edition(registry_path: str | Path, edition_id: str) -> dict:
    registry = yaml.safe_load(Path(registry_path).read_text(encoding="utf-8"))
    for series in registry.get("series", []):
        for edition in series.get("editions", []):
            if edition.get("id") == edition_id:
                return edition
    raise SystemExit(f"unknown edition id: {edition_id}")


def load_minimum(path: str | Path, edition_id: str, default: int = 1) -> int:
    candidate = Path(path)
    if not candidate.is_file():
        return default
    document = yaml.safe_load(candidate.read_text(encoding="utf-8")) or {}
    values = document.get("minimums", document) if isinstance(document, dict) else {}
    if not isinstance(values, dict):
        return default
    value = values.get(edition_id)
    return int(value) if value is not None else default


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract one registered edition offline.")
    parser.add_argument("--edition", required=True)
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    parser.add_argument("--minimums", default=str(DEFAULT_MINIMUMS))
    parser.add_argument(
        "--published",
        default=None,
        help="published JSON envelope (default: registry legacy.published_json)",
    )
    parser.add_argument(
        "--conftool-dir",
        default=None,
        help="directory of per-session Conftool JSON (default: data/outputs/<edition>)",
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    edition = load_edition(args.registry, args.edition)
    family = family_for(edition)
    legacy = edition.get("legacy") or {}
    published = args.published or legacy.get("published_json")
    conftool_dir = args.conftool_dir or f"data/outputs/{args.edition}"
    # Registered per-edition adapters read the archived raw files directly and need
    # no published JSON envelope.
    if (
        args.edition not in EDITION_ADAPTERS
        and family != "conftool"
        and not published
    ):
        print(f"{args.edition}: no published output to read")
        return 1

    connection = connect(args.db)
    try:
        document = build_document(
            connection,
            edition_id=args.edition,
            family=family,
            published_path=published,
            conftool_dir=conftool_dir,
        )
        if args.dry_run:
            errors = document.validate()
            result = {
                "status": "valid" if not errors else "failed",
                "errors": errors,
                "counts": document.counts(),
                "canonical_hash": document.canonical_hash(),
            }
        else:
            result = persist_document(connection, document)
            result["counts"] = document.counts()
            result["canonical_hash"] = document.canonical_hash()
            if result["status"] == "succeeded":
                minimum = load_minimum(args.minimums, args.edition)
                if result["counts"]["papers"] >= minimum:
                    current = connection.execute(
                        "SELECT status FROM edition WHERE edition_id = ?",
                        (args.edition,),
                    ).fetchone()
                    if current and current["status"] != "extracted":
                        set_edition_status(connection, args.edition, "extracted")
                else:
                    result["status"] = "below_minimum"
                    result["minimum_papers"] = minimum
    finally:
        connection.close()

    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print(
            f"{args.edition}: {result['status']} "
            f"({result['counts']['papers']} papers, "
            f"{result['counts']['authors']} author rows)"
        )
        for error in result.get("errors") or []:
            print(f"  ERROR: {error}")
    return 0 if result["status"] in {"valid", "succeeded"} else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

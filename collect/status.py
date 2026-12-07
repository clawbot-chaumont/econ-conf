"""Edition status reconciliation against DB evidence (Stage 1 closeout).

The registry YAML may claim an edition is ``extracted`` from legacy output. Stage 2
only earns that status from database evidence: a succeeded ``extraction_run`` plus at
least the edition's minimum paper count. This module demotes unsupported statuses,
audits the change and (optionally) writes the demotion back to the YAML so the next
``make db-sync`` cannot re-promote it. ``collect.registry`` also consults
:func:`has_extraction_evidence`, so the DB is the final authority either way.

Usage::

    python -m collect.status                 # reconcile + per-edition report
    python -m collect.status --no-yaml-write # report only
    python -m collect.status --json          # machine-readable report
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
from pathlib import Path

import yaml

from schema.audit import record_event, set_edition_status
from schema.db import DEFAULT_DB_PATH, connect

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
DEFAULT_MINIMUMS = Path("tests/fixtures/extraction_minimums.yaml")
DEFAULT_MINIMUM_PAPERS = 1
RECONCILE_ACTOR = "reconcile-status"


def load_minimums(path: str | Path = DEFAULT_MINIMUMS) -> dict[str, int]:
    """Return per-edition minimum paper counts, or an empty mapping when absent."""
    candidate = Path(path)
    if not candidate.is_file():
        return {}
    document = yaml.safe_load(candidate.read_text(encoding="utf-8")) or {}
    if not isinstance(document, dict):
        return {}
    values = document.get("minimums", document)
    if not isinstance(values, dict):
        return {}
    return {str(key): int(value) for key, value in values.items() if value is not None}


def has_extraction_evidence(
    connection: sqlite3.Connection,
    edition_id: str,
    minimum_papers: int = DEFAULT_MINIMUM_PAPERS,
) -> tuple[bool, dict[str, object]]:
    """Return whether ``edition_id`` has a succeeded run and enough paper rows."""
    run = connection.execute(
        "SELECT run_id, status, metrics_json, finished_at FROM extraction_run "
        "WHERE edition_id = ? AND status = 'succeeded' "
        "ORDER BY finished_at DESC, run_id DESC LIMIT 1",
        (edition_id,),
    ).fetchone()
    papers = connection.execute(
        "SELECT COUNT(*) FROM paper p "
        "JOIN session s ON s.session_id = p.session_id "
        "WHERE s.edition_id = ?",
        (edition_id,),
    ).fetchone()[0]
    detail = {
        "run_id": run["run_id"] if run else None,
        "papers": papers,
        "minimum_papers": minimum_papers,
    }
    return bool(run) and papers >= minimum_papers, detail


def set_registry_edition_status(
    registry_path: str | Path,
    statuses: dict[str, str],
) -> list[str]:
    """Rewrite ``status:`` lines for specific editions, preserving YAML comments.

    Only the first ``status:`` after an edition's ``- id:`` line is touched. The
    function fails loudly if a requested edition is not found.
    """
    path = Path(registry_path)
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    pending = dict(statuses)
    updated: list[str] = []
    current_edition: str | None = None
    for index, line in enumerate(lines):
        id_match = re.match(r"^(\s*)-\s*id:\s*(\S+)\s*$", line)
        if id_match:
            current_edition = id_match.group(2)
            continue
        if current_edition is None or current_edition not in pending:
            continue
        status_match = re.match(r"^(\s*)status:\s*\S+\s*$", line)
        if status_match:
            newline = "\n" if line.endswith("\n") else ""
            lines[index] = (
                f"{status_match.group(1)}status: {pending[current_edition]}{newline}"
            )
            updated.append(current_edition)
            del pending[current_edition]
            current_edition = None
    if pending:
        raise KeyError(f"editions not found in registry: {', '.join(sorted(pending))}")
    path.write_text("".join(lines), encoding="utf-8")
    return updated


def reconcile_extracted(
    connection: sqlite3.Connection,
    *,
    minimums: dict[str, int] | None = None,
    registry_path: str | Path | None = DEFAULT_REGISTRY,
    write_registry: bool = True,
) -> dict[str, object]:
    """Demote every ``extracted`` edition that lacks DB evidence."""
    minima = minimums or {}
    rows = connection.execute(
        "SELECT edition_id, status FROM edition WHERE status = 'extracted' "
        "ORDER BY edition_id"
    ).fetchall()
    kept: list[str] = []
    demoted: list[dict[str, object]] = []
    for row in rows:
        edition_id = row["edition_id"]
        minimum = minima.get(edition_id, DEFAULT_MINIMUM_PAPERS)
        ok, detail = has_extraction_evidence(connection, edition_id, minimum)
        if ok:
            kept.append(edition_id)
            continue
        set_edition_status(connection, edition_id, "collected")
        record_event(
            connection,
            entity="edition",
            entity_id=edition_id,
            field="status_reconciliation",
            old_value="extracted",
            new_value="collected",
            actor=RECONCILE_ACTOR,
        )
        demoted.append(
            {
                "edition_id": edition_id,
                "reason": (
                    "no succeeded extraction_run"
                    if detail["run_id"] is None
                    else f"only {detail['papers']} papers (< minimum {minimum})"
                ),
                **detail,
            }
        )

    yaml_updated: list[str] = []
    if write_registry and demoted and registry_path is not None:
        yaml_updated = set_registry_edition_status(
            registry_path,
            {item["edition_id"]: "collected" for item in demoted},
        )
        for item in demoted:
            item["yaml_status_updated"] = item["edition_id"] in yaml_updated

    return {
        "checked": len(rows),
        "kept": kept,
        "demoted": demoted,
        "yaml_updated": yaml_updated,
    }


def edition_report(connection: sqlite3.Connection) -> list[dict[str, object]]:
    """Return one current-status row per edition with raw-file evidence counts."""
    rows = connection.execute(
        "SELECT e.edition_id, e.series_id, e.year, e.status, e.status_reason, "
        "e.status_evidence_raw_file_id, e.last_scanned_at, "
        "(SELECT COUNT(*) FROM raw_file rf WHERE rf.edition_id = e.edition_id) "
        "AS raw_files, "
        "(SELECT COUNT(*) FROM extraction_run er WHERE er.edition_id = e.edition_id "
        "AND er.status = 'succeeded') AS succeeded_runs, "
        "(SELECT COUNT(*) FROM paper p JOIN session s ON s.session_id = p.session_id "
        "WHERE s.edition_id = e.edition_id) AS papers "
        "FROM edition e ORDER BY e.edition_id"
    ).fetchall()
    return [
        {
            "edition_id": row["edition_id"],
            "series_id": row["series_id"],
            "year": row["year"],
            "status": row["status"],
            "status_reason": row["status_reason"],
            "evidence_raw_file_id": row["status_evidence_raw_file_id"],
            "last_scanned_at": row["last_scanned_at"],
            "raw_files": row["raw_files"],
            "succeeded_runs": row["succeeded_runs"],
            "papers": row["papers"],
        }
        for row in rows
    ]


def summarize_statuses(report: list[dict[str, object]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for row in report:
        status = str(row["status"])
        counts[status] = counts.get(status, 0) + 1
    return counts


def render_table(report: list[dict[str, object]]) -> str:
    lines = [
        "| Edition | Status | Reason | Raw files | Runs | Papers | Last scan | Evidence |",
        "|---|---|---|---:|---:|---:|---|---|",
    ]
    for row in report:
        lines.append(
            f"| `{row['edition_id']}` | {row['status']} | {row['status_reason'] or ''} | "
            f"{row['raw_files']} | {row['succeeded_runs']} | {row['papers']} | "
            f"{row['last_scanned_at'] or ''} | {row['evidence_raw_file_id'] or ''} |"
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Reconcile extracted statuses with DB evidence and report."
    )
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    parser.add_argument("--minimums", default=str(DEFAULT_MINIMUMS))
    parser.add_argument(
        "--no-yaml-write",
        action="store_true",
        help="demote the DB only; leave the registry YAML untouched",
    )
    parser.add_argument("--json", action="store_true", help="print JSON")
    args = parser.parse_args(argv)

    connection = connect(args.db)
    try:
        result = reconcile_extracted(
            connection,
            minimums=load_minimums(args.minimums),
            registry_path=args.registry,
            write_registry=not args.no_yaml_write,
        )
        report = edition_report(connection)
    finally:
        connection.close()

    if args.json:
        print(json.dumps({"reconcile": result, "report": report}, indent=2))
    else:
        print(
            f"reconciliation: checked={result['checked']} kept={len(result['kept'])} "
            f"demoted={len(result['demoted'])}"
        )
        for item in result["demoted"]:
            print(f"  demoted {item['edition_id']}: {item['reason']}")
        counts = summarize_statuses(report)
        print("statuses: " + ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))
        print()
        print(render_table(report))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

"""Review queue for ambiguous affiliations (Stage 3).

Confirming an ambiguous raw string attaches it to an institution, inserts a permanent
alias and writes a new ``confirmed`` match that supersedes the review row. Rejecting
writes a ``rejected`` match that supersedes the review row. Both operations are
append-only; the database triggers remain in force.

Usage::

    python -m normalize.review list
    python -m normalize.review confirm <match_id> --institution-id ror_...
    python -m normalize.review reject <match_id> --note "not a real institution"
"""
from __future__ import annotations

import argparse
import json
import sqlite3

from extract.document import stable_id
from schema.db import DEFAULT_DB_PATH, connect, utc_now


def list_review(connection: sqlite3.Connection) -> list[dict]:
    rows = connection.execute(
        "SELECT am.affiliation_match_id, am.paper_author_id, am.affiliation_raw, "
        "am.method, am.confidence, am.evidence_json, pa.author_name_raw, "
        "e.edition_id "
        "FROM affiliation_match am "
        "JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id "
        "JOIN paper p ON p.paper_id = pa.paper_id "
        "JOIN session s ON s.session_id = p.session_id "
        "JOIN edition e ON e.edition_id = s.edition_id "
        "WHERE am.status = 'review' "
        "AND NOT EXISTS (SELECT 1 FROM affiliation_match newer "
        "                WHERE newer.supersedes = am.affiliation_match_id) "
        "ORDER BY e.edition_id, pa.author_name_raw, am.affiliation_raw"
    ).fetchall()
    return [
        {
            "affiliation_match_id": row["affiliation_match_id"],
            "edition_id": row["edition_id"],
            "author": row["author_name_raw"],
            "affiliation_raw": row["affiliation_raw"],
            "method": row["method"],
            "confidence": row["confidence"],
            "evidence": json.loads(row["evidence_json"] or "{}"),
        }
        for row in rows
    ]


def _insert_superseding(
    connection: sqlite3.Connection,
    old,
    *,
    institution_id: str | None,
    status: str,
    evidence: dict,
) -> str:
    match_id = stable_id(
        "match",
        old["paper_author_id"],
        old["affiliation_raw"],
        institution_id or "none",
        "manual",
        status,
        old["affiliation_match_id"],
    )
    connection.execute(
        "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, raw_file_id, "
        "affiliation_raw, institution_id, method, confidence, status, evidence_json, "
        "supersedes, created_at) VALUES (?, ?, ?, ?, ?, 'manual', 1.0, ?, ?, ?, ?)",
        (
            match_id,
            old["paper_author_id"],
            old["raw_file_id"],
            old["affiliation_raw"],
            institution_id,
            status,
            json.dumps(evidence, ensure_ascii=False, sort_keys=True),
            old["affiliation_match_id"],
            utc_now(),
        ),
    )
    return match_id


def confirm(
    connection: sqlite3.Connection,
    match_id: str,
    *,
    institution_id: str | None = None,
) -> str:
    old = connection.execute(
        "SELECT * FROM affiliation_match WHERE affiliation_match_id = ?",
        (match_id,),
    ).fetchone()
    if old is None:
        raise SystemExit(f"unknown match: {match_id}")
    if old["status"] != "review":
        raise SystemExit(f"match {match_id} is {old['status']}, not review")
    target = institution_id or old["institution_id"]
    if target is None:
        raise SystemExit("confirm requires --institution-id")
    institution = connection.execute(
        "SELECT canonical_name FROM institution WHERE institution_id = ?", (target,)
    ).fetchone()
    if institution is None:
        raise SystemExit(f"unknown institution: {target}")
    evidence = {
        "reviewed": True,
        "decision": "confirmed",
        "original_match": match_id,
        "institution_name": institution["canonical_name"],
    }
    new_id = _insert_superseding(
        connection, old, institution_id=target, status="confirmed", evidence=evidence
    )
    connection.execute(
        "INSERT INTO institution_alias (alias, institution_id, source, created_at) "
        "VALUES (?, ?, 'manual', ?) "
        "ON CONFLICT(alias) DO UPDATE SET institution_id = excluded.institution_id, "
        "source = 'manual'",
        (old["affiliation_raw"], target, utc_now()),
    )
    connection.commit()
    return new_id


def reject(
    connection: sqlite3.Connection, match_id: str, *, note: str | None = None
) -> str:
    old = connection.execute(
        "SELECT * FROM affiliation_match WHERE affiliation_match_id = ?",
        (match_id,),
    ).fetchone()
    if old is None:
        raise SystemExit(f"unknown match: {match_id}")
    if old["status"] != "review":
        raise SystemExit(f"match {match_id} is {old['status']}, not review")
    evidence = {
        "reviewed": True,
        "decision": "rejected",
        "original_match": match_id,
        "note": note,
    }
    new_id = _insert_superseding(
        connection, old, institution_id=None, status="rejected", evidence=evidence
    )
    connection.commit()
    return new_id


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Review ambiguous affiliations.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list")
    confirm_parser = sub.add_parser("confirm")
    confirm_parser.add_argument("match_id")
    confirm_parser.add_argument("--institution-id", required=True)
    reject_parser = sub.add_parser("reject")
    reject_parser.add_argument("match_id")
    reject_parser.add_argument("--note", default=None)
    args = parser.parse_args(argv)

    connection = connect(args.db)
    try:
        if args.command == "list":
            for item in list_review(connection):
                print(
                    f"{item['affiliation_match_id']} | {item['edition_id']} | "
                    f"{item['author']} | {item['affiliation_raw']} | "
                    f"{item['method']} {item['confidence']}"
                )
            return 0
        if args.command == "confirm":
            new_id = confirm(
                connection, args.match_id, institution_id=args.institution_id
            )
        else:
            new_id = reject(connection, args.match_id, note=args.note)
        print(new_id)
    finally:
        connection.close()
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

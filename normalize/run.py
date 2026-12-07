"""Run Stage 3 affiliation resolution and persist append-only matches.

Every distinct non-null ``affiliation_raw`` is resolved once, then one
``affiliation_match`` row is written per author occurrence and resolved institution.
Unmatched strings become flagged local institutions (``ror_status='unmatched'``);
ambiguous ROR candidates become ``review`` rows with evidence.

Usage::

    python -m normalize.run                  # resolve everything new
    python -m normalize.run --limit 50       # top 50 raw strings by frequency
    python -m normalize.run --dry-run --json
"""
from __future__ import annotations

import argparse
import json
import sqlite3

from extract.document import stable_id
from normalize.matcher import Resolution, local_institution_id, normalized_key, resolve
from normalize.ror import DEFAULT_ROR_CSV, RorIndex, ror_institution_id
from schema.db import DEFAULT_DB_PATH, connect, utc_now


def _json(value: dict) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _upsert_institution(
    connection: sqlite3.Connection,
    *,
    institution_id: str,
    canonical_name: str,
    source: str,
    country: str | None,
    ror_id: str | None,
    ror_status: str,
) -> None:
    connection.execute(
        "INSERT INTO institution (institution_id, ror_id, canonical_name, country, source, "
        "ror_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(institution_id) DO UPDATE SET canonical_name = excluded.canonical_name, "
        "country = COALESCE(excluded.country, institution.country), "
        "ror_id = COALESCE(excluded.ror_id, institution.ror_id), "
        "ror_status = CASE WHEN excluded.ror_status = 'matched' THEN 'matched' "
        "ELSE institution.ror_status END",
        (
            institution_id,
            ror_id,
            canonical_name,
            country,
            source,
            ror_status,
            utc_now(),
        ),
    )


def _add_alias(
    connection: sqlite3.Connection, alias: str, institution_id: str, source: str
) -> None:
    cleaned = alias.strip()
    if not cleaned:
        return
    connection.execute(
        "INSERT INTO institution_alias (alias, institution_id, source, created_at) "
        "VALUES (?, ?, ?, ?) "
        "ON CONFLICT(alias) DO UPDATE SET institution_id = excluded.institution_id, "
        "source = excluded.source",
        (cleaned, institution_id, source, utc_now()),
    )


def _alias_collisions(
    connection: sqlite3.Connection,
    alias: str,
    institution_id: str,
    upgrades: dict[str, str] | None = None,
) -> sqlite3.Row | None:
    """Return another institution already holding a case-insensitive equal alias.

    SQLite compares ``alias`` case-sensitively, so programme spellings such as
    ``Banco De España`` and ``Banco de España`` can both exist and, worse, point at
    different institutions. The PostgreSQL store uses ``citext`` and the app resolves
    aliases case-insensitively, so a cross-institution collision must never be written.
    Local fragments listed in ``upgrades`` are being promoted to a ROR record in the
    same run and do not block the new owner.
    """
    row = connection.execute(
        "SELECT alias, institution_id FROM institution_alias "
        "WHERE lower(alias) = lower(?) AND institution_id != ? AND source = 'alias' "
        "LIMIT 1",
        (alias.strip(), institution_id),
    ).fetchone()
    if row is not None and upgrades and row["institution_id"] in upgrades:
        return None
    return row


def _add_alias_scoped(
    connection: sqlite3.Connection,
    alias: str,
    institution_id: str,
    source: str,
    upgrades: dict[str, str] | None = None,
) -> None:
    """Add an alias only when no case-variant already points at another institution."""
    if _alias_collisions(connection, alias, institution_id, upgrades) is None:
        _add_alias(connection, alias, institution_id, source)


def _persist_curated_aliases(
    connection: sqlite3.Connection, index: RorIndex
) -> None:
    """Expose curated ROR aliases to the app even when no raw string uses them."""
    for alias, ror_id in index.curated_aliases.items():
        institution_id = ror_institution_id(ror_id)
        exists = connection.execute(
            "SELECT 1 FROM institution WHERE institution_id = ?", (institution_id,)
        ).fetchone()
        if exists is not None:
            _add_alias_scoped(connection, alias, institution_id, "manual")


def _ensure_institution(
    connection: sqlite3.Connection, resolution: Resolution
) -> tuple[list[str], str, int, int]:
    """Insert/get institutions for one resolution.

    Returns ids, overall ror_status, matched count and local count. A partially
    matched compound can contain both ROR institutions and local fragments.
    """
    ids: list[str] = []
    matched = 0
    local = 0
    for institution in resolution.institutions:
        institution_id = ror_institution_id(institution.ror_id)
        _upsert_institution(
            connection,
            institution_id=institution_id,
            canonical_name=institution.name,
            source="ror",
            country=institution.country,
            ror_id=institution.ror_id,
            ror_status="matched",
        )
        _add_alias_scoped(connection, institution.name, institution_id, "alias")
        if len(resolution.institutions) == 1 and not resolution.local_names:
            _add_alias_scoped(connection, resolution.raw, institution_id, "alias")
        ids.append(institution_id)
        matched += 1

    for name in resolution.local_names:
        institution_id = local_institution_id(normalized_key(name))
        _upsert_institution(
            connection,
            institution_id=institution_id,
            canonical_name=name,
            source="local",
            country=None,
            ror_id=None,
            ror_status="unmatched",
        )
        _add_alias_scoped(connection, name, institution_id, "manual")
        ids.append(institution_id)
        local += 1

    if len(ids) > 1:
        # A compound no longer maps to a single institution; drop a stale
        # auto-created whole-string alias left by an earlier run.
        connection.execute(
            "DELETE FROM institution_alias WHERE alias = ? AND source = 'alias'",
            (resolution.raw,),
        )

    if matched:
        return ids, "matched", matched, local
    if local:
        return ids, "unmatched", 0, local

    institution_id = local_institution_id(normalized_key(resolution.raw))
    _upsert_institution(
        connection,
        institution_id=institution_id,
        canonical_name=resolution.raw,
        source="local",
        country=None,
        ror_id=None,
        ror_status="unmatched",
    )
    _add_alias_scoped(connection, resolution.raw, institution_id, "manual")
    return [institution_id], "unmatched", 0, 1


def _evidence(resolution: Resolution) -> dict:
    return {
        "ror_status": resolution.ror_status,
        "normalized": normalized_key(resolution.raw),
        "ror_candidates": [
            {"ror_id": item.ror_id, "name": item.name, "country": item.country}
            for item in resolution.candidates[:5]
        ],
    }


def resolve_affiliations(
    connection: sqlite3.Connection,
    index: RorIndex,
    *,
    limit: int | None = None,
    dry_run: bool = False,
    refresh_unmatched: bool = False,
    refresh_raw: set[str] | None = None,
) -> dict:
    rows = connection.execute(
        "SELECT paper_author_id, raw_file_id, affiliation_raw FROM paper_author "
        "WHERE affiliation_raw IS NOT NULL AND TRIM(affiliation_raw) != '' "
        "ORDER BY paper_author_id"
    ).fetchall()
    by_raw: dict[str, list[sqlite3.Row]] = {}
    for row in rows:
        by_raw.setdefault(row["affiliation_raw"], []).append(row)

    ranked = sorted(by_raw.items(), key=lambda item: (-len(item[1]), item[0]))
    if limit is not None:
        ranked = ranked[:limit]

    stats = {
        "raw_strings": len(ranked),
        "author_occurrences": sum(len(items) for _raw, items in ranked),
        "matched_authors": 0,
        "unmatched_authors": 0,
        "review_authors": 0,
        "inserted_matches": 0,
        "skipped_existing": 0,
        "multi_institution_strings": 0,
        "institutions_matched_ror": 0,
        "institutions_local_unmatched": 0,
    }
    details: list[dict] = []
    now = utc_now()
    refresh_raw = refresh_raw or set()
    _persist_curated_aliases(connection, index)

    for raw, occurrences in ranked:
        resolution = resolve(raw, index)
        institution_ids, ror_status, matched_count, local_count = _ensure_institution(
            connection, resolution
        )
        if len(institution_ids) > 1:
            stats["multi_institution_strings"] += 1
        stats["institutions_matched_ror"] += matched_count
        stats["institutions_local_unmatched"] += local_count

        method = resolution.method if ror_status == "matched" else "manual"
        if method == "none":
            method = "manual"
        confidence = resolution.score if ror_status == "matched" else 1.0
        status = "review" if resolution.status == "review" else "auto"
        for occurrence in occurrences:
            current = connection.execute(
                "SELECT am.affiliation_match_id, am.status, "
                "COALESCE(i.ror_status, '') AS ror_status, "
                "i.institution_id AS institution_local_id "
                "FROM affiliation_match am "
                "LEFT JOIN institution i ON i.institution_id = am.institution_id "
                "WHERE am.paper_author_id = ? AND am.affiliation_raw = ? "
                "AND NOT EXISTS (SELECT 1 FROM affiliation_match newer "
                "                WHERE newer.supersedes = am.affiliation_match_id)",
                (occurrence["paper_author_id"], raw),
            ).fetchall()
            refresh = (
                refresh_unmatched
                and ror_status == "matched"
                and bool(current)
                and all(row["ror_status"] == "unmatched" for row in current)
            )
            force = raw in refresh_raw
            if current and not force and (
                (any(row["status"] != "review" for row in current) and not refresh)
                or status == "review"
            ):
                stats["skipped_existing"] += 1
                continue
            old_ids = [row["affiliation_match_id"] for row in current]
            if (refresh or force) and len(institution_ids) == 1:
                current_local = connection.execute(
                    "SELECT 1 FROM affiliation_match am JOIN institution i "
                    "ON i.institution_id = am.institution_id "
                    "WHERE am.paper_author_id = ? AND am.affiliation_raw = ? "
                    "AND am.affiliation_match_id IN ("
                    "  SELECT json_each.value FROM json_each(?)"
                    ") AND i.ror_status = 'unmatched'",
                    (occurrence["paper_author_id"], raw, _json(old_ids)),
                ).fetchone()
                upgrades = (
                    {current[0]["institution_local_id"]: raw} if current_local else None
                )
                _add_alias_scoped(
                    connection, raw, institution_ids[0], "alias", upgrades=upgrades
                )
            for offset, institution_id in enumerate(institution_ids):
                supersedes = old_ids[offset] if offset < len(old_ids) else None
                match_id = stable_id(
                    "match",
                    occurrence["paper_author_id"],
                    raw,
                    institution_id,
                    method,
                    status,
                    supersedes or "",
                )
                exists = connection.execute(
                    "SELECT 1 FROM affiliation_match WHERE affiliation_match_id = ?",
                    (match_id,),
                ).fetchone()
                if exists is not None:
                    stats["skipped_existing"] += 1
                    continue
                connection.execute(
                    "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
                    "raw_file_id, affiliation_raw, institution_id, method, confidence, "
                    "status, evidence_json, supersedes, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        match_id,
                        occurrence["paper_author_id"],
                        occurrence["raw_file_id"],
                        raw,
                        institution_id,
                        method,
                        min(max(confidence, 0.0), 1.0),
                        status,
                        _json(_evidence(resolution)),
                        supersedes,
                        now,
                    ),
                )
                stats["inserted_matches"] += 1
            # A refresh can reduce the number of institutions (e.g. a wrong split
            # collapses to one parent). Tombstone the leftover current rows so
            # they are no longer exposed as current matches.
            for old_id in old_ids[len(institution_ids):]:
                tombstone = stable_id("match", old_id, "superseded")
                exists = connection.execute(
                    "SELECT 1 FROM affiliation_match WHERE affiliation_match_id = ?",
                    (tombstone,),
                ).fetchone()
                if exists is not None:
                    continue
                connection.execute(
                    "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
                    "raw_file_id, affiliation_raw, institution_id, method, confidence, "
                    "status, evidence_json, supersedes, created_at) "
                    "VALUES (?, ?, ?, ?, NULL, 'manual', 1.0, 'rejected', ?, ?, ?)",
                    (
                        tombstone,
                        occurrence["paper_author_id"],
                        occurrence["raw_file_id"],
                        raw,
                        _json({"note": "superseded by refresh"}),
                        old_id,
                        now,
                    ),
                )
        if status == "review":
            stats["review_authors"] += len(occurrences)
        elif ror_status == "matched":
            stats["matched_authors"] += len(occurrences)
        else:
            stats["unmatched_authors"] += len(occurrences)
        details.append(
            {
                "raw": raw,
                "status": status,
                "method": method,
                "score": resolution.score,
                "ror_status": ror_status,
                "institutions": institution_ids,
                "occurrences": len(occurrences),
            }
        )

    if not dry_run:
        connection.commit()
    else:
        connection.rollback()
    return {"stats": stats, "details": details}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Resolve affiliations against ROR.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--ror-csv", default=str(DEFAULT_ROR_CSV))
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    parser.add_argument(
        "--refresh-raw",
        action="append",
        default=[],
        help="re-resolve an exact raw affiliation string, even if a current match "
        "already exists (append-only supersede); repeatable",
    )
    parser.add_argument(
        "--refresh-unmatched",
        action="store_true",
        help="replace current local-unmatched matches when a curated alias now "
        "resolves to ROR (append-only supersede)",
    )
    args = parser.parse_args(argv)

    index = RorIndex.build(args.ror_csv)
    connection = connect(args.db)
    try:
        result = resolve_affiliations(
            connection,
            index,
            limit=args.limit,
            dry_run=args.dry_run,
            refresh_unmatched=args.refresh_unmatched,
            refresh_raw=set(args.refresh_raw),
        )
    finally:
        connection.close()

    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        stats = result["stats"]
        print(
            f"raw strings={stats['raw_strings']} occurrences={stats['author_occurrences']} "
            f"matches={stats['inserted_matches']} skipped={stats['skipped_existing']}"
        )
        print(
            f"matched authors={stats['matched_authors']} "
            f"unmatched={stats['unmatched_authors']} review={stats['review_authors']}"
        )
        print(
            f"multi-institution strings={stats['multi_institution_strings']} "
            f"ror institutions={stats['institutions_matched_ror']} "
            f"local flagged={stats['institutions_local_unmatched']}"
        )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

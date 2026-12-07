"""Registry synchronisation: load ``registry/conferences.yaml`` into SQLite.

The YAML registry is the single human-edited source of conference metadata
(ADR-017). This module inserts every series, series alias and edition into the
current-state tables and records an ``audit_event`` for each insert or change.
No conference record is ever hard-coded here.

Status merging is monotonic so a resync never loses collection progress:

* ``discovered`` -> ``collected`` -> ``extracted`` advance;
* a later status already in the database is kept when the YAML is behind;
* ``gone`` is terminal and is never overwritten by a YAML status.

Usage::

    python -m collect.registry
    python -m collect.registry --db data/conferences.sqlite --registry registry/conferences.yaml
"""
from __future__ import annotations

import argparse
import sqlite3
from pathlib import Path

import yaml

from collect.status import has_extraction_evidence
from schema.audit import record_event, set_edition_status
from schema.db import DEFAULT_DB_PATH, connect, utc_now

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
DEFAULT_ACTOR = "registry-sync"

STATUS_ORDER = {"discovered": 0, "collected": 1, "extracted": 2}

SERIES_FIELDS = ("name", "short_name", "notes")

EDITION_FIELDS = {
    "year": ("year",),
    "program_url": ("program_url",),
    "website_url": ("website_url",),
    "host_institution": ("host_institution",),
    "city": ("location", "city"),
    "country": ("location", "country"),
    "start_date": ("dates", "start"),
    "end_date": ("dates", "end"),
    "last_scanned_at": ("last_scanned_at",),
}


def load_registry(path: str | Path = DEFAULT_REGISTRY) -> dict:
    """Return the parsed registry document."""
    return yaml.safe_load(Path(path).read_text(encoding="utf-8"))


def edition_value(edition: dict, path: tuple[str, ...]):
    """Read a possibly nested registry value, returning ``None`` when absent."""
    value = edition
    for key in path:
        if not isinstance(value, dict) or key not in value:
            return None
        value = value[key]
    return value


def merge_status(database_status: str, registry_status: str) -> str:
    """Return the status to store, never moving collecting backwards.

    ``gone`` cannot be applied from the YAML alone because the schema requires a
    reason and raw evidence; the status driver sets it once evidence is archived.
    """
    if database_status == "gone" or registry_status == "gone":
        return database_status
    if STATUS_ORDER.get(registry_status, -1) > STATUS_ORDER.get(database_status, -1):
        return registry_status
    return database_status


def _existing(connection: sqlite3.Connection, table: str, key: str, value: str):
    return connection.execute(
        f"SELECT * FROM {table} WHERE {key} = ?", (value,)
    ).fetchone()


def sync_registry(
    connection: sqlite3.Connection,
    registry_path: str | Path = DEFAULT_REGISTRY,
    *,
    actor: str = DEFAULT_ACTOR,
) -> dict[str, int]:
    """Insert/update every series, alias and edition, auditing every change.

    The function is idempotent: running it twice inserts nothing the second time
    and only records events for values that actually changed.
    """
    registry = load_registry(registry_path)
    stats: dict[str, int] = {
        "series_inserted": 0,
        "series_updated": 0,
        "aliases_inserted": 0,
        "editions_inserted": 0,
        "editions_updated": 0,
        "status_advanced": 0,
    }

    for series in registry.get("series", []):
        series_id = series["id"]
        row = _existing(connection, "series", "series_id", series_id)
        if row is None:
            connection.execute(
                "INSERT INTO series (series_id, name, short_name, notes, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    series_id,
                    series["name"],
                    series["short_name"],
                    series.get("notes"),
                    utc_now(),
                ),
            )
            record_event(
                connection,
                entity="series",
                entity_id=series_id,
                field="registered",
                new_value=series["short_name"],
                actor=actor,
            )
            stats["series_inserted"] += 1
        else:
            changed = False
            for field in SERIES_FIELDS:
                new_value = series.get(field)
                if row[field] != new_value:
                    connection.execute(
                        f"UPDATE series SET {field} = ? WHERE series_id = ?",
                        (new_value, series_id),
                    )
                    record_event(
                        connection,
                        entity="series",
                        entity_id=series_id,
                        field=field,
                        old_value=row[field],
                        new_value=new_value,
                        actor=actor,
                    )
                    changed = True
            if changed:
                stats["series_updated"] += 1

        known_aliases = {
            item["alias"]
            for item in connection.execute(
                "SELECT alias FROM series_alias WHERE series_id = ?", (series_id,)
            ).fetchall()
        }
        for alias in series.get("aliases") or []:
            if alias in known_aliases:
                continue
            connection.execute(
                "INSERT INTO series_alias (series_id, alias) VALUES (?, ?)",
                (series_id, alias),
            )
            record_event(
                connection,
                entity="series_alias",
                entity_id=alias,
                field="series_id",
                new_value=series_id,
                actor=actor,
            )
            stats["aliases_inserted"] += 1

        for edition in series.get("editions", []):
            edition_id = edition["id"]
            row = _existing(connection, "edition", "edition_id", edition_id)
            registry_status = edition.get("status", "discovered")
            if registry_status == "gone":
                initial_status = "discovered"
            elif registry_status == "extracted":
                # ``extracted`` must be earned by DB evidence (succeeded run + paper
                # rows), never asserted by the YAML alone. Start at ``collected``.
                initial_status = "collected"
            else:
                initial_status = registry_status
            if row is None:
                connection.execute(
                    "INSERT INTO edition (edition_id, series_id, year, status, "
                    "status_reason, status_evidence_raw_file_id, program_url, "
                    "website_url, host_institution, city, country, start_date, "
                    "end_date, last_scanned_at, created_at) "
                    "VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        edition_id,
                        series_id,
                        edition["year"],
                        initial_status,
                        edition.get("program_url"),
                        edition.get("website_url"),
                        edition.get("host_institution"),
                        edition_value(edition, ("location", "city")),
                        edition_value(edition, ("location", "country")),
                        edition_value(edition, ("dates", "start")),
                        edition_value(edition, ("dates", "end")),
                        edition.get("last_scanned_at"),
                        utc_now(),
                    ),
                )
                record_event(
                    connection,
                    entity="edition",
                    entity_id=edition_id,
                    field="registered",
                    new_value=initial_status,
                    actor=actor,
                )
                stats["editions_inserted"] += 1
                continue

            updates: dict[str, object] = {}
            for column, path in EDITION_FIELDS.items():
                new_value = edition_value(edition, path)
                if row[column] != new_value:
                    updates[column] = new_value
            if updates:
                assignments = ", ".join(f"{column} = ?" for column in updates)
                connection.execute(
                    f"UPDATE edition SET {assignments} WHERE edition_id = ?",
                    (*updates.values(), edition_id),
                )
                for column, new_value in updates.items():
                    record_event(
                        connection,
                        entity="edition",
                        entity_id=edition_id,
                        field=column,
                        old_value=row[column],
                        new_value=new_value,
                        actor=actor,
                    )
                stats["editions_updated"] += 1

            target_status = merge_status(row["status"], registry_status)
            if target_status == "extracted" and row["status"] != "extracted":
                supported, _detail = has_extraction_evidence(connection, edition_id)
                if not supported:
                    target_status = row["status"]
            if target_status != row["status"]:
                set_edition_status(connection, edition_id, target_status)
                stats["status_advanced"] += 1

    connection.commit()
    return stats


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync the YAML registry into SQLite.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    args = parser.parse_args(argv)
    connection = connect(args.db)
    try:
        stats = sync_registry(connection, args.registry)
    finally:
        connection.close()
    print(
        "registry synced: "
        + ", ".join(f"{key}={value}" for key, value in sorted(stats.items()))
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

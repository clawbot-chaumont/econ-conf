"""Audited mutations for current-state tables.

SQLite triggers write ``audit_event`` whenever ``edition.status`` (and its terminal
reason/evidence), ``institution`` or ``institution_alias`` change, so even direct SQL
is audited. The helpers below are the sanctioned application-level mutation paths;
they do not bypass the triggers. ``record_event`` is for audited changes the triggers
do not cover (for example series metadata).
"""
from __future__ import annotations

import sqlite3
from typing import Any

from schema.db import utc_now


def record_event(
    connection: sqlite3.Connection,
    *,
    entity: str,
    entity_id: str,
    field: str,
    old_value: Any = None,
    new_value: Any = None,
    actor: str = "system",
) -> None:
    connection.execute(
        "INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            entity,
            entity_id,
            field,
            _text(old_value),
            _text(new_value),
            actor,
            utc_now(),
        ),
    )
    connection.commit()


def set_edition_status(
    connection: sqlite3.Connection,
    edition_id: str,
    status: str,
    *,
    reason: str | None = None,
    evidence_raw_file_id: str | None = None,
) -> None:
    """Move an edition to a new status; a non-``gone`` status clears reason/evidence."""
    if status != "gone":
        reason = None
        evidence_raw_file_id = None
    cursor = connection.execute(
        "UPDATE edition SET status = ?, status_reason = ?, status_evidence_raw_file_id = ? "
        "WHERE edition_id = ?",
        (status, reason, evidence_raw_file_id, edition_id),
    )
    if cursor.rowcount == 0:
        raise KeyError(f"unknown edition: {edition_id}")
    connection.commit()


def upsert_institution(
    connection: sqlite3.Connection,
    *,
    institution_id: str,
    canonical_name: str,
    source: str,
    country: str | None = None,
    ror_id: str | None = None,
) -> None:
    row = connection.execute(
        "SELECT institution_id FROM institution WHERE institution_id = ?",
        (institution_id,),
    ).fetchone()
    if row is None:
        connection.execute(
            "INSERT INTO institution (institution_id, ror_id, canonical_name, country, "
            "source, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (institution_id, ror_id, canonical_name, country, source, utc_now()),
        )
    else:
        connection.execute(
            "UPDATE institution SET ror_id = ?, canonical_name = ?, country = ?, source = ? "
            "WHERE institution_id = ?",
            (ror_id, canonical_name, country, source, institution_id),
        )
    connection.commit()


def add_institution_alias(
    connection: sqlite3.Connection,
    *,
    alias: str,
    institution_id: str,
    source: str = "manual",
) -> None:
    connection.execute(
        "INSERT INTO institution_alias (alias, institution_id, source, created_at) "
        "VALUES (?, ?, ?, ?)",
        (alias, institution_id, source, utc_now()),
    )
    connection.commit()


def _text(value: Any) -> str | None:
    return None if value is None else str(value)

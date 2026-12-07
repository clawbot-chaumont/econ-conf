"""Persist JEL classifications into the append-only ``paper_jel`` table.

This module is only invoked by an explicit classification run or by
``python -m classify --persist-only``. It is never called by collect, extract,
normalize, the app, or ``make verify``.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from pathlib import Path

from schema.db import connect

ID_PREFIX = "pj_"


def _float(value: object) -> float | None:
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return number if 0.0 <= number <= 1.0 else None


def _new_id(row: dict) -> str:
    payload = "\x1f".join(
        str(row.get(key, "")) for key in ("paper_id", "model", "classified_at", "code")
    )
    return ID_PREFIX + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def _table_exists(connection: sqlite3.Connection) -> bool:
    row = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'paper_jel'"
    ).fetchone()
    return row is not None


def current_paper_ids(database: Path | str, model: str | None = None) -> set[str]:
    """Paper ids that already have a current classification."""
    path = Path(database)
    if not path.exists():
        return set()
    connection = connect(path)
    try:
        if not _table_exists(connection):
            return set()
        if model:
            rows = connection.execute(
                "SELECT paper_id FROM v_current_paper_jel WHERE model = ?", (model,)
            ).fetchall()
        else:
            rows = connection.execute("SELECT paper_id FROM v_current_paper_jel").fetchall()
        return {row["paper_id"] for row in rows}
    finally:
        connection.close()


def save_rows(
    rows: list[dict],
    database: Path | str,
    *,
    require_table: bool = True,
) -> int:
    """Insert rows, superseding each paper's current classification.

    Returns the number of rows inserted. Re-persisting the same rows is a no-op
    because ids are deterministic.
    """
    if not rows:
        return 0
    connection = connect(database)
    connection.row_factory = sqlite3.Row
    try:
        if not _table_exists(connection):
            if require_table:
                raise RuntimeError(
                    "paper_jel table is missing; run `make db-migrate` "
                    "(or `python -m schema.migrate`) first."
                )
            return 0
        inserted = 0
        for row in rows:
            paper_jel_id = _new_id(row)
            exists = connection.execute(
                "SELECT 1 FROM paper_jel WHERE paper_jel_id = ?", (paper_jel_id,)
            ).fetchone()
            if exists:
                continue
            current = connection.execute(
                "SELECT paper_jel_id FROM v_current_paper_jel WHERE paper_id = ?",
                (row["paper_id"],),
            ).fetchone()
            connection.execute(
                "INSERT INTO paper_jel (paper_jel_id, paper_id, letter, code, "
                "code_description, confidence, letter_confidence, program_jel, "
                "program_jel_source, model, classified_at, supersedes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    paper_jel_id,
                    row["paper_id"],
                    row["letter"],
                    row["code"],
                    row["code_description"],
                    _float(row.get("code_confidence")),
                    _float(row.get("letter_confidence")),
                    row.get("program_jel") or None,
                    row.get("program_jel_source") or None,
                    row["model"],
                    row["classified_at"],
                    current["paper_jel_id"] if current else None,
                ),
            )
            inserted += 1
        connection.commit()
        return inserted
    finally:
        connection.close()


def load_jsonl(path: Path | str) -> list[dict]:
    rows: list[dict] = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows

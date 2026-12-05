"""Validate and persist one extraction Document into SQLite (Stage 2).

A failed validation writes one ``extraction_run`` with ``status='failed'`` and inserts
no session/paper/author rows. A valid Document inserts the run and every derived row in
one transaction, with content-derived ids and the exact ``raw_file_id`` that produced
each item (document seed used only as the single-file fallback).

``affiliation_match`` is intentionally not written here; Stage 3 owns normalization.
"""
from __future__ import annotations

import json
import sqlite3

from extract.document import Document, DocumentError, stable_id
from schema.db import utc_now

EXTRACTOR_FALLBACK_VERSION = "0.1.0"


def _json(value: dict) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _insert_failed_run(
    connection: sqlite3.Connection,
    document: Document,
    *,
    error: str,
    started_at: str,
    metrics: dict,
) -> None:
    run_id = stable_id(
        "run", document.edition_id, document.canonical_hash(), "failed", error[:80]
    )
    exists = connection.execute(
        "SELECT 1 FROM extraction_run WHERE run_id = ?", (run_id,)
    ).fetchone()
    if exists:
        return
    # A failed run still needs a valid raw_file_id; fall back to any raw file of the
    # edition when the document's seed is the thing that is wrong.
    run_raw_file = document.raw_file_id
    if not _raw_file_exists(connection, run_raw_file):
        fallback = connection.execute(
            "SELECT raw_file_id FROM raw_file WHERE edition_id = ? "
            "ORDER BY byte_size DESC LIMIT 1",
            (document.edition_id,),
        ).fetchone()
        if fallback is None:
            return
        run_raw_file = fallback["raw_file_id"]
    connection.execute(
        "INSERT INTO extraction_run (run_id, edition_id, raw_file_id, extractor_name, "
        "extractor_version, status, metrics_json, started_at, finished_at, error) "
        "VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?, ?)",
        (
            run_id,
            document.edition_id,
            run_raw_file,
            document.extractor_name,
            document.extractor_version or EXTRACTOR_FALLBACK_VERSION,
            _json(metrics),
            started_at,
            utc_now(),
            error,
        ),
    )
    connection.commit()


def persist_document(
    connection: sqlite3.Connection,
    document: Document,
    *,
    force: bool = False,
) -> dict:
    """Persist ``document``; return ``{status, run_id, inserted, replayed, errors}``.

    Replaying identical content is idempotent: the same canonical hash yields the same
    ``run_id`` and no duplicate rows.
    """
    started_at = utc_now()
    counts = document.counts()
    errors = document.validate()
    if errors:
        error = "validation failed: " + "; ".join(errors)
        _insert_failed_run(
            connection,
            document,
            error=error,
            started_at=started_at,
            metrics={"validation": {"ok": False, "errors": errors}, **counts},
        )
        return {"status": "failed", "run_id": None, "inserted": False,
                "replayed": False, "errors": errors}

    run_id = stable_id("run", document.edition_id, document.canonical_hash())
    existing = connection.execute(
        "SELECT run_id, status FROM extraction_run WHERE run_id = ?", (run_id,)
    ).fetchone()
    if existing is not None and existing["status"] == "succeeded":
        return {"status": "succeeded", "run_id": run_id, "inserted": False,
                "replayed": True, "errors": []}

    # Ensure the seed raw file exists before opening the write transaction.
    seed = connection.execute(
        "SELECT 1 FROM raw_file WHERE raw_file_id = ?", (document.raw_file_id,)
    ).fetchone()
    if seed is None:
        error = f"unknown seed raw_file_id: {document.raw_file_id}"
        _insert_failed_run(
            connection,
            document,
            error=error,
            started_at=started_at,
            metrics={"validation": {"ok": True, "errors": []}, **counts},
        )
        return {"status": "failed", "run_id": None, "inserted": False,
                "replayed": False, "errors": [error]}

    try:
        sequence = 0
        for session_index, session in enumerate(document.sessions, start=1):
            session_raw = session.raw_file_id or document.raw_file_id
            if not _raw_file_exists(connection, session_raw):
                raise DocumentError([f"unknown raw_file_id on session: {session_raw}"])
            session_ordinal = session.ordinal if session.ordinal is not None else session_index
            session_id = stable_id(
                "session",
                document.edition_id,
                session.name,
                session.starts_at or "",
                str(session_ordinal),
            )
            connection.execute(
                "INSERT OR IGNORE INTO session (session_id, edition_id, raw_file_id, name, "
                "starts_at, room, ordinal, extractor_name, extractor_version, extracted_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    session_id,
                    document.edition_id,
                    session_raw,
                    session.name,
                    session.starts_at,
                    session.room,
                    session_ordinal,
                    document.extractor_name,
                    document.extractor_version,
                    started_at,
                ),
            )
            for paper_index, paper in enumerate(session.papers, start=1):
                sequence += 1
                paper_raw = paper.raw_file_id or session_raw
                if not _raw_file_exists(connection, paper_raw):
                    raise DocumentError([f"unknown raw_file_id on paper: {paper_raw}"])
                paper_id = stable_id(
                    "paper", session_id, paper.title, str(paper_index)
                )
                connection.execute(
                    "INSERT OR IGNORE INTO paper (paper_id, session_id, raw_file_id, title, "
                    "abstract, paper_url, doi, external_paper_id, verify_status, "
                    "extractor_name, extractor_version, extracted_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?)",
                    (
                        paper_id,
                        session_id,
                        paper_raw,
                        paper.title,
                        paper.abstract,
                        paper.paper_url,
                        paper.doi,
                        paper.external_paper_id,
                        document.extractor_name,
                        document.extractor_version,
                        started_at,
                    ),
                )
                for author in paper.authors:
                    author_raw = author.raw_file_id or paper_raw
                    if not _raw_file_exists(connection, author_raw):
                        raise DocumentError(
                            [f"unknown raw_file_id on author: {author_raw}"]
                        )
                    author_id = stable_id(
                        "author", paper_id, str(author.position), author.name
                    )
                    connection.execute(
                        "INSERT OR IGNORE INTO paper_author (paper_author_id, paper_id, "
                        "raw_file_id, author_name_raw, affiliation_raw, position, "
                        "is_presenter, role, extractor_name, extractor_version, extracted_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            author_id,
                            paper_id,
                            author_raw,
                            author.name,
                            author.affiliation_raw,
                            author.position,
                            None if author.is_presenter is None else int(author.is_presenter),
                            author.role,
                            document.extractor_name,
                            document.extractor_version,
                            started_at,
                        ),
                    )

        metrics = {
            "validation": {"ok": True, "errors": []},
            **counts,
            "canonical_hash": document.canonical_hash(),
            "raw_files": sorted(
                {
                    item.raw_file_id or document.raw_file_id
                    for session in document.sessions
                    for paper in session.papers
                    for item in [session, paper, *paper.authors]
                }
            ),
        }
        connection.execute(
            "INSERT INTO extraction_run (run_id, edition_id, raw_file_id, extractor_name, "
            "extractor_version, status, metrics_json, started_at, finished_at, error) "
            "VALUES (?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, NULL)",
            (
                run_id,
                document.edition_id,
                document.raw_file_id,
                document.extractor_name,
                document.extractor_version,
                _json(metrics),
                started_at,
                utc_now(),
            ),
        )
        connection.commit()
    except Exception as exc:  # noqa: BLE001 - recorded as a failed run, rows rolled back
        connection.rollback()
        error = f"{type(exc).__name__}: {exc}"
        _insert_failed_run(
            connection,
            document,
            error=error,
            started_at=started_at,
            metrics={"validation": {"ok": True, "errors": []}, **counts},
        )
        return {"status": "failed", "run_id": None, "inserted": False,
                "replayed": False, "errors": [error]}

    return {"status": "succeeded", "run_id": run_id, "inserted": True,
            "replayed": False, "errors": [], "metrics": metrics}


def _raw_file_exists(connection: sqlite3.Connection, raw_file_id: str) -> bool:
    return (
        connection.execute(
            "SELECT 1 FROM raw_file WHERE raw_file_id = ?", (raw_file_id,)
        ).fetchone()
        is not None
    )

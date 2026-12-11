"""Build the (EC)^2 2026 Document from its archived single-page agenda.

The Aarhus programme is one HTML page (plenaries, named lectures and poster
lists) parsed by :func:`extract.program_suite.parse_ec2`. The published envelope
carries the time on each paper, so every session takes the start clock of its
papers; sessions are labelled with their day so the two days stay apart.
"""
from __future__ import annotations

import sqlite3

from extract.adapters import document_from_published
from extract.document import Document
from extract.eea_html import _resolve_storage_path
from extract.program_suite import (
    CONFERENCES,
    EXTRACTOR,
    EXTRACTOR_VERSION,
    PARSERS,
    _finalize,
    _html_lines,
    _merge_wrapped,
)


def _annotate_session_titles(data: dict, conf: dict) -> None:
    """Prefix each session title with its weekday and give it the day's start."""
    day = conf["start_date"]
    for session in data.get("sessions") or []:
        title = session.get("session_title") or ""
        if title.startswith("Plenary V") or "Saturday" in title:
            day = conf["end_date"]
        elif title.startswith("Plenary") or "Friday" in title:
            day = conf["start_date"]
        session["day"] = day
        weekday = "Fri" if day == conf["start_date"] else "Sat"
        if not title.startswith(("Fri ", "Sat ")):
            session["session_title"] = f"{weekday} · {title}"


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str | None = None,
    **_ignored,
) -> Document:
    """Build the (EC)^2 Document from its archived agenda page."""
    conf = CONFERENCES[edition_id]
    row = connection.execute(
        "SELECT raw_file_id, source_url, storage_path FROM raw_file "
        "WHERE edition_id = ? AND source_url = ? "
        "ORDER BY byte_size DESC LIMIT 1",
        (edition_id, conf["source_url"]),
    ).fetchone()
    if row is None:
        raise ValueError(f"{edition_id}: no archived agenda page for {conf['source_url']}")
    path = _resolve_storage_path(row["storage_path"])
    if not path.is_file():
        raise ValueError(f"{edition_id}: archived agenda missing at {path}")
    lines = _html_lines(path)
    if conf.get("merge_wrapped", True):
        lines = _merge_wrapped(lines)
    sessions = _finalize(PARSERS[edition_id](conf, lines))
    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from {path}")

    data = {"conference": conf, "sessions": []}
    for session in sessions:
        data["sessions"].append(
            {
                "session_title": session.title,
                "date": session.day,
                "start": session.papers[0].start if session.papers else None,
                "papers": [
                    {
                        "title": paper.title,
                        "authors": [author.name for author in paper.authors],
                        "presenter": next(
                            (
                                author.name
                                for author in paper.authors
                                if author.is_presenter
                            ),
                            None,
                        ),
                    }
                    for paper in session.papers
                ],
            }
        )
    _annotate_session_titles(data, conf)
    envelope = dict(data, scrape_metadata={"source_url": row["source_url"]})

    lookup = {
        "seed": row["raw_file_id"],
        "by_url": {row["source_url"]: row["raw_file_id"]},
    }
    document = document_from_published(
        envelope,
        edition_id=edition_id,
        extractor_name=EXTRACTOR,
        extractor_version=EXTRACTOR_VERSION,
        raw_lookup=lookup,
        source_family=family or "static_html",
    )
    for source, converted in zip(data["sessions"], document.sessions):
        start = source.get("start")
        converted.starts_at = f"{source['date']}T{start}" if start else source["date"]
    return document

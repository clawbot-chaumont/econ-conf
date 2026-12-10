"""Adapters that turn offline extractor output into the shared Document contract.

Two shapes exist in the repository:

* family extractors publish a uniform ``{conference, sessions, participants}`` JSON
  envelope from archived raw files;
* the Conftool extractor writes one ``{raw_file, document}`` JSON per session.

Both are converted here without network access. Per-author affiliations are taken from
the author/participant record, never copied from a paper-level list, which is what the
legacy IFABS defect did.
"""
from __future__ import annotations

import ast
import json
import re
import sqlite3
from pathlib import Path

from extract.document import Author, Document, Paper, Session, is_non_paper_title

_PLACEHOLDER = re.compile(
    r"^(author\s*\d+|tba|tbd|n/?a|unknown|none|todo|paper\s*\d+)$", re.IGNORECASE
)


def raw_file_lookup(connection: sqlite3.Connection, edition_id: str) -> dict:
    """Return ``{source_url: raw_file_id}`` plus a seed id for one edition."""
    rows = connection.execute(
        "SELECT raw_file_id, source_url, byte_size, headers_json FROM raw_file "
        "WHERE edition_id = ? ORDER BY byte_size DESC",
        (edition_id,),
    ).fetchall()
    by_url: dict[str, str] = {}
    seed: str | None = None
    for row in rows:
        if row["source_url"] and row["source_url"] not in by_url:
            by_url[row["source_url"]] = row["raw_file_id"]
        seed = seed or row["raw_file_id"]
    return {"by_url": by_url, "seed": seed}


def _participant_affiliations(data: dict) -> dict[str, str | None]:
    mapping: dict[str, str | None] = {}
    for participant in data.get("participants") or []:
        name = participant.get("name")
        if not name:
            continue
        institutions = participant.get("institutions") or participant.get("institution")
        if isinstance(institutions, str):
            institutions = [institutions]
        cleaned = [item for item in (institutions or []) if item]
        mapping[name] = "; ".join(cleaned) if cleaned else None
    return mapping


def _parse_author_item(item) -> tuple[str | None, str | None]:
    """Return ``(name, affiliation)`` for a string or legacy dict-like author."""
    if isinstance(item, dict):
        name = item.get("name") or item.get("author")
        institutions = item.get("institutions") or item.get("institution")
    else:
        text = str(item).strip()
        name = text
        institutions = None
        if text.startswith("{") and ("'name'" in text or '"name"' in text):
            try:
                parsed = ast.literal_eval(text)
            except (SyntaxError, ValueError):
                parsed = None
            if isinstance(parsed, dict):
                name = parsed.get("name") or parsed.get("author")
                institutions = (
                    parsed.get("institutions") or parsed.get("institution")
                )
    if isinstance(institutions, str):
        institutions = [institutions]
    cleaned = [value for value in (institutions or []) if value]
    cleaned_name = str(name).strip() if name else None
    if cleaned_name and _PLACEHOLDER.fullmatch(cleaned_name):
        cleaned_name = None
    return (cleaned_name, "; ".join(cleaned) or None)


def _presenter_names(paper: dict) -> set[str]:
    names = set()
    for key in ("presenter", "contributor"):
        value = paper.get(key)
        if value:
            names.add(value)
    return names


def document_from_published(
    data: dict,
    *,
    edition_id: str,
    extractor_name: str,
    extractor_version: str,
    raw_lookup: dict,
    source_family: str | None = None,
) -> Document:
    """Convert the uniform published envelope into a Document."""
    seed = raw_lookup.get("seed")
    by_url = raw_lookup.get("by_url") or {}
    source_url = (data.get("scrape_metadata") or {}).get("source_url")
    seed = by_url.get(source_url, seed)
    if not seed:
        raise ValueError(f"{edition_id}: no raw_file row to seed the document")
    affiliations = _participant_affiliations(data)
    sessions: list[Session] = []
    for ordinal, raw_session in enumerate(data.get("sessions") or [], start=1):
        session_raw = by_url.get(source_url, seed)
        papers: list[Paper] = []
        for raw_paper in raw_session.get("papers") or []:
            raw_name = raw_paper.get("title")
            if not raw_name or _PLACEHOLDER.fullmatch(str(raw_name).strip()):
                continue
            parsed_authors = [
                _parse_author_item(item)
                for item in (raw_paper.get("authors") or [])
            ]
            parsed_authors = [
                (name, affiliation)
                for name, affiliation in parsed_authors
                if name
            ]
            if not parsed_authors:
                # Malformed rows with a title but no author (e.g. a time/room
                # line parsed as a paper) cannot satisfy the contract; skip them.
                continue
            if is_non_paper_title(
                str(raw_name),
                author_count=len(parsed_authors),
                has_abstract=bool(raw_paper.get("abstract")),
            ):
                # Breaks, remarks, panels and name-only keynote slots are not
                # research papers; keep them out of the paper table entirely.
                continue
            presenters = _presenter_names(raw_paper)
            paper_institutions = raw_paper.get("institutions") or []
            authors: list[Author] = []
            for position, (name, own_affiliation) in enumerate(parsed_authors, start=1):
                affiliation = affiliations.get(name) or own_affiliation
                if affiliation is None and len(parsed_authors) == 1 and paper_institutions:
                    affiliation = "; ".join(
                        item for item in paper_institutions if item
                    ) or None
                is_presenter = (
                    (name in presenters) if presenters else None
                )
                authors.append(
                    Author(
                        name=name,
                        position=position,
                        affiliation_raw=affiliation,
                        is_presenter=is_presenter,
                        role=None,
                        raw_file_id=session_raw,
                    )
                )
            papers.append(
                Paper(
                    title=raw_name,
                    authors=authors,
                    abstract=raw_paper.get("abstract"),
                    paper_url=raw_paper.get("paper_url") or raw_paper.get("pdf_url"),
                    doi=raw_paper.get("doi"),
                    external_paper_id=(
                        str(raw_paper.get("external_paper_id"))
                        if raw_paper.get("external_paper_id") is not None
                        else (
                            str(raw_paper.get("external_id"))
                            if raw_paper.get("external_id") is not None
                            else None
                        )
                    ),
                    raw_file_id=session_raw,
                )
            )
        sessions.append(
            Session(
                name=raw_session.get("session_title")
                or raw_session.get("title")
                or f"Session {ordinal}",
                papers=papers,
                room=raw_session.get("room"),
                starts_at=None,
                ordinal=ordinal,
                raw_file_id=session_raw,
            )
        )
    sessions = [session for session in sessions if session.papers]
    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=extractor_name,
        extractor_version=extractor_version,
        raw_file_id=seed,
        source_family=source_family,
    )


def document_from_conftool(
    records: list[dict],
    *,
    edition_id: str,
    raw_lookup: dict,
    extractor_name: str = "extract.conftool",
    extractor_version: str = "0.1.0",
    source_family: str = "conftool",
) -> Document:
    """Convert Conftool per-session records into a Document."""
    by_url = raw_lookup.get("by_url") or {}
    seed = raw_lookup.get("seed")
    sessions: list[Session] = []
    seen: set[tuple[str, str, str]] = set()
    for ordinal, record in enumerate(records, start=1):
        document = record.get("document") or record
        session = document.get("session") or {}
        source_url = (document.get("source") or {}).get("url")
        raw_file_id = (
            by_url.get(source_url)
            or (record.get("raw_file") or {}).get("artifact_id")
            or seed
        )
        if not raw_file_id:
            continue
        key = (
            session.get("title") or "",
            session.get("date") or "",
            session.get("room") or "",
        )
        if key in seen:
            continue
        seen.add(key)
        papers: list[Paper] = []
        for raw_paper in document.get("papers") or []:
            title = raw_paper.get("title")
            if not title:
                continue
            authors: list[Author] = []
            position = 0
            for raw_author in raw_paper.get("authors") or []:
                position += 1
                institutions = raw_author.get("institutions") or []
                authors.append(
                    Author(
                        name=raw_author.get("name") or "",
                        position=position,
                        affiliation_raw=(
                            "; ".join(item for item in institutions if item) or None
                        ),
                        is_presenter=raw_author.get("is_presenter"),
                        role=None,
                        raw_file_id=raw_file_id,
                    )
                )
            for raw_discussant in raw_paper.get("discussants") or []:
                position += 1
                authors.append(
                    Author(
                        name=raw_discussant.get("name") or "",
                        position=position,
                        affiliation_raw=raw_discussant.get("institution") or None,
                        is_presenter=None,
                        role="discussant",
                        raw_file_id=raw_file_id,
                    )
                )
            papers.append(
                Paper(
                    title=title,
                    authors=authors,
                    abstract=raw_paper.get("abstract"),
                    paper_url=raw_paper.get("pdf_url"),
                    external_paper_id=(
                        str(raw_paper.get("external_id"))
                        if raw_paper.get("external_id") is not None
                        else None
                    ),
                    raw_file_id=raw_file_id,
                )
            )
        sessions.append(
            Session(
                name=session.get("title") or f"Session {ordinal}",
                papers=papers,
                room=session.get("room"),
                starts_at=None,
                ordinal=ordinal,
                raw_file_id=raw_file_id,
            )
        )
    if not seed and sessions:
        seed = sessions[0].raw_file_id
    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=extractor_name,
        extractor_version=extractor_version,
        raw_file_id=seed or "",
        source_family=source_family,
    )


def load_published(path: str | Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def load_conftool_outputs(directory: str | Path) -> list[dict]:
    records: list[dict] = []
    for path in sorted(Path(directory).glob("*.json")):
        if path.name == "summary.json":
            continue
        payload = json.loads(path.read_text(encoding="utf-8"))
        document = payload.get("document")
        if not isinstance(document, dict):
            continue
        records.append(payload)
    return records

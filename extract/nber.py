"""Offline extractor for the archived NBER Summer Institute printable agendas.

One archived agenda corresponds to one sub-conference and becomes one session,
named exactly as NBER prints it (for example
``SI 2026 Development of the American Economy``). Papers, authors and discussants
are read from the agenda markup; no network access and no heuristic title guess.

Usage: this module is routed automatically for ``sic-2026``; it is also runnable
through ``python -m extract.cli --edition sic-2026``.
"""
from __future__ import annotations

import re
import sqlite3
from pathlib import Path

from bs4 import BeautifulSoup

from extract.document import Author, Document, Paper, Session

EXTRACTOR = "extract.nber"
EXTRACTOR_VERSION = "0.1.0"
SOURCE_FAMILY = "static_html"
_AGENDA_SQL = re.compile(r"/agenda/simple_printable\?conf_id=")
_WHITESPACE = re.compile(r"\s+")
_PLACEHOLDER = re.compile(r"^(tba|tbd|n/?a|unknown|none|todo)$", re.IGNORECASE)


def _clean(value: str | None) -> str:
    return _WHITESPACE.sub(" ", (value or "").replace("\xa0", " ")).strip()


def _people(box, *, role: str | None) -> list[tuple[str, str | None]]:
    """Return ``(name, affiliation)`` pairs from an author/discussant block."""
    if box is None:
        return []
    people: list[tuple[str, str | None]] = []
    current: list | None = None
    for node in box.descendants:
        classes = getattr(node, "get", lambda _: [])("class") or []
        if "author-name" in classes or "discussant-name" in classes:
            name = _clean(node.get_text())
            if name and not _PLACEHOLDER.fullmatch(name):
                current = [name, None]
                people.append(current)
        elif "affiliation" in classes and current is not None and current[1] is None:
            current[1] = _clean(node.get_text()) or None
    return [(name, affiliation) for name, affiliation in people if name]


def _title(row) -> str | None:
    paragraph = row.select_one(".agenda-entry__info p")
    if paragraph is None:
        return None
    emphasis = paragraph.find("em")
    return _clean(emphasis.get_text()) if emphasis else None


def parse_agenda(html: str | bytes, *, raw_file_id: str, ordinal: int) -> Session:
    """Parse one printable agenda into a session with papers and people."""
    soup = BeautifulSoup(
        html.decode("utf-8", errors="replace") if isinstance(html, bytes) else html,
        "html.parser",
    )
    header = soup.select_one("tr.agenda-entry strong")
    name = _clean(header.get_text()) if header else ""
    if not name:
        title = soup.find("title")
        name = _clean(title.get_text()).removesuffix(" | NBER") if title else "NBER SI"
    room_node = soup.select_one(".room")
    room = _clean(room_node.get_text()) if room_node else None
    if room and room.lower().startswith("room:"):
        room = _clean(room.split(":", 1)[1])

    papers: list[Paper] = []
    seen_titles: set[str] = set()
    for row in soup.select("tr.agenda-entry"):
        authors_box = row.select_one(".paper-authors")
        if authors_box is None:
            continue
        paper_title = _title(row)
        if not paper_title:
            continue
        key = paper_title.casefold()
        if key in seen_titles:
            continue
        seen_titles.add(key)

        authors: list[Author] = []
        position = 0
        for person_name, affiliation in _people(authors_box, role="author"):
            position += 1
            authors.append(
                Author(
                    name=person_name,
                    position=position,
                    affiliation_raw=affiliation,
                    is_presenter=None,
                    role="author",
                    raw_file_id=raw_file_id,
                )
            )
        for person_name, affiliation in _people(
            row.select_one(".paper-discussants"), role="discussant"
        ):
            position += 1
            authors.append(
                Author(
                    name=person_name,
                    position=position,
                    affiliation_raw=affiliation,
                    is_presenter=False,
                    role="discussant",
                    raw_file_id=raw_file_id,
                )
            )
        if not authors:
            continue
        link = row.select_one(".paper-slides-url a[href]")
        papers.append(
            Paper(
                title=paper_title,
                authors=authors,
                paper_url=link["href"] if link else None,
                raw_file_id=raw_file_id,
            )
        )
    return Session(
        name=name,
        papers=papers,
        room=room,
        starts_at=None,
        ordinal=ordinal,
        raw_file_id=raw_file_id,
    )


def archived_agendas(
    connection: sqlite3.Connection, edition_id: str
) -> list[tuple[str, str, Path]]:
    """Return ``(raw_file_id, source_url, storage_path)`` for each archived agenda."""
    rows = connection.execute(
        "SELECT raw_file_id, source_url, storage_path FROM raw_file "
        "WHERE edition_id = ? ORDER BY source_url",
        (edition_id,),
    ).fetchall()
    agendas = [
        (row["raw_file_id"], row["source_url"], Path(row["storage_path"]))
        for row in rows
        if row["source_url"] and _AGENDA_SQL.search(row["source_url"])
    ]
    if not agendas:
        raise ValueError(
            f"{edition_id}: no archived NBER agendas; run `python -m collect.nber`"
        )
    return agendas


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str | None = None,
    published_path: str | Path | None = None,
    conftool_dir: str | Path | None = None,
) -> Document:
    """Build one Document from every archived agenda for ``edition_id``."""
    del published_path, conftool_dir
    agendas = archived_agendas(connection, edition_id)
    sessions: list[Session] = []
    for ordinal, (raw_file_id, _url, path) in enumerate(agendas, start=1):
        session = parse_agenda(
            path.read_bytes(), raw_file_id=raw_file_id, ordinal=ordinal
        )
        sessions.append(session)
    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=EXTRACTOR,
        extractor_version=EXTRACTOR_VERSION,
        raw_file_id=agendas[0][0],
        source_family=family or SOURCE_FAMILY,
    )

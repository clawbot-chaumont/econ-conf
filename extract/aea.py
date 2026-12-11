"""Offline extractor for the AEA/ASSA preliminary program (Stage 2).

Reads the archived bytes written by :mod:`collect.aea`:

* one ``listing`` page (only used as the seed raw file / fallback title), and
* one JSON ``search`` response that carries the complete, ordered session list, and
* one ``session`` HTML page per session with papers, authors, institutions,
  session chairs and abstracts.

It builds one :class:`extract.document.Document`; no network access. Poster titles
carry a program JEL hint in parentheses (``... (F1, G2)``); the hint is stripped
from the title and returned separately so the classifier can use it, matching the
existing ``aea-web`` program-JEL harvester.
"""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

from extract.document import (
    Author,
    Document,
    Paper,
    Session,
    is_non_paper_title,
    is_placeholder,
)

EXTRACTOR_NAME = "extract.aea"
EXTRACTOR_VERSION = "0.1.0"
DEFAULT_ARCHIVE_ROOT = Path("data/raw")

_WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday"
_DATE = re.compile(rf"({_WEEKDAY})[a-z]*,?\s+([A-Z][a-z]+)\.?\s+(\d{{1,2}}),?\s+(\d{{4}})", re.IGNORECASE)
_TIME = re.compile(r"(\d{1,2}):(\d{2})\s*(AM|PM)", re.IGNORECASE)
_JEL_TAG = re.compile(r"\s*\(([A-Z]\d{1,2}(?:\s*[,;]\s*[A-Z]\d{1,2})*)\s*\)\s*$")
_SESSION_NO = re.compile(r"^\(([A-Z]?\d+[A-Z]?)\)\s*")


def _text(node) -> str:
    return re.sub(r"\s+", " ", node.get_text(" ", strip=True)).strip() if node else ""


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _parse_date(text: str) -> str | None:
    match = _DATE.search(text or "")
    if not match:
        return None
    _, month, day, year = match.groups()
    try:
        from datetime import datetime

        parsed = datetime.strptime(f"{month[:3]} {day} {year}", "%b %d %Y")
    except ValueError:
        return None
    return parsed.date().isoformat()


def _start_minutes(text: str) -> int | None:
    match = _TIME.search(text or "")
    if not match:
        return None
    hour = int(match.group(1)) % 12
    minute = int(match.group(2))
    if match.group(3).upper() == "PM":
        hour += 12
    return hour * 60 + minute


def split_title_jel(title: str) -> tuple[str, str | None]:
    """Return ``(title_without_tags, jel or None)`` for a poster title."""
    cleaned = re.sub(r"\s+", " ", title or "").strip()
    match = _JEL_TAG.search(cleaned)
    if not match:
        return _SESSION_NO.sub("", cleaned), None
    jel = ", ".join(part.strip() for part in re.split(r"[,;]", match.group(1)))
    return _SESSION_NO.sub("", cleaned[: match.start()].strip()), jel


def _listing_order(search_payload: dict) -> list[dict]:
    """Return session metadata in programme order from the detailed search."""
    from bs4 import BeautifulSoup

    html = search_payload.get("searchResultsHtml") or ""
    soup = BeautifulSoup(html, "html.parser")
    order: list[dict] = []
    seen: set[str] = set()
    current_date: str | None = None
    for article in soup.select("article.session-item"):
        heading = article.find_previous("h2", class_="session-date")
        if heading is not None:
            parsed = _parse_date(heading.get_text(" ", strip=True))
            if parsed:
                current_date = parsed
        link = article.select_one("h3.title a")
        href = link.get("href") if link else ""
        match = re.search(r"(?:preliminary|program)/(\d+)", href or "")
        if not match:
            continue
        session_id = match.group(1)
        if session_id in seen:
            continue
        seen.add(session_id)
        host = None
        labels = article.select("span.association-name")
        for span in labels:
            if "label" in (span.get("class") or []):
                continue
            host = _text(span)
            break
        time_node = article.select_one(".date .time")
        date_node = article.select_one(".date")
        order.append(
            {
                "session_id": session_id,
                "ordinal": len(order) + 1,
                "title": _text(article.select_one("h3.title")),
                "session_type": _text(article.select_one("span.location")),
                "date": current_date or _parse_date(_text(date_node)),
                "start_minutes": _start_minutes(_text(time_node)),
                "room": _text(article.select_one("div.location")),
                "host": host,
            }
        )
    return order


def _session_starts_at(date: str | None, minutes: int | None) -> str | None:
    if not date:
        return None
    if minutes is None:
        return date
    return f"{date}T{minutes // 60:02d}:{minutes % 60:02d}"


def _paper_authors(paper_article) -> list[Author]:
    authors: list[Author] = []
    for position, author in enumerate(paper_article.select(".author"), start=1):
        name = _text(author.select_one(".name")).rstrip(",")
        if not name:
            continue
        organizations = [
            _text(org) for org in author.select(".organization") if _text(org)
        ]
        affiliation = "; ".join(dict.fromkeys(organizations)) or None
        marker = author.select_one(".presenting-author")
        authors.append(
            Author(
                name=name,
                position=len(authors) + 1,
                affiliation_raw=affiliation,
                is_presenter=True if marker is not None else None,
            )
        )
    return authors


def _paper_abstract(paper_article) -> str | None:
    node = paper_article.select_one("section.abstract")
    if node is None:
        return None
    heading = node.select_one(".abstract-title")
    if heading is not None:
        heading.extract()
    text = re.sub(r"\s+", " ", node.get_text(" ", strip=True)).strip()
    return text or None


def parse_session_page(html: bytes | str, meta: dict) -> Session | None:
    """Return the Session for one archived session page (``None`` if unusable)."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html, "html.parser")
    header = soup.select_one("section.session-detail") or soup
    title_node = header.select_one("h1")
    title = _text(title_node) or meta.get("title") or ""
    if not title:
        return None
    # Remove the session's own "(A07)" programme number from its title.
    title = _SESSION_NO.sub("", title).strip() or title

    room = meta.get("room") or None
    papers: list[Paper] = []
    for article in header.select("article.paper"):
        raw_title = _text(article.select_one(".paper-title"))
        if not raw_title:
            continue
        clean_title, program_jel = split_title_jel(raw_title)
        authors = _paper_authors(article)
        abstract = _paper_abstract(article)
        if not authors or is_placeholder(clean_title):
            continue
        if is_non_paper_title(
            clean_title, author_count=len(authors), has_abstract=bool(abstract)
        ):
            continue
        papers.append(
            Paper(
                title=clean_title,
                authors=authors,
                abstract=abstract,
                external_paper_id=program_jel,
            )
        )
    if not papers:
        return None
    return Session(
        name=title,
        papers=papers,
        room=room,
        starts_at=_session_starts_at(meta.get("date"), meta.get("start_minutes")),
        ordinal=meta.get("ordinal"),
    )


def _archive_index(root: Path) -> dict[str, list[dict]]:
    """Group archive sidecars by kind for one edition directory."""
    by_kind: dict[str, list[dict]] = {"listing": [], "search": [], "session": []}
    for meta_path in sorted(root.glob("*.meta.json")):
        meta = _read_json(meta_path)
        kind = meta.get("kind")
        if kind in by_kind:
            by_kind[kind].append(meta)
    return by_kind


def _latest(metas: list[dict]) -> dict | None:
    if not metas:
        return None
    return max(metas, key=lambda meta: meta.get("captured_at", ""))


def build_document(
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    edition_id: str = "aea-2027",
    **_: object,
) -> Document:
    """Build the aea edition Document from the archived listing + session pages."""
    root = Path(archive_root) / edition_id
    if not root.is_dir():
        raise ValueError(f"{edition_id}: no raw archive at {root}")
    by_kind = _archive_index(root)
    listing = _latest(by_kind["listing"])
    search = _latest(by_kind["search"])
    if listing is None or search is None:
        raise ValueError(f"{edition_id}: missing listing/search raw files")

    seed_raw_file_id = f"raw_{edition_id}_{listing['sha256'][:16]}"
    search_payload = _read_json(Path(search["storage_path"]))
    order = _listing_order(search_payload)
    by_id = {meta.get("source_url", "").rstrip("/").rsplit("/", 1)[-1]: meta
             for meta in by_kind["session"]}

    sessions: list[Session] = []
    for meta in order:
        page_meta = by_id.get(meta["session_id"])
        if page_meta is None:
            continue
        page = Path(page_meta["storage_path"])
        session = parse_session_page(page.read_bytes(), meta)
        if session is None:
            continue
        session.raw_file_id = (
            f"raw_{edition_id}_{page_meta['sha256'][:16]}"
        )
        sessions.append(session)

    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from archive")

    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=EXTRACTOR_NAME,
        extractor_version=EXTRACTOR_VERSION,
        raw_file_id=seed_raw_file_id,
        source_family="custom",
    )


def build_document_from_connection(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    published_path: str | Path | None = None,
    family: str | None = None,
    **_: object,
) -> Document:
    """Adapter signature used by ``extract.router.EDITION_ADAPTERS``.

    Editions archived only as static pages (no listing/search) rebuild from their
    published envelope instead of the live listing/search/session capture.
    """
    root = Path(archive_root) / edition_id
    kinds = _archive_index(root) if root.is_dir() else {}
    complete = bool(
        kinds.get("listing") and kinds.get("search") and kinds.get("session")
    )
    if not complete and published_path and Path(published_path).is_file():
        from extract.adapters import document_from_published, raw_file_lookup

        return document_from_published(
            _read_json(Path(published_path)),
            edition_id=edition_id,
            extractor_name=EXTRACTOR_NAME,
            extractor_version=EXTRACTOR_VERSION,
            raw_lookup=raw_file_lookup(connection, edition_id),
            source_family=family or "custom",
        )
    return build_document(archive_root, edition_id)

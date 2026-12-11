"""Build the AFA 2027 Document from its archived programme pages (static HTML).

The AFA management site serves one page per session
(``conference-session.php?s=<id>``). Each page carries the session title, the day,
the clock and the room in its header, then one ``<h5><a href="viewp.php?n=...">``
per paper, followed by one ``<h6>`` per author (``Name, <em>Affiliation</em>``), a
hidden ``<p class="abstract">`` and a ``Discussant:`` line. Panels and lectures use
the same heading for their speakers, which is why a session keeps everything under
its headings as paper records: the programme itself does not distinguish a panel
speaker from a paper author.

Only archived bytes are read; no network access happens here.
"""
from __future__ import annotations

import html as htmlmod
import re
import sqlite3
from datetime import date

from extract.document import Author, Document, Paper, Session
from extract.eea_html import _resolve_storage_path

EXTRACTOR = "extract.afa_html"
EXTRACTOR_VERSION = "1.0.0"

SESSION_URL = re.compile(r"conference-session\.php\?s=\d+")
_SESSION_BLOCK = re.compile(r'<div class="col-lg-12 "' , re.IGNORECASE)
_H5 = re.compile(r"<h5[^>]*>(.*?)</h5>", re.DOTALL | re.IGNORECASE)
_H6 = re.compile(r"<h6[^>]*>(.*?)</h6>", re.DOTALL | re.IGNORECASE)
_ABSTRACT = re.compile(r'<p class="abstract"[^>]*>(.*?)</p>', re.DOTALL | re.IGNORECASE)
_MONTHS = {
    m: i
    for i, m in enumerate(
        ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], start=1
    )
}
_DATE = re.compile(r"([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})")
_TIME = re.compile(r"(\d{1,2}):(\d{2})\s*(am|pm)", re.IGNORECASE)


def _text(value: str) -> str:
    value = re.sub(r"<br\s*/?>", " ", value, flags=re.IGNORECASE)
    value = re.sub(r"<[^>]+>", " ", value)
    return re.sub(r"\s+", " ", htmlmod.unescape(value)).strip(" \t\n\r·—-")


def _clock(block: str) -> str | None:
    match = _TIME.search(block)
    if not match:
        return None
    hour, minute, suffix = int(match.group(1)), int(match.group(2)), match.group(3).lower()
    if suffix == "pm" and hour != 12:
        hour += 12
    elif suffix == "am" and hour == 12:
        hour = 0
    return f"{hour:02d}:{minute:02d}"


def _day(block: str) -> date | None:
    match = _DATE.search(block)
    if not match:
        return None
    month = _MONTHS.get(match.group(1).lower()[:3])
    if not month:
        return None
    return date(int(match.group(3)), month, int(match.group(2)))


def _author(inner: str, position: int) -> Author | None:
    name = _text(re.sub(r"<em>.*?</em>", "", inner, flags=re.DOTALL)).rstrip(",;").strip()
    affiliation = re.search(r"<em>(.*?)</em>", inner, re.DOTALL)
    if not name or name.lower() in {"tba"}:
        return None
    lowered = name.lower()
    if lowered.startswith(
        ("chair", "discussant", "speaker", "moderator", "panelist", "presenter")
    ):
        return None
    return Author(
        name=name,
        position=position,
        affiliation_raw=(_text(affiliation.group(1)) or None) if affiliation else None,
    )



def _is_collection(header: str) -> bool:
    """A session header that points at an online paper collection, not a session."""
    return "collection for" in _text(header).lower() or "online collection" in _text(
        header
    ).lower()


def parse_session(page: str) -> Session | None:
    """Parse one archived AFA session page into a Session (None when there is none)."""
    title_match = re.search(r"<h2[^>]*>(.*?)</h2>", page, re.DOTALL | re.IGNORECASE)
    if not title_match:
        return None
    title = _text(title_match.group(1))
    header = page[: _H5.search(page).start()] if _H5.search(page) else page
    meta = re.search(r'<div class="post-meta">(.*?)</div>', header, re.DOTALL | re.IGNORECASE)
    meta_text = meta.group(1) if meta else ""
    room = None
    room_match = re.search(
        r'fa-map-marker"></i>\s*(.*?)\s*</p>', meta_text, re.DOTALL | re.IGNORECASE
    )
    if room_match:
        room = _text(room_match.group(1))
    day = _day(meta_text)

    papers: list[Paper] = []
    h5s = list(_H5.finditer(page))
    # Papers selected into an online AI-authored collection are not presented at
    # the meeting; the programme page lists them only as a reading list after the
    # session's own papers. Stop at the first heading that follows that preamble.
    collection_at = len(page)
    for match in re.finditer(r"<br\s*/?>\s*<hr\s*/?>\s*(<h5[^>]*>)", page, re.IGNORECASE):
        if _is_collection(page[: match.start()]):
            collection_at = match.start(1)
            break
    for index, match in enumerate(h5s):
        if match.start() >= collection_at:
            break
        end = h5s[index + 1].start() if index + 1 < len(h5s) else collection_at
        chunk = page[match.end() : end]
        block = match.group(1)
        href = re.search(r'href="([^"]+)"', block)
        paper_url = htmlmod.unescape(href.group(1)) if href else None
        paper_title = _text(block)
        if paper_title.lower() in {"papers:", "speakers:", "panelists:"}:
            continue
        authors: list[Author] = []
        for h6 in _H6.finditer(chunk):
            author = _author(h6.group(1), len(authors) + 1)
            if author:
                authors.append(author)
        abstract = _ABSTRACT.search(chunk)
        papers.append(
            Paper(
                title=paper_title,
                authors=authors,
                abstract=_text(abstract.group(1)).removeprefix("Abstract: ").strip() or None,
                paper_url=paper_url,
                external_paper_id=(
                    re.search(r"n=(\d+)", paper_url).group(1)
                    if paper_url and re.search(r"n=(\d+)", paper_url)
                    else None
                ),
            )
        )
    if not papers:
        return None
    clock = _clock(meta_text)
    starts_at = f"{day.isoformat()}T{clock}:00" if day and clock else None
    room_suffix = f" · {room}" if room else ""
    return Session(name=f"{title}{room_suffix}", papers=papers, room=room, starts_at=starts_at)


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str | None = None,
    **_ignored,
) -> Document:
    rows = connection.execute(
        "SELECT raw_file_id, source_url, storage_path FROM raw_file "
        "WHERE edition_id = ? ORDER BY storage_path",
        (edition_id,),
    ).fetchall()
    sessions: list[Session] = []
    seed_raw_file: str | None = None
    seen_intro: set[str] = set()
    for row in rows:
        if not SESSION_URL.search(row["source_url"]):
            continue
        path = _resolve_storage_path(row["storage_path"])
        if not path.is_file():
            raise ValueError(f"{edition_id}: archived page missing at {path}")
        session = parse_session(path.read_text(encoding="utf-8", errors="replace"))
        if session is None:
            continue
        session.raw_file_id = row["raw_file_id"]
        for paper in session.papers:
            paper.raw_file_id = row["raw_file_id"]
            for author in paper.authors:
                author.raw_file_id = row["raw_file_id"]
        key = f"{session.name}|{session.starts_at}"
        if key in seen_intro:
            continue
        seen_intro.add(key)
        sessions.append(session)
        seed_raw_file = seed_raw_file or row["raw_file_id"]
    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from archived programme")
    sessions.sort(key=lambda s: (s.starts_at or "9999", s.name))
    for ordinal, session in enumerate(sessions):
        session.ordinal = ordinal
    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=EXTRACTOR,
        extractor_version=EXTRACTOR_VERSION,
        raw_file_id=seed_raw_file,
        source_family="static_html",
    )

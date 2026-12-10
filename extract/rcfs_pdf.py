"""RCFS Winter Conference programme extractor (2026).

The RCFS (Review of Corporate Finance Studies) Winter Conference publishes a short
single-column PDF. After the organizers header each day reads::

    Saturday, February 14
    Breakfast: 7:30 a.m. to 8:00 a.m. – Location: Azucenas Foyer
    Session 1 (8:00 a.m. to 9:30 a.m.) – Location: Azucenas Ballroom
    Financial Intermediation
    Session Chair: John Graham, Duke University
    The Lending Technology of Direct Lenders in Private Credit by Amir Sufi,
    University of Chicago (joint with Young Soo Jang and Dasol Kim)
    Discussant: Tetiana Davydiuk, Johns Hopkins University

Sessions are numbered ``Session N (...)`` or ``Session N: time`` and their title is
the following line. Each paper is ``<title> by <Name>, <Institution>`` with the
presenting author's institution inline; co-authors follow ``joint with`` / ``with``
and have no institution in the source. The first author is the presenter (same
fallback as the CEPR Paris PDF path). Offline parse; reuses the shared CEPR model
and ``build``.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pymupdf

from extract.cepr import (
    Author,
    Paper,
    Session,
    _clean,
    _stable_id,
    validate_sessions,
)
from extract.cepr import (
    build as _shared_build,
)
from extract.document import Author as DocAuthor
from extract.document import Document
from extract.document import Paper as DocPaper
from extract.document import Session as DocSession

EXTRACTOR = "extract.rcfs_pdf"
EXTRACTOR_VERSION = "0.1.0"

CONFERENCE = {
    "conference_id": "rcfs-2026",
    "name": "RCFS Winter Conference",
    "short_name": "RCFS",
    "year": 2026,
    "start_date": "2026-02-13",
    "end_date": "2026-02-15",
    "location": "San Juan, Puerto Rico",
    "source_url": (
        "https://sfs.org/wp-content/uploads/2026/02/2026-RCFS-Winter-Conference-Prog.pdf"
    ),
    "program_type": "rcfs_pdf",
}

_MONTHS = {
    m: i
    for i, m in enumerate(
        ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
        start=1,
    )
}
_DATE_RE = re.compile(r"^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s*(\w+)\s+(\d{1,2})")
_SESSION_RE = re.compile(r"^Session\s+(\d+)\s*[\(:]?\s*(.*)$", re.IGNORECASE)
_CHAIR_RE = re.compile(r"^Session Chair:\s*(.+)$", re.IGNORECASE)
_DISCUSSANT_RE = re.compile(r"^Discussant:\s*(.+)$", re.IGNORECASE)
_SPEAKER_LINE_RE = re.compile(r"\sby\s", re.IGNORECASE)
_NON_PAPER_RE = re.compile(
    r"^(Breakfast|Lunch|Break|Refreshments|Dinner|Opening reception|Allocated time|"
    r"EARLY AFTERNOON)\b",
    re.IGNORECASE,
)
_JOINT_RE = re.compile(r"\s\((?:joint\s+with|with)\s*,?\s+(.+?)\)\s*\.?\s*$", re.IGNORECASE)
_ORGANIZERS_RE = re.compile(r"^Organizers?:", re.IGNORECASE)


def _page_lines(path: Path) -> list[str]:
    doc = pymupdf.open(path)
    lines: list[str] = []
    for index in range(doc.page_count):
        for raw in doc[index].get_text().splitlines():
            lines.append(_clean(raw))
    return lines


def _day(line: str) -> str | None:
    match = _DATE_RE.match(line)
    if not match:
        return None
    month = _MONTHS.get(match.group(2)[:3].lower())
    if not month:
        return None
    return f"2026-{month:02d}-{int(match.group(3)):02d}"


def _slot(line: str) -> tuple[str | None, str | None]:
    """Return ``(start, room)`` from a session header's parenthetical."""
    match = re.search(
        r"\(\s*(\d{1,2}):(\d{2})\s*(?:a\.?m\.?|p\.?m\.?)?", line, re.IGNORECASE
    )
    room = None
    room_match = re.search(r"Location:\s*(.+)$", line)
    if room_match:
        room = _clean(room_match.group(1))
    if not match:
        return None, room
    hour = int(match.group(1))
    if re.search(r"p\.?m", line[match.start() : match.end() + 6], re.IGNORECASE) and hour < 12:
        hour += 12
    return f"{hour:02d}:{match.group(2)}", room


def _name_and_institution(text: str) -> Author:
    text = _clean(text).rstrip(". ")
    if not text:
        return Author(name="")
    head, separator, tail = text.partition(",")
    name = _clean(head)
    institution = _clean(tail) if separator else ""
    return Author(name=name, institutions=[institution] if institution else [], raw=text)


def _parse_people(text: str) -> list[Author]:
    """Split a co-author list: commas and ``and`` separate bare names."""
    authors: list[Author] = []
    text = re.sub(r"\(([^)]*)\)", lambda m: m.group(1).strip(), _clean(text))
    for chunk in re.split(r",\s*(?:and\s+)?|\s+and\s+", text):
        name = _clean(chunk).strip(" .,")
        if name:
            authors.append(Author(name=name))
    return authors


def _split_speaker(block: str) -> tuple[str, list[Author]] | None:
    """Split ``<title> by <Name>, <Inst> (joint with <names>)`` into its parts."""
    match = _SPEAKER_LINE_RE.search(block)
    if not match:
        return None
    title = _clean(block[: match.start()]).rstrip(",.")
    rest = _clean(block[match.end() :])
    joint = _JOINT_RE.search(rest)
    coauthors: list[Author] = []
    if joint:
        coauthors = _parse_people(joint.group(1))
        rest = _clean(rest[: joint.start()])
    speaker, comma, institution = rest.partition(",")
    coauthor_split = re.search(r",\s*and\s+", rest)
    if coauthor_split:
        # ``Freda Fang, University of Toronto, and Mohaddeseh Heydari Nejad``
        coauthors = [
            *_parse_people(rest[coauthor_split.end() :]),
            *coauthors,
        ]
        speaker, comma, institution = rest[: coauthor_split.start()].partition(",")
    lead = _lead_author(_clean(speaker), _clean(institution) if comma else "")
    authors = [lead, *coauthors]
    authors[0].is_presenter = True
    return title, authors


_MISSING_COMMA_INSTITUTION = re.compile(
    r"^(?P<name>.+?)\s+(?P<inst>(?:The\s+)?(?:World Bank|IMF|[A-Z][\w&]*\s+Bank|"
    r"Federal Reserve|European Central Bank|OECD))$"
)


def _lead_author(name: str, institution: str) -> Author:
    """Return the presenting author, recovering an un-comma'd institution."""
    if not institution:
        missing = _MISSING_COMMA_INSTITUTION.match(name)
        if missing:
            name = _clean(missing.group("name"))
            institution = _clean(missing.group("inst"))
    return Author(
        name=name,
        institutions=[institution] if institution else [],
        raw=f"{name}, {institution}" if institution else name,
    )


def _parse_discussant(line: str) -> Author | None:
    text = _clean(_DISCUSSANT_RE.match(line).group(1))
    return _name_and_institution(text) if text else None


def parse_pdf(path: Path, conf: dict) -> list[Session]:
    lines = _page_lines(path)
    sessions: list[Session] = []
    current: Session | None = None
    current_day: str | None = None
    pending_title = False
    session_start: str | None = None
    buffer: list[str] = []

    def flush() -> None:
        nonlocal buffer
        if current is None or not buffer:
            buffer = []
            return
        parsed = _split_speaker(" ".join(buffer))
        if parsed:
            title, authors = parsed
            if title and not _NON_PAPER_RE.match(title):
                current.papers.append(
                    Paper(
                        title=title,
                        paper_id=_stable_id("paper", conf["conference_id"], title.casefold()),
                        authors=authors,
                        start=session_start,
                    )
                )
        buffer = []

    for line in lines:
        if not line:
            continue
        if _ORGANIZERS_RE.match(line):
            continue
        day = _day(line)
        if day:
            flush()
            current_day = day
            pending_title = False
            continue
        session_match = _SESSION_RE.match(line)
        if session_match:
            flush()
            current = Session(
                session_id=_stable_id(
                    "session", conf["conference_id"], session_match.group(1)
                ),
                title="",
                day=current_day,
            )
            session_start, current.room = _slot(line)
            sessions.append(current)
            pending_title = True
            continue
        if _NON_PAPER_RE.match(line):
            flush()
            pending_title = False
            continue
        if current is None:
            continue
        chair = _CHAIR_RE.match(line)
        if chair:
            flush()
            current.chair = _name_and_institution(chair.group(1))
            continue
        if _DISCUSSANT_RE.match(line):
            flush()
            discussant = _parse_discussant(line)
            if current.papers and discussant:
                current.papers[-1].discussant = discussant
            continue
        if pending_title:
            current.title = _clean(line)
            pending_title = False
            continue
        buffer.append(line)
    flush()
    return [session for session in sessions if session.title and session.papers]


def _archived_pdf(raw_dir: Path) -> Path:
    candidates = sorted(raw_dir.glob("*.pdf"))
    if candidates:
        return candidates[-1]
    raise SystemExit(f"no archived PDF in {raw_dir}")


def validate(sessions: list[Session]) -> list[str]:
    return validate_sessions(sessions)


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, list(sessions))
    data["scrape_metadata"]["pipeline"]["extractor"] = EXTRACTOR
    data["scrape_metadata"]["pipeline"]["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict = CONFERENCE) -> dict:
    sessions = parse_pdf(_archived_pdf(raw_dir), conf)
    data = build(conf, sessions)
    errors = validate(sessions)
    data["scrape_metadata"]["scraped_at"] = datetime.now(UTC).isoformat()
    data["scrape_metadata"]["validation_errors"] = errors
    rendered = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "data.json").write_text(rendered, encoding="utf-8")
    published.parent.mkdir(parents=True, exist_ok=True)
    published.write_text(rendered, encoding="utf-8")
    summary = dict(data["scrape_metadata"]["pipeline"])
    summary["validation_errors"] = len(errors)
    return summary


def _resolve_storage_path(storage_path: str) -> Path:
    candidate = Path(storage_path)
    if candidate.is_absolute() and candidate.is_file():
        return candidate
    for base in (Path.cwd(), Path(__file__).resolve().parents[1]):
        resolved = base / storage_path
        if resolved.is_file():
            return resolved
    return candidate


def _document_author(author: Author, position: int, role: str | None) -> DocAuthor:
    affiliation = "; ".join(author.institutions) or None
    return DocAuthor(
        name=author.name,
        position=position,
        affiliation_raw=affiliation,
        is_presenter=True if author.is_presenter else None,
        role=role,
    )


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str | None = None,
    **_ignored,
) -> Document:
    """Build the RCFS Document from its archived programme PDF."""
    row = connection.execute(
        "SELECT raw_file_id, storage_path FROM raw_file "
        "WHERE edition_id = ? AND (LOWER(COALESCE(content_type, '')) LIKE '%pdf%' "
        "OR LOWER(source_url) LIKE '%.pdf') ORDER BY byte_size DESC LIMIT 1",
        (edition_id,),
    ).fetchone()
    if row is None:
        raise ValueError(f"{edition_id}: no archived PDF raw file")
    path = _resolve_storage_path(row["storage_path"])
    if not path.is_file():
        raise ValueError(f"{edition_id}: archived PDF not found at {path}")
    sessions = parse_pdf(path, CONFERENCE)
    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from {path}")

    document_sessions: list[DocSession] = []
    for session in sessions:
        papers: list[DocPaper] = []
        for paper in session.papers:
            authors = [
                _document_author(author, index, None)
                for index, author in enumerate(paper.authors, start=1)
            ]
            if paper.discussant is not None:
                authors.append(
                    _document_author(paper.discussant, len(authors) + 1, "discussant")
                )
            papers.append(DocPaper(title=paper.title, authors=authors))
        document_sessions.append(
            DocSession(
                name=session.title,
                starts_at=session.day,
                room=session.room,
                papers=papers,
            )
        )
    return Document(
        edition_id=edition_id,
        sessions=document_sessions,
        extractor_name=EXTRACTOR,
        extractor_version=EXTRACTOR_VERSION,
        raw_file_id=row["raw_file_id"],
        source_family=family or "pdf",
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract the RCFS Winter Conference PDF")
    parser.add_argument("--raw-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.raw_dir, args.output_dir, args.published)
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

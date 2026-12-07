"""CEPR programme PDF extractor: offline parsing of an archived CEPR agenda PDF.

Reads only the PDF archived by :mod:`collect.program` (``data/raw/<edition_id>/``)
and never touches the network. The text layer is extracted with PyMuPDF and then
parsed as a flat list of visual lines, because CEPR agendas lay every block on its
own line(s):

* day headers: ``Thursday, 3 December`` (optionally preceded by a day theme such
  as ``Europe Day``) and a venue line (``Sciences Po, 27 Rue Saint-Guillaume``).
* session blocks, per parallel room::

      Room   Salle 1   Salle 2   Salle 3
      Session   Climate Change ...   Monetary Economics ...
      Chair: Patrick Bolton (Columbia University and CEPR)   Chair: ...

* one paper per time slot, per room::

      08h45 – 09h15   Financing Investment in Electricity
                      Olivier Darmouni (HEC Paris and CEPR), with Pari Sastry ...  09h15 ...

  The block wraps within its room column, so a paper spans several lines until the
  next slot time, the next block header, or the next day.

CEPR marks the presenter with a ``*`` after the name (ESSFM style) and joins
co-authors with ``with``. For the Paris agenda the scheduled speaker is the first
named author. Institutions are the parenthesised groups; ``and CEPR`` is treated as
a membership, not a second home institution.

Usage::

    python -m extract.cepr --edition ceprps-2026 --raw-dir data/raw/ceprps-2026

``essfm-2026`` stays supported by the parser for a future re-add, but it is not in the
registry (abandoned for now, ADR-018).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

import pymupdf

EXTRACTOR = "extract.cepr"
EXTRACTOR_VERSION = "0.1.0"

#: Per-edition conference metadata; both editions share CEPR's agenda layout.
CONFERENCES: dict[str, dict] = {
    "ceprps-2026": {
        "conference_id": "ceprps-2026",
        "name": "CEPR Paris Symposium",
        "short_name": "CEPRPS",
        "year": 2026,
        "start_date": "2026-12-03",
        "end_date": "2026-12-08",
        "location": "Paris, France",
        "source_url": (
            "https://cepr.org/system/files/2026-10/CEPR_Paris_Symposium_2026_Agenda.pdf"
        ),
        "program_type": "cepr_pdf_agenda",
    },
    "essfm-2026": {
        "conference_id": "essfm-2026",
        "name": "European Summer Symposium in Financial Markets (CEPR Gerzensee)",
        "short_name": "ESSFM",
        "year": 2026,
        "start_date": "2026-07-27",
        "end_date": "2026-07-31",
        "location": "Gerzensee, Switzerland",
        "source_url": "https://cepr.org/system/files/2026-05/ESSFMBCF_Programme26.pdf",
        "program_type": "cepr_pdf_programme",
    },
}

_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
}
_WEEKDAYS = (
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"
)
#: CEPR times look like ``08h45`` or ``9:45``; a slot is two of them around a dash.
_SLOT = re.compile(
    r"(?<!\d)(\d{1,2}[h:]\d{2})\s*[–\-—]\s*(\d{1,2}[h:]\d{2})(?!\d)"
)
_DAY_HEADER = re.compile(
    rf"^({'|'.join(_WEEKDAYS)}),\s*(\d{{1,2}})(?:st|nd|rd|th)?\s+([A-Za-z]+)\b"
)
#: ESSFM day rows: ``Monday, July 27th – New Issues ...`` (month before the day).
_DAY_HEADER_US = re.compile(
    rf"^({'|'.join(_WEEKDAYS)}),\s*([A-Za-z]+)\s+(\d{{1,2}})(?:st|nd|rd|th)?\b"
)

_CHAIR = re.compile(r"\bChair\s*:\s*", re.IGNORECASE)
_DISCUSSANT = re.compile(r"\bDiscussants?\s*:\s*", re.IGNORECASE)
_ROOM_MARKER = re.compile(r"^Rooms?$", re.IGNORECASE)
_SESSION_LABEL = re.compile(r"\bSessions?\b\s*", re.IGNORECASE)
_PANEL = re.compile(
    r"\b(Panel|Keynote(?: Lecture| Address)?|Opening|Roundtable)\b", re.IGNORECASE
)
_NON_PAPER = re.compile(
    r"^(registration|coffee|break|lunch|dinner|reception|welcome|buffet|"
    r"closing|drinks|poster)\b",
    re.IGNORECASE,
)
_LINE_NOISE = re.compile(r"^\s*(programme|program|page \d+|\d+\s*$)", re.IGNORECASE)


@dataclass
class Author:
    name: str
    institutions: list[str] = field(default_factory=list)
    is_presenter: bool = False
    raw: str | None = None


@dataclass
class Paper:
    title: str
    paper_id: str
    authors: list[Author] = field(default_factory=list)
    start: str | None = None
    end: str | None = None
    discussant: Author | None = None
    status: str | None = None


@dataclass
class Session:
    session_id: str
    title: str
    day: str | None = None
    room: str | None = None
    venue: str | None = None
    chair: Author | None = None
    papers: list[Paper] = field(default_factory=list)


def _clean(value: str | None) -> str:
    value = (value or "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", value).strip()


def _stable_id(prefix: str, *parts: str) -> str:
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def normalize_time(value: str | None) -> str | None:
    """Return ``HH:MM`` for ``8h45``/``9:45``/``08h45``, else ``None``."""
    if not value:
        return None
    match = re.fullmatch(r"\s*(\d{1,2})[h:](\d{2})\s*", value)
    if not match:
        return None
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def day_iso(value: str, year: int) -> str | None:
    """Convert a ``Thursday, 3 December``/``Monday, July 27th`` header to ISO."""
    value = _clean(value)
    match = _DAY_HEADER.match(value)
    if match:
        month = _MONTHS.get(match.group(3).lower())
        if month:
            return f"{year:04d}-{month:02d}-{int(match.group(2)):02d}"
    match = _DAY_HEADER_US.match(value)
    if match:
        month = _MONTHS.get(match.group(2).lower())
        if month:
            return f"{year:04d}-{month:02d}-{int(match.group(3)):02d}"
    return None


def read_pdf_lines(path: Path) -> list[tuple[int, int, str]]:
    """Return ``(page, column, text)`` cells for a CEPR PDF.

    Words are grouped into baseline rows. Within a row, runs separated by a wide
    gap (``>= 14 pt``) are separate cells. The column index of a cell is computed
    from its left edge against document-wide column anchors: the distinct left
    edges of all wide-gap cells are clustered, and each cell snaps to its nearest
    anchor. A single-cell row (no wide gaps) is column ``0``. This keeps parallel
    room columns aligned even when some columns are empty on a given row.
    """
    document = pymupdf.open(path)
    pages = [(_page_row_cells(page)) for page in document]
    anchors = _column_anchors(pages)
    cells: list[tuple[int, int, str]] = []
    for number, rows in enumerate(pages, start=1):
        for row in rows:
            if len(row) == 1:
                text = _clean(row[0][2])
                if text:
                    cells.append((number, _snap(row[0][0], anchors) if anchors else 0, text))
                continue
            for x0, _x1, text in row:
                cleaned = _clean(text)
                if cleaned:
                    cells.append((number, _snap(x0, anchors), cleaned))
    return cells


def _page_row_cells(page: pymupdf.Page, gap: float = 14.0) -> list[list[tuple[float, float, str]]]:
    rows: dict[float, list[tuple[float, float, str]]] = {}
    for x0, y0, x1, _y1, word, *_ in page.get_text("words"):
        rows.setdefault(round(y0), []).append((x0, x1, word))
    result: list[list[tuple[float, float, str]]] = []
    for key in sorted(rows):
        words = sorted(rows[key], key=lambda token: token[0])
        cells: list[tuple[float, float, str]] = []
        x0, x1, text = words[0][0], words[0][1], words[0][2]
        for nx0, nx1, word in words[1:]:
            if nx0 - x1 >= gap:
                cells.append((x0, x1, text))
                x0, x1, text = nx0, nx1, word
            else:
                text += " " + word
                x1 = nx1
        cells.append((x0, x1, text))
        result.append(cells)
    return result


def _column_anchors(pages: list[list[list[tuple[float, float, str]]]]) -> list[float]:
    edges: list[float] = []
    for rows in pages:
        for row in rows:
            if len(row) > 1:
                edges.append(row[0][0])
                for x0, _x1, _t in row[1:]:
                    edges.append(x0)
    edges.sort()
    clusters: list[list[float]] = []
    for x in edges:
        if clusters and x - clusters[-1][-1] <= 25:
            clusters[-1].append(x)
        else:
            clusters.append([x])
    return [sum(group) / len(group) for group in clusters]


def _snap(x: float, anchors: list[float]) -> int:
    if not anchors:
        return 0
    return min(range(len(anchors)), key=lambda i: abs(anchors[i] - x))


def _clean_institutions(value: str) -> list[str]:
    """Split parenthesised institutions, dropping the ``CEPR`` membership token."""
    parts = [part.strip() for part in re.split(r",| and ", value) if part.strip()]
    return [part for part in parts if part.casefold() != "cepr"]


def parse_people(text: str, presenter_first: bool = True) -> list[Author]:
    """Parse ``Name (Inst and Inst), with Coauthor (Inst)`` into authors.

    ``*`` after a name marks the presenter. ``with`` separates the presenting
    author(s) from the co-authors. Institutions are the parenthesised group that
    follows each name; ``and CEPR`` is dropped (a CEPR fellowship, not a home
    institution). When no ``*`` is present and ``presenter_first`` is set, the first
    named author is the presenter (Paris agenda convention).
    """
    text = _clean(text).rstrip(". ")
    if not text:
        return []
    # A wrapped author list is sometimes isolated in its own parentheses:
    # ``(A Name, B Name *)`` — unwrap it so only the names remain.
    unwrapped = re.fullmatch(r"\((.*)\)", text)
    if unwrapped and "(" not in unwrapped.group(1):
        text = _clean(unwrapped.group(1))
    lead, separator, rest = text.partition(" with ")

    def split_group(group: str) -> list[str]:
        pieces: list[str] = []
        depth = 0
        current = ""
        for char in group:
            if char == "(":
                depth += 1
            elif char == ")":
                depth = max(0, depth - 1)
            if char == "," and depth == 0:
                pieces.append(current)
                current = ""
                continue
            current += char
        if current:
            pieces.append(current)
        return pieces

    authors: list[Author] = []

    def add(segment: str) -> None:
        segment = _clean(segment)
        segment = re.sub(r"^with\s+", "", segment)
        if not segment:
            return
        match = re.search(r"\((.*?)\)\s*$", segment)
        institutions = _clean_institutions(match.group(1)) if match else []
        name_raw = segment[: match.start()] if match else segment
        name_raw = _clean(name_raw).lstrip(",")
        is_presenter = "*" in name_raw
        name = _clean(name_raw.replace("*", " ").replace(",", " "))
        if name.casefold() == "with":
            return
        if not name:
            return
        authors.append(
            Author(
                name=name,
                institutions=institutions,
                is_presenter=is_presenter,
                raw=_clean(segment.rstrip(", ")),
            )
        )

    def add_group(group: str) -> None:
        for piece in split_group(group):
            if re.search(r"\s(and|&)\s", piece) and "(" not in piece:
                for part in re.split(r"\s(?:and|&)\s", piece):
                    add(part)
            else:
                add(piece)

    add_group(lead)
    if separator and rest:
        add_group(rest)
    if presenter_first and authors and not any(author.is_presenter for author in authors):
        authors[0].is_presenter = True
    return authors


def _slot(line: str) -> tuple[str | None, str | None, str]:
    """Return ``(start, end, text_after_slot)`` when the line begins with a slot."""
    match = _SLOT.match(line)
    if not match:
        return None, None, line
    return normalize_time(match.group(1)), normalize_time(match.group(2)), line[match.end():]


def _is_noise(line: str) -> bool:
    return bool(_LINE_NOISE.match(line))


def _venue_in_text(line: str) -> str | None:
    match = re.search(
        r"([A-Z][\w' .&-]+,\s*\d[\w' .&-]*,\s*\d{5}\s*[A-Za-zÀ-ÿ ]*)", line
    )
    return _clean(match.group(1)) if match else None


def _session_titles(line: str) -> list[str]:
    """Return the session titles on a ``Session   A   B`` header row (legacy text form)."""
    line = _clean(line)
    if not _SESSION_LABEL.search(line):
        return []
    parts = re.split(r"\\s{2,}|\\bSessions?\\b\\s*", line)
    return [part for part in parts if part and part.casefold() not in {"session", "sessions"}]


def _day_heading_text(line: str) -> str | None:
    """Return the tracking heading after a day marker, e.g. ``New Issues in ...``."""
    parts = re.split(r"\\s+[–—-]\\s+", _clean(line), maxsplit=1)
    if len(parts) == 2 and parts[1]:
        return parts[1]
    return None


def parse_lines(
    cells: list[tuple],
    year: int,
    presenter_first: bool = True,
) -> list[Session]:
    """Parse CEPR agenda cells into sessions, papers, chairs and discussants.

    ``cells`` are ``(page, column, text)`` triples from :func:`read_pdf_lines`
    (plain ``(page, text)`` pairs are accepted and treated as column ``0``).
    ``column`` is the visual column index: on a parallel day each room is one
    column, otherwise everything is column ``0``.

    Iteration is row-major (page, then line, then column). A ``Session`` header row
    registers one session per non-empty title column. A paper starts on a slot line
    and extends with same-column lines until the next slot/session/room/day/page.
    """
    cells = [(e[0], e[-2] if len(e) == 3 else 0, e[-1]) for e in cells]
    sessions: list[Session] = []
    by_col: dict[int, Session] = {}
    active: dict[int, tuple[Session, Paper]] = {}
    buffer: dict[int, list[str]] = {}
    day: str | None = None
    venue: str | None = None
    heading: str | None = None
    multiroom = False
    page: int | None = None
    just_room = False

    def close(column: int) -> None:
        entry = active.pop(column, None)
        body = buffer.pop(column, [])
        if entry is None:
            return
        session, paper = entry
        _finalize_paper(paper, body, presenter_first)
        if paper.status != "logistics":
            session.papers.append(paper)

    def close_all() -> None:
        for column in list(active):
            close(column)

    def new_session(column: int, title: str) -> Session:
        session = Session(
            session_id=_stable_id("session", day or "", str(column), title),
            title=title,
            day=day,
            room=f"room-{column + 1}" if multiroom else None,
            venue=venue,
        )
        sessions.append(session)
        by_col[column] = session
        return session

    for page_number, column, text in cells:
        if page is not None and page_number != page:
            close_all()
        page = page_number
        line = text.strip()
        if not line or _is_noise(line):
            continue
        if len(line) < 40 and re.fullmatch(r"\d+(\s+\d+){2,}", line):
            continue

        if _DAY_HEADER.match(line) or _DAY_HEADER_US.match(line):
            close_all()
            by_col.clear()
            multiroom = False
            just_room = False
            day = day_iso(line, year) or day
            venue = None
            heading = _day_heading_text(line)
            continue

        combined_venue = _venue_in_text(line)
        start, end, after = _slot(line)
        if combined_venue and not start and not _CHAIR.search(line) \
                and not _SESSION_LABEL.search(line):
            venue = combined_venue
            for session in by_col.values():
                session.venue = session.venue or venue
            continue
        if combined_venue and start and after and _NON_PAPER.match(after):
            venue = combined_venue
            close_all()
            continue

        if _ROOM_MARKER.match(line):
            close_all()
            just_room = "room"
            continue
        if line.casefold() in {"session", "sessions"}:
            close_all()
            by_col.clear()
            multiroom = True
            just_room = "session"
            continue
        if _SESSION_LABEL.search(line) and not _SESSION_LABEL.fullmatch(line.strip()):
            close_all()
            by_col.clear()
            titles = _session_titles(line)
            multiroom = len(titles) > 1
            for index, title in enumerate(titles):
                new_session(index, title)
            just_room = False
            continue

        # The non-label columns of the ``Session`` row hold one title each.
        if (
            just_room == "session"
            and start is None
            and not _CHAIR.search(line)
            and not _DISCUSSANT.search(line)
            and column not in by_col
        ):
            new_session(column, line)
            continue
        if just_room == "session" and line.startswith("("):
            continue
        if start is not None:
            just_room = False

        if start is not None:
            close(column)
            if after and (_NON_PAPER.match(after) or _PANEL.search(after)):
                continue
            session = by_col.get(column)
            if session is None:
                session = new_session(column, heading or "Programme")
            paper = Paper(
                title=_clean(after),
                paper_id=_stable_id("paper", session.session_id, start, after),
                start=start,
                end=end,
            )
            active[column] = (session, paper)
            buffer[column] = []
            continue

        if _CHAIR.search(line):
            target = by_col.get(column)
            if target is not None and target.chair is None:
                people = parse_people(_CHAIR.sub("", line, count=1), presenter_first)
                if people:
                    target.chair = people[0]
            continue
        if _DISCUSSANT.search(line):
            box = active.get(column)
            if box is not None:
                people = parse_people(_DISCUSSANT.sub("", line, count=1),
                                      presenter_first=False)
                if people:
                    box[1].discussant = people[0]
            continue

        if column in active:
            buffer[column].append(line)

    close_all()
    return [session for session in sessions if session.papers or session.chair]




def _finalize_paper(paper: Paper, body: list[str], presenter_first: bool) -> None:
    """Fold the wrapped lines of one paper block into authors and discussant."""
    discussant: Author | None = None
    author_lines: list[str] = []
    for line in body:
        if _DISCUSSANT.search(line):
            people = parse_people(_DISCUSSANT.sub("", line, count=1), presenter_first=False)
            if people:
                discussant = people[0]
            continue
        if _CHAIR.search(line):
            continue
        author_lines.append(line)
    # An inline title may already carry the author block: ``Title (A, B *)``.
    inline = re.match(r"^(?P<title>[^()]+?)\s*\((?P<authors>.+\))$", paper.title or "")
    if inline:
        paper.title = _clean(inline.group("title"))
        author_lines.insert(0, "(" + inline.group("authors"))
    if not paper.title and author_lines:
        paper.title = _clean(author_lines[0])
        author_lines = author_lines[1:]
    you = _clean(" ".join(author_lines))
    if you:
        authors = parse_people(you, presenter_first)
        if authors:
            paper.authors = authors
    if discussant is not None:
        paper.discussant = discussant
    if _NON_PAPER.match(paper.title or "") and not paper.authors:
        paper.status = "logistics"


def parse_pdf(path: Path, conf: dict, presenter_first: bool = True) -> list[Session]:
    lines = read_pdf_lines(path)
    sessions = parse_lines(lines, conf["year"], presenter_first=presenter_first)
    for session in sessions:
        session.venue = session.venue or conf["location"].split(",")[0]
    return sessions


def validate_sessions(sessions: list[Session]) -> list[str]:
    errors: list[str] = []
    if not sessions:
        errors.append("no sessions extracted")
    for session in sessions:
        label = f"session {session.title!r} ({session.day or 'no day'})"
        if not session.title:
            errors.append("session without title")
        if not session.papers:
            errors.append(f"{label}: no papers")
        for paper in session.papers:
            if paper.status == "logistics":
                continue
            if not paper.title:
                errors.append(f"{label}: paper without title")
            if not paper.authors:
                errors.append(f"{label}: paper {paper.title!r} has no authors")
                continue
            if not any(author.is_presenter for author in paper.authors):
                errors.append(f"{label}: paper {paper.title!r} has no presenter")
            for author in paper.authors:
                if not author.name:
                    errors.append(f"{label}: paper {paper.title!r} author without name")
    return errors


def build(conf: dict, sessions: list[Session]) -> dict:
    session_records: list[dict] = []
    participants: dict[str, dict] = {}

    def register(author: Author, paper_title: str | None, role: str) -> None:
        key = author.name.casefold()
        record = participants.setdefault(
            key,
            {"name": author.name, "institutions": [], "is_presenter": False,
             "papers": [], "roles": []},
        )
        for institution in author.institutions:
            if institution not in record["institutions"]:
                record["institutions"].append(institution)
        record["is_presenter"] = record["is_presenter"] or author.is_presenter
        if paper_title and paper_title not in record["papers"]:
            record["papers"].append(paper_title)
        if role not in record["roles"]:
            record["roles"].append(role)

    for session in sessions:
        papers: list[dict] = []
        if session.chair:
            register(session.chair, None, "chair")
        for paper in session.papers:
            if paper.status == "logistics":
                continue
            for author in paper.authors:
                register(author, paper.title, "presenter" if author.is_presenter else "co-author")
            if paper.discussant:
                register(paper.discussant, paper.title, "discussant")
            papers.append(
                {
                    "title": paper.title,
                    "authors": [author.name for author in paper.authors],
                    "author_ids": [
                        _stable_id("person", author.name.casefold())
                        for author in paper.authors
                    ],
                    "author_institutions": {
                        author.name: author.institutions for author in paper.authors
                    },
                    "presenter": next(
                        (a.name for a in paper.authors if a.is_presenter), None
                    ),
                    "discussant": paper.discussant.name if paper.discussant else None,
                    "discussant_institutions": (
                        paper.discussant.institutions if paper.discussant else []
                    ),
                    "paper_id": paper.paper_id,
                    "time": f"{paper.start} - {paper.end}" if paper.start else None,
                }
            )
        session_records.append(
            {
                "session_title": session.title,
                "papers": papers,
                "chair": session.chair.name if session.chair else None,
                "chair_institutions": session.chair.institutions if session.chair else [],
                "date": session.day,
                "time": (
                    f"{session.papers[0].start} - {session.papers[-1].end}"
                    if session.papers else None
                ),
                "room": session.room,
                "venue": session.venue,
                "session_id": session.session_id,
            }
        )

    participant_records: list[dict] = []
    for record in sorted(participants.values(), key=lambda item: item["name"].casefold()):
        institutions = record["institutions"]
        institution: str | list[str]
        if not institutions:
            institution = []
        elif len(institutions) == 1:
            institution = institutions[0]
        else:
            institution = institutions
        participant_records.append(
            {
                "name": record["name"],
                "institution": institution,
                "is_presenter": record["is_presenter"],
                "papers": record["papers"],
                "institution_raw": institution,
                "institutions": institutions,
                "institution_ids": [],
                "roles": record["roles"],
                "person_id": _stable_id("person", record["name"].casefold()),
            }
        )

    paper_count = sum(len(session["papers"]) for session in session_records)
    with_affiliation = sum(1 for record in participant_records if record["institutions"])
    coverage = with_affiliation / len(participant_records) if participant_records else 0.0
    return {
        "conference": {
            key: conf[key]
            for key in ("name", "short_name", "year", "start_date", "end_date",
                        "location", "conference_id")
        },
        "scrape_metadata": {
            "scraped_at": datetime.now(UTC).isoformat(),
            "source_url": conf["source_url"],
            "program_available": bool(session_records),
            "program_type": conf["program_type"],
            "errors": [],
            "pipeline": {
                "extractor": EXTRACTOR,
                "extractor_version": EXTRACTOR_VERSION,
                "sessions": len(session_records),
                "papers": paper_count,
                "participants": len(participant_records),
                "affiliation_coverage": round(coverage, 4),
            },
        },
        "sessions": session_records,
        "participants": participant_records,
    }


def _archived_pdf(raw_dir: Path) -> Path:
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    for run in reversed(runs):
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in reversed(report.get("pages", []) + report.get("archived", [])):
            storage = Path(page.get("storage_path", ""))
            if storage.suffix == ".pdf" and storage.is_file():
                return storage
            sha = page.get("sha256")
            if sha:
                candidate = raw_dir / f"{sha}.pdf"
                if candidate.is_file():
                    return candidate
    candidates = sorted(raw_dir.glob("*.pdf"))
    if not candidates:
        raise SystemExit(f"no archived PDF in {raw_dir}")
    return candidates[-1]


def run(
    edition: str,
    raw_dir: Path,
    output_dir: Path,
    published: Path,
    presenter_first: bool = True,
) -> dict:
    conf = CONFERENCES[edition]
    sessions = parse_pdf(_archived_pdf(raw_dir), conf, presenter_first=presenter_first)
    data = build(conf, sessions)
    errors = validate_sessions(sessions)
    data["scrape_metadata"]["validation_errors"] = errors
    output_dir.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    (output_dir / "data.json").write_text(rendered, encoding="utf-8")
    published.parent.mkdir(parents=True, exist_ok=True)
    published.write_text(rendered, encoding="utf-8")
    summary = dict(data["scrape_metadata"]["pipeline"])
    summary["validation_errors"] = len(errors)
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract a CEPR programme PDF offline")
    parser.add_argument("--edition", choices=sorted(CONFERENCES), default="ceprps-2026")
    parser.add_argument("--raw-dir", type=Path, default=None)
    parser.add_argument("--output-dir", type=Path, default=None)
    parser.add_argument("--published", type=Path, default=None)
    parser.add_argument("--presenter-first", action="store_true", default=True)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    raw_dir = args.raw_dir or Path("data/raw") / args.edition
    output_dir = args.output_dir or Path("data/outputs") / args.edition
    published = args.published or Path("data/conferences") / args.edition.replace("-", "") / (
        "published/data.json"
    )
    summary = run(args.edition, raw_dir, output_dir, published,
                  presenter_first=args.presenter_first)
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        conf = CONFERENCES[args.edition]
        for error in validate_sessions(
            parse_pdf(_archived_pdf(raw_dir), conf, presenter_first=args.presenter_first)
        ):
            print(f"ERROR: {error}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

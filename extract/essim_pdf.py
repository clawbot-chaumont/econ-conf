"""CEPR European Summer Symposium in International Macroeconomics (ESSIM) PDF.

The ESSIM programme is a multi-page PDF that lays the three parallel rooms (``IMF``,
``MG``, ``MEF``) out as a ruled grid: every time slot is a row, every room a column,
and each paper sits in its own bordered cell::

    PARALLEL
    IMF (Salle Royale)   MG (Salle du Conseil)   MEF (Salle de conference)
    15.30 - 16.20
    The Macroeconomic Effects of        International Innovation ...    Disentangling ...
    Tariffs: Evidence From 180 Years    through Global Technology ...   Policy via Time-Varying ...
    *Tamar den Besten (Northwestern     Christian Fons-Rosen (Univ ...  *Christoph Grosse-Steffen ...
    University), Régis Barnichon ...    ...                            ...
    Discussant
    Morten Ravn (UCL and CEPR)          Alessandro Ferrari (UPF ...)    Panel

The PDF draws those cells as filled rectangles, so the grid is read from the page
geometry rather than guessed from column x-positions. Each paper cell holds its own
title, authors and (when there is one) its ``Discussant`` marker together — the
discussant's name is then the cell directly below. The left margin holds the time
slots and the ``Break``/``Lunch``/``Dinner`` rows that delimit the slots.

The presenter is marked with ``*`` before or after the name and co-authors are comma
separated; institutions are the parenthesised groups after each name, with ``and
CEPR`` (a CEPR fellowship) dropped. Plenary days are a single column with a
``Plenary Presentation:`` invitee and the paper being discussed.

Offline only: reads the PDF archived by :mod:`collect.program`.
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import pymupdf

from extract.cepr import Author, Paper, Session, _clean, _stable_id, validate_sessions
from extract.cepr import build as _shared_build
from extract.document import Author as DocAuthor
from extract.document import Document
from extract.document import Paper as DocPaper
from extract.document import Session as DocSession

EXTRACTOR = "extract.essim_pdf"
EXTRACTOR_VERSION = "0.1.0"

#: Per-edition metadata; both editions share CEPR's parallel-room programme layout.
CONFERENCES: dict[str, dict] = {
    "essim-2025": {
        "conference_id": "essim-2025",
        "name": (
            "CEPR European Summer Symposium in International Macroeconomics (ESSIM)"
        ),
        "short_name": "ESSIM",
        "year": 2025,
        "start_date": "2025-05-28",
        "end_date": "2025-05-30",
        "location": "Barcelona, Spain",
        "source_url": (
            "https://cepr.org/system/files/2025-05/32nd%20ESSIM%20Programme.pdf"
        ),
        "program_type": "essim_pdf_programme",
    },
    "essim-2026": {
        "conference_id": "essim-2026",
        "name": (
            "CEPR European Summer Symposium in International Macroeconomics (ESSIM)"
        ),
        "short_name": "ESSIM",
        "year": 2026,
        "start_date": "2026-05-20",
        "end_date": "2026-05-22",
        "location": None,
        "source_url": "https://cepr.org/system/files/2026-04/33rd_ESSIM_Programme.pdf",
        "program_type": "essim_pdf_programme",
    },
}

_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
}
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
_DAY_HEADER = re.compile(
    rf"^({'|'.join(_WEEKDAYS)}),\s*(\d{{1,2}})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{{4}})"
)
#: A slot row: ``15.30 - 16.20`` or ``14.00 - 15.00`` (dotted or colon).
_SLOT = re.compile(r"^(\d{1,2})[.:](\d{2})\s*[-–—]\s*(\d{1,2})[.:](\d{2})\b")
_ROOM_HEADER = re.compile(r"^(IMF|MG|MEF)\s*\((.+)\)\s*$")
_PLENARY_MARKER = re.compile(r"^PLENARY\b", re.IGNORECASE)
_PLENARY_INVITE = re.compile(r"^Plenary Presentation:\s*(.+)$", re.IGNORECASE)
_NON_PAPER = re.compile(
    r"^(break|lunch|dinner|cocktail|welcome|registration|coffee|drinks|reception|tea|"
    r"panel)\b",
    re.IGNORECASE,
)
#: Running page furniture and layout markers that never carry paper content.
_NOISE = re.compile(
    r"timings of all parallel sessions|\bIMF/MG:|^MEF:|\*?Indicates the presenter|"
    r"^Rooms:|^(PARALLEL|PLENARY)\b",
    re.IGNORECASE,
)
_PAGE_NUMBER = re.compile(r"^\d{1,3}$")
_DISCUSSANT = re.compile(r"^Discussants?\b", re.IGNORECASE)
_ORGANISERS = re.compile(r"^(Organisers|MEF Panelists)\b", re.IGNORECASE)

#: Room column x-bands are near-equal; a gap of this size (pt) separates the narrow
#: left margin column from the first room.
_MARGIN_WIDTH = 80.0


@dataclass(frozen=True)
class Cell:
    """One filled cell rectangle on a page, in PDF points."""

    x0: float
    y0: float
    x1: float
    y1: float
    text: str

    @property
    def top(self) -> float:
        return self.y0

    @property
    def bottom(self) -> float:
        return self.y1

    @property
    def center_x(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def width(self) -> float:
        return self.x1 - self.x0


def clean_slot(text: str) -> str | None:
    """Return ``HH:MM`` for a ``19.00``/``9:00`` slot start, else ``None``."""
    match = re.match(r"^\s*(\d{1,2})[.:](\d{2})", text)
    if not match:
        return None
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def _slot_range(text: str) -> str | None:
    """Return the start ``HH:MM`` of an ``HH.MM - HH.MM`` slot row, else ``None``."""
    match = _SLOT.match(_clean(text))
    if not match:
        return None
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def day_iso(text: str, year: int) -> str | None:
    """Convert a ``Wednesday, 20th May 2026`` header to an ISO date."""
    match = _DAY_HEADER.match(_clean(text))
    if not match:
        return None
    month = _MONTHS.get(match.group(3).lower())
    if not month:
        return None
    return f"{year:04d}-{month:02d}-{int(match.group(2)):02d}"


def _page_cells(page: pymupdf.Page) -> list[Cell]:
    """Return the programme's grid cells (outer filled rectangles) on one page.

    Filled rectangles come in nested pairs (a thin border plus its inner fill); only
    the outermost rectangles of width ``> 150`` pt are kept. Their text is read with a
    clip so each cell carries only its own content.
    """
    rects: list[pymupdf.Rect] = []
    for drawing in page.get_drawings():
        rect = drawing.get("rect")
        if rect is not None and rect.width > 150 and rect.height > 12:
            rects.append(rect)
    outer: list[pymupdf.Rect] = []
    for rect in rects:
        contained = any(
            other is not rect
            and other.x0 - 0.5 <= rect.x0
            and other.y0 - 0.5 <= rect.y0
            and other.x1 + 0.5 >= rect.x1
            and other.y1 + 0.5 >= rect.y1
            and other.width * other.height > rect.width * rect.height
            for other in rects
        )
        if not contained:
            outer.append(rect)
    cells: list[Cell] = []
    seen: set[tuple[int, int, int, int]] = set()
    for rect in outer:
        key = (round(rect.x0), round(rect.y0), round(rect.x1), round(rect.y1))
        if key in seen:
            continue
        seen.add(key)
        text = _clip_lines(page, rect)
        cells.append(Cell(rect.x0, rect.y0, rect.x1, rect.y1, text))
    cells.sort(key=lambda cell: (round(cell.y0), cell.x0))
    return cells


def _clip_lines(page: pymupdf.Page, rect: pymupdf.Rect) -> str:
    """Return the text lines whose centre lies inside ``rect``, top to bottom."""
    lines: list[tuple[float, str]] = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            text = _clean("".join(span["text"] for span in line["spans"]))
            if not text:
                continue
            x0, y0, x1, y1 = line["bbox"]
            if rect.x0 <= (x0 + x1) / 2 <= rect.x1 and rect.y0 <= (y0 + y1) / 2 <= rect.y1:
                lines.append((y0, text))
    lines.sort(key=lambda item: item[0])
    return "\n".join(text for _y0, text in lines)


def _clean_institutions(value: str) -> list[str]:
    # ``asnd`` is a recurring programme typo for ``and`` (e.g. "BSE asnd CEPR").
    value = re.sub(r"\basnd\b", "and", value)
    parts = [part.strip() for part in re.split(r",| and ", value) if part.strip()]
    return [part for part in parts if part.casefold() != "cepr"]


def parse_people(text: str) -> list[Author]:
    """Parse author text into people with institutions and a presenter.

    Authors are separated by commas at parenthesis depth 0. ``*`` before or after a
    name marks the presenter. ``and CEPR`` is dropped from each author's institutions.
    """
    text = _clean(text).rstrip(". ")
    if not text:
        return []
    segments: list[str] = []
    depth = 0
    current = ""
    for char in text:
        if char == "(":
            depth += 1
        elif char == ")":
            depth = max(0, depth - 1)
        if char == "," and depth == 0:
            segments.append(current)
            current = ""
            continue
        current += char
    if current.strip():
        segments.append(current)

    authors: list[Author] = []
    for segment in segments:
        segment = _clean(segment)
        if not segment:
            continue
        match = re.search(r"\((.*)\)\s*$", segment)
        institutions = _clean_institutions(match.group(1)) if match else []
        name_part = segment[: match.start()] if match else segment
        is_presenter = "*" in name_part
        name = _clean(name_part.replace("*", " ")).strip(" .,")
        if not name:
            continue
        authors.append(
            Author(
                name=name,
                institutions=institutions,
                is_presenter=is_presenter,
                raw=segment,
            )
        )
    return authors


def _split_title_authors(text: str) -> tuple[str, str]:
    """Split a paper cell into its title and its author block.

    The author block begins at the first line that introduces a person (a capitalized
    name followed by an institution parenthesis, or a presenter ``*``).
    """
    lines = [line for line in text.split("\n") if line.strip()]
    title: list[str] = []
    authors: list[str] = []
    in_authors = False
    for line in lines:
        if not in_authors and _looks_like_author(line):
            in_authors = True
        (authors if in_authors else title).append(line)
    return _clean(" ".join(title)), _clean(" ".join(authors))


def _looks_like_author(line: str) -> bool:
    text = _clean(line)
    if not text:
        return False
    if text.startswith("*") and re.search(r"\([^)]*[A-Za-z]", text):
        return True
    # A name followed by an institution parenthetical, e.g. ``Name (University ...``.
    return bool(re.match(r"^[A-Z\u00c0-\u00dd][\w\u2019'.-]+[^()]*\([^)]*[A-Za-z]", text))


def _paper_from_cell(
    conf: dict, session: Session, cell: Cell, slot: str | None
) -> Paper | None:
    title, authors_text = _split_title_authors(cell.text)
    if not title or _NON_PAPER.match(title):
        return None
    authors = parse_people(authors_text)
    if not authors:
        return None
    if not any(author.is_presenter for author in authors):
        authors[0].is_presenter = True
    return Paper(
        title=title,
        paper_id=_stable_id("paper", session.session_id, slot or "", title.casefold()),
        authors=authors,
        start=slot,
    )


def _discussant_from_cell(cell: Cell) -> Author | None:
    if _DISCUSSANT.match(cell.text) or _NON_PAPER.match(cell.text):
        return None
    people = parse_people(_clean(" ".join(cell.text.split("\n"))))
    return people[0] if people else None


def _room_session(
    sessions: list[Session],
    cache: dict[tuple[str, str, str], Session],
    conf: dict,
    room: str,
    day: str | None,
    slot: str | None,
    venues: dict[str, str],
) -> Session:
    key = (day or "", room, slot or "")
    if key in cache:
        return cache[key]
    session = Session(
        session_id=_stable_id("session", conf["conference_id"], day or "", room, slot or ""),
        title=f"{room} session {slot}" if slot else f"{room} session",
        day=day,
        room=room,
        venue=venues.get(room),
    )
    sessions.append(session)
    cache[key] = session
    return session


def _slot_for_top(margin_slots: list[tuple[float, str | None]], top: float) -> str | None:
    """Return the slot whose pointer is the greatest one at or above ``top``."""
    slot = None
    for pointer, value in margin_slots:
        if pointer <= top + 1.0:
            slot = value
        else:
            break
    return slot


def _parse_parallel_page(
    page: pymupdf.Page,
    conf: dict,
    sessions: list[Session],
    cache: dict[tuple[str, str, str], Session],
    venues: dict[str, str],
    day: str | None,
) -> bool:
    """Parse a ruled parallel page; return False when the page has no grid."""
    cells = _page_cells(page)
    if not cells:
        return False
    # The rooms start at the leftmost non-margin column; the narrow time margin sits
    # left of it (margin cells are clipped by the room grid's left border).
    body_left = min(cell.x0 for cell in cells)
    grid_left = min(
        cell.x0 for cell in cells if cell.width > 150 and cell.x0 >= body_left
    )
    rooms = [cell for cell in cells if cell.x0 >= grid_left - 2]
    if not rooms:
        return False

    # Room headers this page: ``IMF (..)`` cells at the top; register the venue.
    header_cells = [cell for cell in rooms if _ROOM_HEADER.match(cell.text)]
    room_names = [_ROOM_HEADER.match(cell.text).group(1) for cell in header_cells]
    for cell in header_cells:
        match = _ROOM_HEADER.match(cell.text)
        venues[match.group(1)] = _clean(match.group(2))

    # Margin slot rows: ``HH.MM - HH.MM`` text (and ``Break``/``Lunch`` rows) in the
    # narrow left margin set the slot for every paper whose top is at or below it.
    margin_slots = _margin_slots(page, rooms)

    body_cells = [
        cell
        for cell in rooms
        if not _ROOM_HEADER.match(cell.text)
        and not _NON_PAPER.match(cell.text)
        and not _DISCUSSANT.match(cell.text)
        and cell.text
    ]
    if not room_names:
        # No header row on this page: infer the room from the column band.
        bands = _room_bands(rooms)
        room_names = [band for band in bands]

    # A page that opens mid-paper (a page break inside an author list) has body cells
    # above the first header row: their text continues the last paper in that room.
    header_top = min((cell.top for cell in header_cells), default=float("inf"))
    continuation = [cell for cell in body_cells if cell.top < header_top]
    fresh = [cell for cell in body_cells if cell.top >= header_top]
    for cell in sorted(continuation, key=lambda item: (item.top, item.x0)):
        room = _room_for(cell, header_cells, room_names)
        _append_to_last_paper(sessions, room, cell.text)

    paper_cells = [cell for cell in fresh if not _is_consumed_discussant(cell, fresh)]

    parsed: list[tuple[Cell, str, str | None]] = []
    for cell in paper_cells:
        room = _room_for(cell, header_cells, room_names)
        if room is None:
            continue
        slot = _slot_for_top(margin_slots, cell.top)
        title, _authors = _split_title_authors(cell.text)
        if not title:
            continue
        parsed.append((cell, room, slot))

    for cell, room, slot in parsed:
        session = _room_session(sessions, cache, conf, room, day, slot, venues)
        paper = _paper_from_cell(conf, session, cell, slot)
        if paper is None:
            continue
        paper.discussant = _discussant_below(cell, fresh)
        session.papers.append(paper)
    return True


def _is_consumed_discussant(cell: Cell, paper_cells: list[Cell]) -> bool:
    """True when ``cell`` is the discussant cell directly below another paper."""
    if not _is_discussant_cell(cell):
        return False
    return any(
        -2 <= cell.top - other.bottom <= 45
        and other.x0 <= cell.center_x <= other.x1
        and other is not cell
        and _split_title_authors(other.text)[0]
        for other in paper_cells
    )


def _append_to_last_paper(
    sessions: list[Session],
    room: str | None,
    text: str,
) -> None:
    """Append continuation text to the last paper of the same room.

    A page break can fall inside an author list, so the last author may be truncated
    mid-parenthesis. The existing author raw segments and the continuation text are
    recombined and re-parsed so split names and institutions rejoin correctly.
    """
    target = None
    for session in reversed(sessions):
        if session.room == room:
            for paper in reversed(session.papers):
                target = paper
                break
            if target is not None:
                break
    if target is None:
        return
    continuation = _clean(" ".join(text.split("\n")))
    last_raw = target.authors[-1].raw or target.authors[-1].name if target.authors else ""
    if target.authors and _has_open_paren(last_raw):
        # The page break fell inside an author list: recombine and re-parse so the
        # split name and institution rejoin.
        previous = ", ".join(author.raw or author.name for author in target.authors)
        combined = _clean(f"{previous} {continuation}")
        authors = parse_people(combined)
        if not authors:
            return
        if not any(author.is_presenter for author in authors):
            authors[0].is_presenter = True
        target.authors = authors
        return
    # The author list already closed, so a standalone row below a page break is the
    # discussant of the last paper (e.g. a time slot whose discussant cells spill to
    # the next page).
    if target.discussant is None:
        people = parse_people(continuation)
        if people:
            target.discussant = people[0]


def _has_open_paren(raw: str) -> bool:
    return raw.count("(") > raw.count(")")


def _margin_slots(page: pymupdf.Page, rooms: list[Cell]) -> list[tuple[float, str | None]]:
    """Return ``(top, slot)`` pointers from the time rows in the left margin.

    The margin text (slot times, ``Break``/``Lunch`` markers) is not bounded by the
    room grid's cells, so it is read from the raw text lines that start left of the
    first room column.
    """
    grid_left = min(cell.x0 for cell in rooms)
    slots: list[tuple[float, str | None]] = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            x0, y0, _x1, _y1 = line["bbox"]
            if x0 > grid_left - 2:
                continue
            text = _clean("".join(span["text"] for span in line["spans"]))
            if not text:
                continue
            slot = _slot_range(text)
            if slot is not None:
                slots.append((y0, slot))
            elif _NON_PAPER.match(text) or clean_slot(text):
                slots.append((y0, None))
    slots.sort(key=lambda item: item[0])
    return slots


def _room_bands(rooms: list[Cell]) -> list[str]:
    """Fallback room names for a page without a header row (stable retrieval order)."""
    return ["IMF", "MG", "MEF"]


def _room_for(
    cell: Cell, header_cells: list[Cell], room_names: list[str]
) -> str | None:
    """Return the room whose column band contains ``cell``."""
    ordered = sorted(header_cells, key=lambda item: item.x0)
    if ordered:
        for index, header in enumerate(ordered):
            name = _ROOM_HEADER.match(header.text).group(1)
            left = header.x0 - 5
            right = (
                (header.x1 + ordered[index + 1].x0) / 2
                if index + 1 < len(ordered)
                else header.x1 + 5
            )
            if left <= cell.center_x <= right:
                return name
        return _ROOM_HEADER.match(ordered[-1].text).group(1)
    # No header row: assign by leftmost column.
    return room_names[0] if room_names else None


def _discussant_below(cell: Cell, body_cells: list[Cell]) -> Author | None:
    """Return the discussant in the cell stacked directly below ``cell``.

    A discussant cell is a single person (name plus institution) on one or two lines;
    a new paper's cell always starts with a title, so any cell that begins with a
    title line is not a discussant.
    """
    candidates = [
        other
        for other in body_cells
        if -2 <= other.top - cell.bottom <= 45
        and other.x0 <= cell.center_x <= other.x1
        and _is_discussant_cell(other)
    ]
    if not candidates:
        return None
    below = min(candidates, key=lambda item: item.top - cell.bottom)
    return _discussant_from_cell(below)


def _is_discussant_cell(cell: Cell) -> bool:
    """True when a below-cell holds a single person (a discussant), not a paper."""
    if _NON_PAPER.match(cell.text) or _DISCUSSANT.match(cell.text):
        return False
    first = cell.text.split("\n", 1)[0]
    # A title line has no institution parenthesis and is not a lone name.
    if not re.search(r"\([^)]*[A-Za-z]", first):
        return False
    people = parse_people(_clean(" ".join(cell.text.split("\n"))))
    return len(people) == 1


def _parse_plenary_page(
    page: pymupdf.Page,
    conf: dict,
    sessions: list[Session],
    day: str | None,
) -> None:
    """Parse a plenary band (``PLENARY`` header through the first parallel grid).

    Only ``Plenary Presentation:`` blocks become plenary papers; cover-page text and
    the ``Welcome`` line are not research papers and are dropped.
    """
    lines = [
        _clean(line)
        for line in page.get_text("text").splitlines()
        if _clean(line)
    ]
    body: list[str] = []
    invitee: str | None = None

    def flush() -> None:
        nonlocal body, invitee
        if invitee:
            _emit_plenary(conf, sessions, day, invitee, list(body))
        body = []
        invitee = None

    for text in lines:
        if text == "PARALLEL" or _ROOM_HEADER.match(text):
            flush()
            break
        if _PLENARY_INVITE.match(text):
            flush()
            invitee = text
            continue
        if (
            _PAGE_NUMBER.fullmatch(text)
            or _NOISE.search(text)
            or _DAY_HEADER.match(text)
            or _ORGANISERS.match(text)
        ):
            continue
        if _slot_range(text) is not None or _NON_PAPER.match(text) or clean_slot(text):
            flush()
            continue
        body.append(text)
    flush()


def _emit_plenary(
    conf: dict,
    sessions: list[Session],
    day: str | None,
    invitee: str | None,
    body: list[str],
) -> None:
    if not body and not invitee:
        return
    title, authors_text = _split_title_authors("\n".join(body))
    if not title or title.casefold() in {"title tbc", "tbc"}:
        return
    session = Session(
        session_id=_stable_id("session", conf["conference_id"], day or "", "plenary"),
        title="Plenary",
        day=day,
        room="Plenary",
    )
    authors = parse_people(authors_text)
    if invitee:
        speaker = parse_people(_PLENARY_INVITE.match(invitee).group(1))
        if speaker:
            authors = [speaker[0], *authors]
    if not authors:
        return
    authors[0].is_presenter = True
    session.papers.append(
        Paper(
            title=title,
            paper_id=_stable_id("paper", session.session_id, title.casefold()),
            authors=authors,
        )
    )
    sessions.append(session)


def parse_pdf(path: Path, conf: dict) -> list[Session]:
    """Parse the ESSIM programme PDF into sessions, papers and discussants."""
    document = pymupdf.open(path)
    sessions: list[Session] = []
    cache: dict[tuple[str, str, str], Session] = {}
    venues: dict[str, str] = {}
    day: str | None = None
    year = conf["year"]

    for page in document:
        text = page.get_text("text")
        lines = text.splitlines()
        for line in lines:
            parsed_day = day_iso(line, year)
            if parsed_day is not None:
                day = parsed_day
        # A page can hold a plenary band above a parallel grid; parse the band first,
        # then the grid (which ignores the full-width plenary header cell).
        if any(_PLENARY_MARKER.match(line.strip()) for line in lines):
            _parse_plenary_page(page, conf, sessions, day)
        _parse_parallel_page(page, conf, sessions, cache, venues, day)

    return [session for session in sessions if session.papers]


def _archived_pdf(raw_dir: Path) -> Path:
    candidates = sorted(raw_dir.glob("*.pdf"))
    if candidates:
        return candidates[-1]
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    for run in reversed(runs):
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in reversed(report.get("pages", []) + report.get("archived", [])):
            sha = page.get("sha256")
            if sha:
                candidate = raw_dir / f"{sha}.pdf"
                if candidate.is_file():
                    return candidate
    raise SystemExit(f"no archived PDF in {raw_dir}")


def validate(sessions: list[Session]) -> list[str]:
    return validate_sessions(sessions)


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, list(sessions))
    data["scrape_metadata"]["pipeline"]["extractor"] = EXTRACTOR
    data["scrape_metadata"]["pipeline"]["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict) -> dict:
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
    return DocAuthor(
        name=author.name,
        position=position,
        affiliation_raw="; ".join(author.institutions) or None,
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
    """Build the ESSIM Document from its archived programme PDF."""
    conf = CONFERENCES[edition_id]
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
    sessions = parse_pdf(path, conf)
    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from {path}")

    document_sessions: list[DocSession] = []
    for ordinal, session in enumerate(sessions, start=1):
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
                ordinal=ordinal,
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
    parser = argparse.ArgumentParser(description="Extract an ESSIM programme PDF")
    parser.add_argument("--edition", required=True, choices=sorted(CONFERENCES))
    parser.add_argument("--raw-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(
        args.raw_dir, args.output_dir, args.published, CONFERENCES[args.edition]
    )
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

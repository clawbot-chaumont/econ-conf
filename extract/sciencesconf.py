"""Sciencesconf program extractor: offline parsing of an archived program index.

Reads only the HTML files archived by :mod:`collect.program` for a Sciencesconf
host and never touches the network. Two page kinds are used:

* ``program/details`` (list view): one ``<table class="...eventList">`` per day,
  a session row per slot (time, title, room, optional ``<span class=
  "event_description">`` with chair/speaker text) followed by the paper rows that
  carry the ``sess_<id>`` class of their session.
* ``program/graphic/date/<day>`` (week view): the same data, but the complete
  paper list of each event lives in ``<div id="popup<event>">`` popups.

Sciencesconf only renders the full co-author list and abstracts to registered
users, so a public capture exposes, per paper, one scheduled speaker name and a
free-text "Name, Institution, Institution" affiliation. Authors are therefore
derived conservatively: the scheduled speaker is the presenter, other names are
co-authors, and institutions are attached to the nearest preceding author without
ever splitting a compound institution. Missing fields stay ``None``.

Usage::

    python -m extract.sciencesconf --raw-dir data/raw/gdre-2026 \
        --output-dir data/outputs/gdre-2026 --published data/conferences/gdre2026/published/data.json
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from bs4 import BeautifulSoup, Tag

DEFAULT_RAW_DIR = Path("data/raw/gdre-2026")
DEFAULT_OUTPUT_DIR = Path("data/outputs/gdre-2026")
DEFAULT_PUBLISHED = Path("data/conferences/gdre2026/published/data.json")
DEFAULT_CONFERENCE = {
    "conference_id": "gdre-2026",
    "name": "Symposium on Money Banking and Finance (GDR Economie Monetaire)",
    "short_name": "GDRE",
    "year": 2026,
    "start_date": "2026-06-25",
    "end_date": "2026-06-26",
    "location": "Rennes, France",
    "source_url": "https://gdre-2026.sciencesconf.org/program/details",
}
EXTRACTOR = "extract.sciencesconf"
EXTRACTOR_VERSION = "0.1.0"

#: Event titles that are logistics rather than programme sessions.
NON_SESSION_TITLES = (
    "registration",
    "welcome",
    "coffee",
    "lunch",
    "break",
    "buffet",
    "dinner",
    "gala",
    "visit",
    "reception",
    "poster",
    "session bmc",
)

_UNICODE_NAME = re.compile(r"^[A-ZÀ-ÖØ-Þ][\wÀ-ÿ'’.\-]+(?:\s+[\wÀ-ÿ'’.\-]+)*$")
_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
}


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
    time: str | None = None
    abstract: str | None = None
    contributor: str | None = None


@dataclass
class Session:
    session_id: str
    day: str
    title: str
    start: str | None = None
    end: str | None = None
    room: str | None = None
    chair: str | None = None
    panelists: list[Author] = field(default_factory=list)
    papers: list[Paper] = field(default_factory=list)


def _clean(value: str | None) -> str:
    value = html.unescape(value or "").replace("\xa0", " ").replace("~", " ")
    value = value.replace("›", " ")
    return re.sub(r"\s+", " ", value).strip()


def _split_speaker_cell(value: str | None) -> tuple[str, str]:
    """Split a graphic popup speaker cell into ``(name, institutions)`` text.

    The cell looks like ``- Name, Institution, Institution``; the leading dash and
    the first comma separate the scheduled speaker from their affiliations.
    """
    text = _clean(value).lstrip("-– ").strip()
    if "," in text:
        name, rest = text.split(",", 1)
        return name.strip(), rest.strip()
    return text, ""


def _stable_id(prefix: str, *parts: str) -> str:
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def _day_from_text(value: str) -> str | None:
    match = re.search(r"([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})", value)
    if not match:
        return None
    month = _MONTHS.get(match.group(1).lower())
    if month is None:
        return None
    return f"{int(match.group(3)):04d}-{month:02d}-{int(match.group(2)):02d}"


def _split_clock(value: str) -> tuple[str | None, str | None]:
    match = re.match(r"\s*(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})", value or "")
    if not match:
        return None, None
    return match.group(1), match.group(2)


def _titlecase(name: str) -> str:
    """Title-case tokens that are entirely upper-case, preserving the rest."""
    tokens = name.split()
    fixed = []
    for token in tokens:
        if token.isupper() and len(token) > 1:
            token = token.capitalize()
        fixed.append(token)
    return " ".join(fixed)


def parse_chair(value: str | None) -> Author | None:
    """Parse a session chair field; drop trailing ``- Session BMC ...`` notes."""
    text = _clean(value)
    if not text:
        return None
    text = re.split(r"\s+[-–]\s+", text, maxsplit=1)[0]
    return parse_speaker(text)


def parse_speaker(value: str | None) -> Author | None:
    """Parse one ``Name, Institution, Institution`` speaker string.

    The first comma-separated token is the name when it looks like a personal
    name; every following token is an institution verbatim (compound institutions
    are never split further). Names in all capitals are title-cased.
    """
    text = _clean(value)
    if not text:
        return None
    parts = [part.strip() for part in text.split(",") if part.strip()]
    if not parts:
        return None
    first = parts[0]
    if _UNICODE_NAME.match(first) and len(first.split()) >= 2:
        name = _titlecase(first)
        institutions = parts[1:]
    else:
        name = text
        institutions = []
    return Author(name=name, institutions=institutions, raw=text)


def parse_speakers(value: str | None) -> list[Author]:
    """Parse a speaker field: one speaker, or a ``/``-separated panel list."""
    text = _clean(value)
    if not text:
        return []
    if "/" in text:
        return [author for author in (parse_speaker(part) for part in text.split("/")) if author]
    author = parse_speaker(text)
    return [author] if author else []


def _contributor(value: str | None) -> str | None:
    """Return the leading person name of a free-text author/speaker field."""
    text = _clean(value).lstrip("-– ").strip()
    if not text:
        return None
    first = text.split("/")[0].split(",")[0].strip()
    return first or None


def parse_paper(item: dict, session_id: str, index: int) -> Paper:
    """Build one paper with speakers; ``item`` has title/speaker/time keys."""
    info = parse_speakers(item.get("speaker"))
    if info:
        info[0].is_presenter = True
    return Paper(
        title=_clean(item.get("title")),
        paper_id=_stable_id("paper", session_id.removeprefix("evt"),
                            item.get("title") or "", str(index)),
        authors=info,
        time=_clean(item.get("time")) or None,
        contributor=_contributor(item.get("speaker")),
    )


def _session_from_row(row: Tag, day: str) -> Session | None:
    event_id = row.get("id") or ""
    start, end = _split_clock(
        " - ".join(
            span.get_text(strip=True) for span in row.select(".time-start, .time-end")
        )
    )
    title_el = row.select_one(".event-title")
    room_el = row.select_one(".event-room")
    desc_el = row.select_one(".event_description")
    title = _clean(title_el.get_text()) if title_el else ""
    if not title:
        return None
    room = _clean(room_el.get_text()).strip("() ") if room_el else None
    session = Session(
        session_id=event_id.removeprefix("evt")
        or _stable_id("session", day, title, start or ""),
        day=day,
        title=title,
        start=start,
        end=end,
        room=room or None,
    )
    if desc_el:
        if title.casefold() == "panel discussion":
            session.panelists = parse_speakers(desc_el.get_text())
        else:
            chair = parse_chair(desc_el.get_text())
            if chair:
                session.chair = chair.name
    return session


def parse_details(document: str) -> list[Session]:
    """Parse a Sciencesconf ``program/details`` list-view page."""
    soup = BeautifulSoup(document, "html.parser")
    for heading in soup.select("p.entete"):
        pass
    days: dict[str, str] = {}
    for table in soup.select("table.eventList"):
        table_id = table.get("id") or ""
        day = _day_from_text(table.find("caption").get_text() if table.find("caption") else "")
        if day is None and table_id.startswith("events_"):
            day = table_id.removeprefix("events_")
        day = day or ""
        days[table_id] = day

    sessions: list[Session] = []
    current: Session | None = None
    for table in soup.select("table.eventList"):
        day = days.get(table.get("id") or "", "")
        for row in table.find_all("tr"):
            classes = row.get("class") or []
            if row.get("id") and row.get("id", "").startswith("evt"):
                current = _session_from_row(row, day)
                if current is not None:
                    sessions.append(current)
                continue
            session_class = next(
                (cls for cls in classes if cls.startswith("sess_")), None
            )
            if session_class is None or current is None:
                continue
            if current.session_id != session_class.removeprefix("sess_"):
                continue
            title_el = row.select_one(".event_title")
            speaker_el = row.select_one(".i")
            time_el = row.select_one(".paperTime")
            if title_el is None:
                continue
            current.papers.append(
                parse_paper(
                    {
                        "title": title_el.get_text(),
                        "speaker": speaker_el.get_text() if speaker_el else "",
                        "time": time_el.get_text() if time_el else "",
                    },
                    current.session_id,
                    len(current.papers),
                )
            )

    return [session for session in sessions if session.papers or session.panelists]


def parse_graphic(document: str, day: str) -> list[Session]:
    """Parse a Sciencesconf ``program/graphic/date/<day>`` week-view page."""
    soup = BeautifulSoup(document, "html.parser")
    sessions: list[Session] = []
    for event in soup.select("div.event[id^=event]"):
        event_id = (event.get("id") or "").removeprefix("event")
        popup = soup.find("div", id=f"popup{event_id}")
        if popup is None:
            continue
        title_el = popup.select_one(".popupTitle")
        clock_el = popup.select_one(".popupTitleHidden")
        room_el = popup.select_one("span.i")
        speaker_el = popup.select_one(".popupSpeaker")
        title = _clean(title_el.get_text()) if title_el else ""
        if not title:
            continue
        start, end = _split_clock(_clean(clock_el.get_text()) if clock_el else "")
        room = None
        if room_el is not None:
            room = _clean(room_el.get_text()).strip("&nbsp; ") or None
        session = Session(
            session_id=event_id.removeprefix("evt")
        or _stable_id("session", day, title, start or ""),
            day=day,
            title=title,
            start=start,
            end=end,
            room=room,
        )
        if speaker_el:
            chair = parse_chair(speaker_el.get_text())
            if chair:
                session.chair = chair.name
        for entry in popup.select(".popupPaper"):
            title_cell = entry.select_one(".title")
            speaker_cell = entry.select_one(".speaker")
            time_cell = entry.select_one(".popupTime")
            if title_cell is None:
                continue
            name, institutions = _split_speaker_cell(
                speaker_cell.get_text() if speaker_cell else ""
            )
            parsed = parse_speaker(name)
            authors = []
            if parsed is not None:
                parsed.institutions = [
                    part.strip() for part in institutions.split(",") if part.strip()
                ]
                parsed.raw = _clean(speaker_cell.get_text()) if speaker_cell else None
                parsed.is_presenter = True
                authors = [parsed]
            time_value = _clean(time_cell.get_text()) if time_cell else ""
            time_value = re.match(r"\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}", time_value)
            session.papers.append(
                Paper(
                    title=_clean(title_cell.get_text()),
                    paper_id=_stable_id(
                        "paper", session.session_id, title_cell.get_text(), str(len(session.papers))
                    ),
                    authors=authors,
                    time=time_value.group(0) if time_value else None,
                    contributor=_contributor(
                        speaker_cell.get_text() if speaker_cell else ""
                    ),
                )
            )
        if session.papers:
            sessions.append(session)
    return sessions


def _merge(sessions: dict[str, Session], incoming: list[Session]) -> None:
    for session in incoming:
        existing = sessions.get(session.session_id)
        if existing is None:
            sessions[session.session_id] = session
            continue
        if not existing.panelists and session.panelists:
            existing.panelists = session.panelists
        existing.start = existing.start or session.start
        existing.end = existing.end or session.end
        existing.room = existing.room or session.room
        existing.chair = existing.chair or session.chair
        if not existing.panelists:
            existing.panelists = session.panelists
        if not existing.papers:
            existing.papers = session.papers


def species_from_metadata_url(url: str) -> tuple[str, str]:
    """Return ``(kind, day)`` for an archived Sciencesconf program URL."""
    if "/program/graphic/date/" in url:
        day = url.rstrip("/").rsplit("/", 1)[-1]
        return "graphic", day
    if "/program/details" in url or "/program" == url.rstrip("/")[-8:]:
        return "details", ""
    return "other", ""


def _latest_pages(raw_dir: Path) -> list[dict]:
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    pages: dict[str, dict] = {}
    for run in runs:
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in report.get("pages", []):
            target = page.get("final_url") or page.get("url") or ""
            pages[target] = page
        for page in report.get("archived", []):
            pages[page.get("final_url") or page.get("url") or ""] = page
    return list(pages.values())


def parse_archive(raw_dir: Path) -> list[Session]:
    """Parse every archived program page, newest capture winning per URL."""
    sessions: dict[str, Session] = {}
    for page in _latest_pages(raw_dir):
        url = page.get("final_url") or page.get("url") or ""
        kind, day = species_from_metadata_url(url)
        storage_name = Path(page.get("storage_path") or page.get("sha256") or "")
        if kind == "other" and storage_name.name.endswith(".html"):
            kind = "details"
        if kind == "other":
            continue
        storage = Path(page.get("storage_path", ""))
        if not storage.is_file():
            sha = page.get("sha256", "")
            candidate = raw_dir / f"{sha}.html"
            storage = candidate if candidate.is_file() else storage
        if not storage.is_file():
            continue
        document = storage.read_text(encoding="utf-8", errors="replace")
        if kind == "details":
            _merge(sessions, parse_details(document))
        else:
            _merge(sessions, parse_graphic(document, day))
    ordered = list(sessions.values())
    ordered.sort(key=lambda s: (s.day, s.start or "", s.title.casefold()))
    return ordered


def validate_sessions(sessions: list[Session]) -> list[str]:
    errors: list[str] = []
    if not sessions:
        errors.append("no sessions extracted")
    seen_titles: set[tuple[str, str]] = set()
    for session in sessions:
        label = f"session {session.title!r} ({session.day})"
        if not session.title:
            errors.append("session without title")
        if not session.papers and not session.panelists:
            errors.append(f"{label}: no papers")
        key = (session.day, session.start or "", session.title)
        if key in seen_titles:
            errors.append(f"{label}: duplicate session")
        seen_titles.add(key)
        paper_titles: set[str] = set()
        for paper in session.papers:
            if not paper.title:
                errors.append(f"{label}: paper without title")
            if paper.title in paper_titles:
                errors.append(f"{label}: duplicate paper {paper.title!r}")
            paper_titles.add(paper.title)
            if not paper.authors:
                errors.append(f"{label}: paper {paper.title!r} has no speaker")
            for author in paper.authors:
                if not author.name:
                    errors.append(f"{label}: paper {paper.title!r} author without name")
                for institution in author.institutions:
                    if "&nbsp;" in institution or institution.startswith(":"):
                        errors.append(f"{label}: institution artefact {institution!r}")
    return errors


def build(conf: dict, sessions: list[Session]) -> dict:
    session_records: list[dict] = []
    participants: dict[str, dict] = {}

    def register(author: Author, paper_title: str | None, role: str) -> None:
        key = author.name.casefold()
        record = participants.setdefault(
            key,
            {
                "name": author.name,
                "institutions": [],
                "is_presenter": False,
                "papers": [],
                "roles": [],
            },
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
            chair_author = parse_chair(session.chair)
            if chair_author:
                register(chair_author, None, "chair")
        for panelist in session.panelists:
            register(panelist, None, "panelist")
        for paper in session.papers:
            names = [a.name for a in paper.authors]
            institutions = [inst for a in paper.authors for inst in a.institutions]
            presenter = next((a.name for a in paper.authors if a.is_presenter), None)
            for author in paper.authors:
                register(author, paper.title, "presenter"
                         if author.is_presenter else "co-author")
            if not paper.authors and paper.contributor:
                register(Author(name=paper.contributor, is_presenter=True),
                         None, "contributor")
            author_ids = [
                _stable_id("person", author.name.casefold()) for author in paper.authors
            ]
            papers.append(
                {
                    "title": paper.title,
                    "authors": names,
                    "author_ids": author_ids,
                    "institutions": institutions,
                    "presenter": presenter or paper.contributor,
                    "contributor": paper.contributor,
                    "paper_id": paper.paper_id,
                    "time": paper.time,
                    "abstract": paper.abstract,
                }
            )
        session_records.append(
            {
                "session_title": session.title,
                "papers": papers,
                "chair": session.chair,
                "panelists": [panelist.name for panelist in session.panelists],
                "date": session.day or None,
                "time": f"{session.start} - {session.end}" if session.start else None,
                "room": session.room,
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
    with_affiliation = sum(
        1 for record in participant_records if record["institutions"]
    )
    coverage = with_affiliation / len(participant_records) if participant_records else 0.0
    confidence = (
        sum(
            1
            for session in session_records
            for paper in session["papers"]
            if paper["institutions"]
        )
        / paper_count
        if paper_count
        else 0.0
    )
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
            "program_type": "sciencesconf_details",
            "errors": [],
            "pipeline": {
                "extractor": EXTRACTOR,
                "extractor_version": EXTRACTOR_VERSION,
                "sessions": len(session_records),
                "papers": paper_count,
                "participants": len(participant_records),
                "affiliation_coverage": round(coverage, 4),
                "paper_institution_coverage": round(confidence, 4),
            },
        },
        "sessions": session_records,
        "participants": participant_records,
    }


def run(
    raw_dir: Path,
    output_dir: Path,
    published: Path,
    conf: dict | None = None,
) -> dict:
    """Extract, validate, and write the published result; return its pipeline summary."""
    sessions = parse_archive(raw_dir)
    data = build(conf or DEFAULT_CONFERENCE, sessions)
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
    parser = argparse.ArgumentParser(description="Extract a Sciencesconf program offline")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--published", type=Path, default=DEFAULT_PUBLISHED)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.raw_dir, args.output_dir, args.published)
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        sessions = parse_archive(args.raw_dir)
        for error in validate_sessions(sessions):
            print(f"ERROR: {error}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

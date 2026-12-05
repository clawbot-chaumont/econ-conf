"""CEBRA program extractor: offline parsing of archived HTML.

Reads only the raw files archived by :mod:`collect.cebra` (the newest fetch-run
report maps source URLs to their content-addressed paths) and never touches the
network.

Three page kinds feed the result:

* ``full-conference-program`` (paginated): session title, track, date, time,
  duration, room, chairs and presenting authors (with profile ids).
* ``session-detail?sid=``: the papers of one session, each with its presenter and
  free-text co-authors.
* ``person-profile?id=&e=``: a participant's name, affiliation, website and bio.

Usage::

    python -m extract.cebra --raw-dir data/raw/cebra-2026 \
        --output-dir data/outputs/cebra-2026 --published data/conferences/cebra2026/published/data.json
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
from urllib.parse import parse_qs, urlparse

from bs4 import BeautifulSoup

DEFAULT_RAW_DIR = Path("data/raw/cebra-2026")
DEFAULT_OUTPUT_DIR = Path("data/outputs/cebra-2026")
DEFAULT_PUBLISHED = Path("data/conferences/cebra2026/published/data.json")
DEFAULT_CONFERENCE = {
    "conference_id": "cebra-2026",
    "name": "CEBRA Annual Meeting",
    "short_name": "CEBRA",
    "year": 2026,
    "start_date": "2026-06-22",
    "end_date": "2026-06-24",
    "dates_source": "full-conference-program-2026",
    "location": "Copenhagen, Denmark",
    "source_url": "https://www.cebra-events.org/full-conference-program-2026",
}
EXTRACTOR = "extract.cebra"
EXTRACTOR_VERSION = "0.1.0"


def _clean(value: str | None) -> str:
    value = html.unescape(value or "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", value).strip()


def _pid_from_href(href: str) -> str | None:
    query = parse_qs(urlparse(href).query)
    ids = query.get("id")
    return ids[0] if ids else None


def _stable_id(prefix: str, *parts: str) -> str:
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def _profile_name(article) -> str:
    if article is None:
        return ""
    first = article.find(class_="field--name-field-first-name")
    last = article.find(class_="field--name-field-surname")
    return _clean(f"{first.get_text() if first else ''} {last.get_text() if last else ''}")


@dataclass
class Person:
    person_id: str
    name: str
    affiliation: str | None = None
    website: str | None = None
    bio: str | None = None


@dataclass
class Author:
    name: str
    person_id: str | None = None
    affiliation: str | None = None
    is_presenter: bool = False


@dataclass
class Paper:
    title: str
    authors: list[Author] = field(default_factory=list)
    paper_id: str | None = None


@dataclass
class Session:
    session_id: str
    title: str
    track: str | None = None
    date: str | None = None
    time: str | None = None
    room: str | None = None
    chairs: list[Author] = field(default_factory=list)
    presenting_authors: list[Author] = field(default_factory=list)
    papers: list[Paper] = field(default_factory=list)


def latest_report(raw_dir: Path) -> dict:
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    if not runs:
        raise SystemExit(f"no fetch-run report in {raw_dir / 'fetch-runs'}")
    report = json.loads(runs[-1].read_text(encoding="utf-8"))
    by_url: dict[str, dict] = {}
    for item in report.get("archived", []):
        by_url[item["url"]] = item
    report["by_url"] = by_url
    return report


def _parse_date(raw: str, year: int) -> str | None:
    match = re.search(r"(\d{1,2})/(\d{1,2})", raw)
    if not match:
        return None
    day, month = int(match.group(1)), int(match.group(2))
    return f"{year:04d}-{month:02d}-{day:02d}"


def parse_program_page(html_text: str, year: int) -> tuple[dict[str, Session], list[Person]]:
    soup = BeautifulSoup(html_text, "html.parser")
    sessions: dict[str, Session] = {}
    people: dict[str, Person] = {}
    base_url = "https://www.cebra-events.org"

    for row in soup.select("tr"):
        link = row.select_one('a[href*="session-detail?sid="]')
        if link is None:
            continue
        sid = parse_qs(urlparse(link["href"]).query)["sid"][0]
        title = _clean(link.get_text())
        title_cell = row.select_one("td.views-field-title")
        if title_cell is None:
            continue

        session = sessions.setdefault(
            sid, Session(session_id=_stable_id("session", sid), title=title)
        )
        if title:
            session.title = title

        heading = title_cell.find("h3")
        if heading and not session.track:
            session.track = _clean(heading.get_text()) or None

        date_cell = row.select_one("td.views-field-field-start-date")
        if date_cell:
            session.date = session.date or _parse_date(_clean(date_cell.get_text()), year)
        time_cell = row.select_one("td.views-field-field-start-date-1")
        if time_cell:
            session.time = session.time or _clean(time_cell.get_text()) or None
        room_cell = row.select_one("td.views-field-field-room")
        if room_cell:
            session.room = session.room or _clean(room_cell.get_text()) or None

        for table in row.select("table"):
            header = _clean(table.find("thead").get_text()) if table.find("thead") else ""
            if "Chair" in header:
                for anchor in table.select('a[href*="person-profile"]'):
                    pid = _pid_from_href(anchor["href"])
                    name = _clean(anchor.get_text())
                    if name and name not in {c.name for c in session.chairs}:
                        session.chairs.append(Author(name=name, person_id=pid))
                        if pid:
                            people.setdefault(pid, Person(person_id=pid, name=name))
                for article in table.select("article.profile"):
                    name = _profile_name(article)
                    if name and name not in {c.name for c in session.chairs}:
                        session.chairs.append(Author(name=name))
            elif "Presenting" in header:
                for anchor in table.select('a[href*="person-profile"]'):
                    pid = _pid_from_href(anchor["href"])
                    name = _clean(anchor.get_text())
                    if name and name not in {a.name for a in session.presenting_authors}:
                        session.presenting_authors.append(Author(name=name, person_id=pid))
                        if pid:
                            people.setdefault(pid, Person(person_id=pid, name=name))

        for anchor in row.select('a[href*="person-profile"]'):
            pid = _pid_from_href(anchor["href"])
            name = _clean(anchor.get_text())
            if pid and name and pid not in people:
                people[pid] = Person(person_id=pid, name=name)

    _ = base_url
    return sessions, list(people.values())


def parse_session_page(html_text: str, session: Session) -> None:
    soup = BeautifulSoup(html_text, "html.parser")
    table = None
    for candidate in soup.find_all("table"):
        thead = candidate.find("thead")
        if thead and "Co-authors" in thead.get_text() and "Paper" in thead.get_text():
            table = candidate
            break
    if table is None:
        return
    for row in table.select("tbody tr"):
        title_anchor = row.select_one('td[headers="view-title-table-column"] a')
        if not title_anchor:
            continue
        paper_title = _clean(title_anchor.get_text())
        paper_href = title_anchor.get("href", "")
        paper_id = _stable_id("paper", session.session_id, paper_title)
        presenter = row.select_one('td[headers="view-uid-table-column"] article.profile')
        presenter_name = _profile_name(presenter)
        coauthors_cell = row.select_one('td[headers="view-field-co-authors-table-column"]')
        coauthors_raw = _clean(coauthors_cell.get_text()) if coauthors_cell else ""

        authors: list[Author] = []
        if presenter_name:
            authors.append(Author(name=presenter_name, is_presenter=True))
        for coauthor in re.split(r";|,|\s+and\s+", coauthors_raw):
            name = _clean(coauthor)
            if not name or re.fullmatch(r"and", name, re.IGNORECASE):
                continue
            if name in {a.name for a in authors}:
                continue
            authors.append(Author(name=name))

        session.papers.append(
            Paper(
                title=paper_title,
                authors=authors,
                paper_id=_stable_id("paper", paper_id, paper_href),
            )
        )


def parse_person_page(html_text: str, person: Person) -> None:
    soup = BeautifulSoup(html_text, "html.parser")
    for table in soup.find_all("table"):
        header = table.find("thead")
        if not header or "First name" not in header.get_text():
            continue
        row = table.select_one("tbody tr")
        if row is None:
            continue
        first = _clean(row.select_one('[headers="view-field-first-name-table-column"]').get_text())
        last = _clean(row.select_one('[headers="view-field-surname-table-column"]').get_text())
        org_cell = row.select_one('[headers="view-field-organisation-table-column"]')
        website_cell = row.select_one('[headers="view-nothing-table-column"] a')
        name = _clean(f"{first} {last}")
        if name:
            person.name = name
        person.affiliation = _clean(org_cell.get_text()) if org_cell else None
        person.website = website_cell["href"] if website_cell and website_cell.has_attr("href") else None
        break

    bio_block = soup.select_one("#block-congress-views-block-active-participant-profile-block-1")
    if bio_block:
        text = _clean(bio_block.get_text())
        if text:
            person.bio = text[:2000]


def build(conf: dict, sessions: list[Session], people: list[Person]) -> dict:
    people_by_id = {p.person_id: p for p in people}
    people_by_name: dict[str, Person] = {}
    for person in people:
        people_by_name.setdefault(person.name.casefold(), person)

    session_records: list[dict] = []
    participant_records: dict[str, dict] = {}

    def resolve(name: str, pid: str | None) -> Person | None:
        person = people_by_id.get(pid) if pid else None
        if person is None:
            person = people_by_name.get(name.casefold())
        return person

    def register(name: str, pid: str | None, is_presenter: bool, paper_title: str) -> None:
        person = resolve(name, pid)
        key = (pid or person.person_id) if person else f"name:{name.casefold()}"
        record = participant_records.setdefault(key, {"records": []})
        affiliations = [person.affiliation] if person and person.affiliation else []
        record["records"].append(
            {
                "name": person.name if person else name,
                "affiliation": affiliations,
                "is_presenter": is_presenter,
                "paper": paper_title,
                "person_id": person.person_id if person else None,
            }
        )

    for session in sessions:
        for presenter in session.presenting_authors:
            register(presenter.name, presenter.person_id, True, "")
        for chair in session.chairs:
            register(chair.name, chair.person_id, False, "")

        papers: list[dict] = []
        for paper in session.papers:
            author_names: list[str] = []
            author_ids: list[str] = []
            for author in paper.authors:
                linked = resolve(author.name, author.person_id)
                pid = linked.person_id if linked else author.person_id
                register(author.name, pid, author.is_presenter, paper.title)
                if author.name not in author_names:
                    author_names.append(author.name)
                    author_ids.append(pid or "")
            presenter_name = next(
                (a.name for a in paper.authors if a.is_presenter), None
            )
            papers.append(
                {
                    "title": paper.title,
                    "authors": author_names,
                    "author_ids": author_ids,
                    "presenter": presenter_name,
                    "paper_id": paper.paper_id,
                }
            )

        chair = "; ".join(c.name for c in session.chairs) or None
        session_records.append(
            {
                "session_title": session.title,
                "papers": papers,
                "chair": chair,
                "date": session.date,
                "time": session.time,
                "room": session.room,
                "session_id": session.session_id,
                "track": session.track,
            }
        )

    participants: list[dict] = []
    for record in participant_records.values():
        rows = record["records"]
        names = [row["name"] for row in rows if row["name"]]
        affiliations: list[str] = []
        for row in rows:
            for value in row["affiliation"]:
                if value not in affiliations:
                    affiliations.append(value)
        papers: list[str] = []
        for row in rows:
            if row["paper"] and row["paper"] not in papers:
                papers.append(row["paper"])
        person_ids = [row["person_id"] for row in rows if row["person_id"]]
        institution: str | list[str] = affiliations[0] if len(affiliations) == 1 else affiliations
        participants.append(
            {
                "name": names[0] if names else "",
                "institution": institution,
                "is_presenter": any(row["is_presenter"] for row in rows),
                "papers": papers,
                "institution_raw": affiliations[0] if len(affiliations) == 1 else affiliations,
                "institutions": affiliations,
                "institution_ids": [],
                "person_id": person_ids[0] if person_ids else None,
            }
        )
    participants.sort(key=lambda p: p["name"].casefold())
    confidence = (
        sum(1 for p in participants if p["institutions"]) / len(participants)
        if participants else 0.0
    )
    scraped_at = datetime.now(UTC).isoformat()
    return {
        "conference": {k: conf[k] for k in ("name", "short_name", "year", "start_date",
                                            "end_date", "location", "conference_id")},
        "scrape_metadata": {
            "scraped_at": scraped_at,
            "source_url": conf["source_url"],
            "program_available": bool(session_records),
            "program_type": "cebra_events_drupal",
            "errors": [],
            "pipeline": {
                "extractor": EXTRACTOR,
                "extractor_version": EXTRACTOR_VERSION,
                "sessions": len(session_records),
                "papers": sum(len(s["papers"]) for s in session_records),
                "participants": len(participants),
                "affiliation_coverage": round(confidence, 4),
            },
        },
        "sessions": session_records,
        "participants": participants,
    }


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict) -> dict:
    report = latest_report(raw_dir)
    by_url = report["by_url"]
    sessions: dict[str, Session] = {}
    people: dict[str, Person] = {}

    for url, item in by_url.items():
        path = Path(item["storage_path"])
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        if "full-conference-program" in url:
            page_sessions, page_people = parse_program_page(text, conf["year"])
            for sid, session in page_sessions.items():
                existing = sessions.setdefault(
                    sid, Session(session_id=session.session_id, title="")
                )
                existing.title = existing.title or session.title
                existing.track = existing.track or session.track
                existing.date = existing.date or session.date
                existing.time = existing.time or session.time
                existing.room = existing.room or session.room
                if not existing.chairs:
                    existing.chairs = session.chairs
                if not existing.presenting_authors:
                    existing.presenting_authors = session.presenting_authors
            for person in page_people:
                people.setdefault(person.person_id, person)
        elif "session-detail?sid=" in url:
            sid = parse_qs(urlparse(url).query)["sid"][0]
            session = sessions.setdefault(
                sid, Session(session_id=_stable_id("session", sid), title="")
            )
            parse_session_page(text, session)
        elif "person-profile" in url:
            pid = _pid_from_href(url) or ""
            person = people.setdefault(pid, Person(person_id=pid, name=""))
            parse_person_page(text, person)

    complete = [s for s in sessions.values() if s.title]
    data = build(conf, complete, list(people.values()))

    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "data.json").write_text(
        json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    published.parent.mkdir(parents=True, exist_ok=True)
    published.write_text(
        json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return data["scrape_metadata"]["pipeline"]


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract the CEBRA 2026 program offline")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--published", type=Path, default=DEFAULT_PUBLISHED)
    args = parser.parse_args()
    metrics = run(args.raw_dir, args.output_dir, args.published, DEFAULT_CONFERENCE)
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()

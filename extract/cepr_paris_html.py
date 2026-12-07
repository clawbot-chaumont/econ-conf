"""CEPR Paris Symposium extractor from the archived event web pages.

cepr.org serves a Cloudflare JS challenge to plain HTTP clients, so the two pages
are archived as rendered DOM (see :mod:`collect.cepr_browser`). This module reads
those HTML captures offline and never touches the network:

* the **event-series page** carries the day narratives, the plenary panels, the
  keynote/conversation sessions and the PhD poster list, each participant given as
  ``Name (Institution and CEPR)``;
* the **RPN sessions page** carries the parallel paper sessions as
  ``<li><strong>Paper title</strong>, Presenter (Inst), with Coauthor and Coauthor``.

Both are parsed with BeautifulSoup into the same ``Session``/``Paper``/``Author``
model as the PDF extractor, and published through the shared ``build`` envelope.
Sessions that carry no specific time (panels, keynotes, posters) still keep their
day and title so the participant roster is complete.

Usage::

    python -m extract.cepr_paris_html --raw-dir data/raw/ceprps-2026 \
        --published data/conferences/ceprps2026/published/data.json
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
from datetime import UTC, datetime
from pathlib import Path

from bs4 import BeautifulSoup

from extract.cepr import Author, Paper, Session, _clean_institutions

EXTRACTOR = "extract.cepr_paris_html"
EXTRACTOR_VERSION = "0.1.0"

DEFAULT_RAW_DIR = Path("data/raw/ceprps-2026")
DEFAULT_OUTPUT_DIR = Path("data/outputs/ceprps-2026")
DEFAULT_PUBLISHED = Path("data/conferences/ceprps2026/published/data.json")

CONFERENCE = {
    "conference_id": "ceprps-2026",
    "name": "CEPR Paris Symposium",
    "short_name": "CEPRPS",
    "year": 2026,
    "start_date": "2026-12-03",
    "end_date": "2026-12-08",
    "location": "Paris, France",
    "source_url": (
        "https://cepr.org/events/event-series/cepr-paris-symposium/cepr-paris-symposium-2026"
    ),
    "program_type": "cepr_paris_html",
}

EVENT_SERIES_URL = (
    "https://cepr.org/events/event-series/cepr-paris-symposium/cepr-paris-symposium-2026"
)
RPN_URL = "https://cepr.org/research-policy-networks-sessions-paris-symposium"

_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
}
_DAY = re.compile(
    r"(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s*(\d{1,2})\s+([A-Za-z]+)"
)
_TIME = re.compile(r"(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})")
_PANEL_LABELS = ("Moderator", "Panellists", "Opening remarks", "Chair", "Chairs")
_UNIT_WORDS = re.compile(
    r"\b(?:university|college|school|institute|bank|centre|center|department|"
    r"foundation|council)\b",
    re.IGNORECASE,
)


def _clean(value: str | None) -> str:
    value = html.unescape(value or "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", value).strip()


def _stable_id(prefix: str, *parts: str) -> str:
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def _day_iso(value: str, year: int) -> str | None:
    match = _DAY.search(value)
    if not match:
        return None
    month = _MONTHS.get(match.group(2).lower())
    if month is None:
        return None
    return f"{year:04d}-{month:02d}-{int(match.group(1)):02d}"


def _people_with_institutions(value: str) -> list[Author]:
    """Parse ``Name (Institution and CEPR)`` occurrences in a free-text run."""
    people: list[Author] = []
    for match in re.finditer(r"([A-ZÀ-Þ][\wÀ-ÿ'’.\- ]+?)\s*\(([^()]*)\)", value):
        name = _clean(match.group(1)).strip(" ,;")
        name = re.sub(r"^(?:Moderator|Panellists?|Chair|Chairs|Opening remarks by)"
                      r"\s*:\s*", "", name, flags=re.IGNORECASE)
        name = re.sub(r"^Keynote\s+", "", name, flags=re.IGNORECASE)
        if not name or len(name.split()) < 2:
            continue
        institutions = _clean_institutions(match.group(2))
        merged: list[str] = []
        for part in institutions:
            if merged and part[:1].isupper() and len(part.split()) == 1 and not part.isupper():
                merged[-1] = f"{merged[-1]}, {part}"
            else:
                merged.append(part)
        people.append(Author(name=name, institutions=merged))
    return people


def _plain_author_names(value: str) -> list[Author]:
    """Parse ``A, B and C`` author lists that omit institutional parentheses."""
    names: list[Author] = []
    for chunk in re.split(r",|\s+and\s+", _clean(value)):
        chunk = chunk.strip()
        if not chunk or "(" in chunk or _UNIT_WORDS.search(chunk):
            continue
        parts = chunk.split()
        if not 2 <= len(parts) <= 4 or not parts[0][:1].isupper():
            continue
        names.append(Author(name=chunk))
    return names


def _paper_with_coauthors(value: str) -> list[Author]:
    """Parse ``Title, Presenter (Inst), with A and B`` -> presenter + coauthors.

    The first named person is the presenter; the ``with`` tail may join coauthors
    with commas and/or ``and``. Coauthor institutions are usually not given, and
    some author lists omit the parenthesised institution entirely.
    """
    text = _clean(value)
    if "," not in text:
        return []
    _, _, tail = text.partition(",")
    lead, _, rest = tail.partition(" with ")
    authors = _people_with_institutions(lead)
    if not authors:
        authors = _plain_author_names(lead)
    if not authors:
        return []
    authors[0].is_presenter = True
    tail_names: list[str] = []
    if rest:
        for chunk in re.split(r",|\s+and\s+", rest):
            chunk = _clean(chunk)
            if not chunk or "(" in chunk:
                continue
            if len(chunk.split()) >= 2:
                tail_names.append(chunk)
    for name in tail_names:
        authors.append(Author(name=name))
    return authors


def parse_rpn_sessions(document: str, year: int = 2026) -> list[Session]:
    """Parse the 2026 parallel paper sessions on the RPN sessions page."""
    soup = BeautifulSoup(document, "html.parser")
    blocks = soup.select("div.o-content-from-editor")
    sessions: list[Session] = []
    for block in blocks:
        # The page lists 2026 first, then a ``... sessions from ... in 2025`` intro
        # followed by the previous edition; stop at that marker.
        block_text = _clean(block.get_text(" "))
        if "Below you will find the sessions" in block_text:
            break
        paragraphs = block.find_all("p")
        if not paragraphs:
            continue
        title = _clean(paragraphs[0].get_text(" "))
        dated = [
            _clean(p.get_text(" ")) for p in paragraphs if _TIME.search(p.get_text(" "))
        ]
        if not dated or "RPN Session" not in title:
            continue
        date_line = dated[0]
        day = _day_iso(date_line, year)
        # The RPN page lists 2026 first and the 2025 recap after; scope by date and
        # the venue set that only the 2026 edition uses.
        if day is None or not day.startswith(f"{year:04d}-12-"):
            continue
        start, end = _slot_times(date_line)
        venue = _venue_in(date_line)
        chair = _chair_for(block)
        papers: list[Paper] = []
        for item in block.find_all("li"):
            li_text = _clean(item.get_text(" "))
            if li_text.casefold().endswith("tbc") or "RPN Session:" in li_text:
                continue
            strong = item.find("strong")
            paper_title = _clean(strong.get_text(" ")).rstrip(",") if strong else li_text
            if not paper_title:
                continue
            authors = _paper_with_coauthors(li_text)
            papers.append(
                Paper(
                    title=paper_title,
                    paper_id=_stable_id("paper", day, paper_title, str(len(papers))),
                    authors=authors,
                    start=start,
                    end=end,
                )
            )
        session = Session(
            session_id=_stable_id("session", day, title),
            title=title,
            day=day,
            venue=venue,
            chair=chair,
            papers=papers,
        )
        sessions.append(session)
    return sessions


def _slot_times(line: str) -> tuple[str | None, str | None]:
    match = _TIME.search(line)
    if not match:
        return None, None
    return match.group(1), match.group(2)


def _venue_in(line: str) -> str | None:
    match = re.search(
        r"(\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2})\s*(.+)$", line
    )
    if not match:
        return None
    venue = _clean(match.group(2))
    return venue or None


def _chair_for(block) -> Author | None:
    for paragraph in block.find_all("p"):
        text = _clean(paragraph.get_text(" "))
        match = re.match(r"Chairs?\s*:\s*(.+)", text)
        if not match:
            continue
        people = _people_with_institutions(match.group(1))
        if people:
            people[0].is_presenter = False
            return people[0]
        names = _clean(match.group(1))
        if names and len(names.split()) >= 2:
            return Author(name=names)
    return None


def parse_event_series(document: str, year: int = 2026) -> list[Session]:
    """Parse plenary panels, keynotes and PhD posters from the event-series page."""
    soup = BeautifulSoup(document, "html.parser")
    sessions: list[Session] = []
    # Plenary panels / conversations / keynotes live in the day accordions' list items.
    for accordion in soup.select("div.c-accordion"):
        day_label = accordion.select_one(".c-accordion__initial-text")
        day_text = _clean(day_label.get_text(" ")) if day_label else ""
        day = _day_iso(day_text, year)
        content = accordion.select_one("div.o-content-from-editor")
        if content is None:
            continue
        for item in content.find_all("li"):
            strong = item.find("strong")
            if strong is None:
                continue
            title = _clean(strong.get_text(" "))
            has_panel = "Panellists" in item.get_text() or "Moderator" in item.get_text()
            if (
                not has_panel
                and "Keynote" not in title
                and "Conversation" not in title
                and "Panel" not in title
            ):
                continue
            if title.casefold() == "keynote":
                # ``Keynote Name (Inst)``: the strong tag is just "Keynote".
                people = _people_with_institutions(item.get_text(" "))
                if not people:
                    continue
                title = f"Keynote: {people[0].name}"
                authors = people
                sessions.append(
                    Session(
                        session_id=_stable_id("session", day or "", title),
                        title=title,
                        day=day,
                        papers=[Paper(title=title,
                                      paper_id=_stable_id("paper", day or "", title),
                                      authors=authors)],
                    )
                )
                continue
            authors = _people_with_institutions(item.get_text(" "))
            chair = _moderator(item)
            if not authors and not chair:
                continue
            sessions.append(
                Session(
                    session_id=_stable_id("session", day or "", title),
                    title=title,
                    day=day,
                    papers=[
                        Paper(
                            title=title,
                            paper_id=_stable_id("paper", day or "", title),
                            authors=authors,
                        )
                    ],
                    chair=chair,
                )
            )
    sessions.extend(_parse_posters(soup))
    return sessions


def _moderator(item) -> Author | None:
    for raw in re.split(r"<br\s*/?>", str(item)):
        text = _clean(BeautifulSoup(raw, "html.parser").get_text(" "))
        match = re.match(r"Moderator\s*:\s*(.+)", text)
        if match:
            people = _people_with_institutions(match.group(1))
            if people:
                return people[0]
            name = _clean(match.group(1))
            if name:
                return Author(name=name)
    return None


YEAR = 2026


def _parse_posters(soup: BeautifulSoup) -> list[Session]:
    heading = None
    for node in soup.find_all("h2"):
        if "Posters" in node.get_text():
            heading = node
            break
    posters: list[Session] = []
    if heading is None:
        return posters
    for node in heading.find_all_next("h3"):
        text = _clean(node.get_text(" "))
        if "|" not in text:
            break
        title, _, presenter = text.partition("|")
        title, presenter = _clean(title), _clean(presenter)
        if not presenter:
            continue
        posters.append(
            Session(
                session_id=_stable_id("session", "poster", title),
                title=f"Poster: {title}",
                day=f"{YEAR}-12-08",
                papers=[
                    Paper(
                        title=title,
                        paper_id=_stable_id("paper", "poster", title),
                        authors=[Author(name=presenter, is_presenter=True)],
                    )
                ],
            )
        )
    return posters


def _archived_pages(raw_dir: Path) -> dict[str, str]:
    """Return ``{url: html}`` for the newest capture of each archived page."""
    pages: dict[str, Path] = {}
    for run in sorted((raw_dir / "fetch-runs").glob("*.json")):
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in report.get("pages", []) + report.get("archived", []):
            url = page.get("final_url") or page.get("url") or ""
            storage = Path(page.get("storage_path", ""))
            if not storage.is_file() and page.get("sha256"):
                candidate = raw_dir / f"{page['sha256']}.html"
                if candidate.is_file():
                    storage = candidate
            if storage.is_file():
                pages[url] = storage
    return {
        url: path.read_text(encoding="utf-8", errors="replace")
        for url, path in pages.items()
    }


def parse_archive(raw_dir: Path) -> list[Session]:
    pages = _archived_pages(raw_dir)
    sessions: list[Session] = []
    for url, document in pages.items():
        if "research-policy-networks-sessions" in url:
            sessions.extend(parse_rpn_sessions(document))
        elif "cepr-paris-symposium-2026" in url or "event-series" in url:
            sessions.extend(parse_event_series(document))
    sessions.sort(key=lambda s: (s.day or "", s.papers[0].start if s.papers and
                                 s.papers[0].start else "", s.title.casefold()))
    return sessions


def validate(sessions: list[Session]) -> list[str]:
    errors: list[str] = []
    if not sessions:
        errors.append("no sessions extracted")
    for session in sessions:
        if not session.title:
            errors.append("session without title")
        for paper in session.papers:
            if not paper.title:
                errors.append(f"session {session.title!r}: paper without title")
            for author in paper.authors:
                if not author.name:
                    errors.append(f"paper {paper.title!r}: author without name")
    return errors


def build(conf: dict, sessions: list[Session]) -> dict:
    from extract.cepr import build as _pdf_build

    # The PDF build() already produces the shared envelope; it only reads
    # chair/papers/discussant/day/room/venue from the Session objects.
    data = _pdf_build(conf, list(sessions))
    data["scrape_metadata"]["pipeline"]["extractor"] = EXTRACTOR
    data["scrape_metadata"]["pipeline"]["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict = CONFERENCE) -> dict:
    sessions = parse_archive(raw_dir)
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Extract CEPR Paris Symposium from archived event web pages"
    )
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--published", type=Path, default=DEFAULT_PUBLISHED)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.raw_dir, args.output_dir, args.published)
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        for error in validate(parse_archive(args.raw_dir)):
            print(f"ERROR: {error}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

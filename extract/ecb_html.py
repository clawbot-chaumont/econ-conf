"""ECB conference web pages extractor (ECB Annual Research Conference + ECB/IMF MPRC).

Both events publish their programme as the same ECB template: a series of
``div.definition-list`` day blocks, each with a ``.header .title`` naming the day
and a ``<dl>`` of ``<dt>TIME</dt> <dd>...</dd>`` slots. Inside a ``<dd>`` a
``<h3>``/``<h4>`` is a heading (session, paper, keynote, panel), ``<p>`` holds
prose, and ``<ul><li>`` lists authors. Presenters carry a trailing ``*`` and a
``Discussant:`` paragraph attaches to the preceding paper.

Extraction is offline over the archived page bytes; this module never touches the
network. It reuses the shared CEPR ``Session``/``Paper``/``Author`` model and
``build`` envelope so the published JSON is uniform with the rest of the corpus.
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import UTC, datetime
from pathlib import Path

from bs4 import BeautifulSoup, Tag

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

EXTRACTOR = "extract.ecb_html"
EXTRACTOR_VERSION = "0.1.0"

DEFAULT_RAW_ROOT = Path("data/raw")

CONFERENCES: dict[str, dict] = {
    "ecbarc-2026": {
        "conference_id": "ecbarc-2026",
        "name": "ECB Annual Research Conference",
        "short_name": "ECBARC",
        "year": 2026,
        "start_date": "2026-09-16",
        "end_date": "2026-09-17",
        "location": "Frankfurt am Main, Germany",
        "source_url": (
            "https://www.ecb.europa.eu/press/conferences/html/"
            "20260916_11th_ecb_annual_research_conference.en.html"
        ),
        "program_type": "ecb_html",
    },
    "mprc-2026": {
        "conference_id": "mprc-2026",
        "name": "ECB/IMF Conference on Financial Stability and Macroprudential Policy",
        "short_name": "MPRC",
        "year": 2026,
        "start_date": "2026-12-02",
        "end_date": "2026-12-03",
        "location": "Frankfurt am Main, Germany",
        "source_url": (
            "https://www.ecb.europa.eu/press/conferences/html/20261202_financial_stability.en.html"
        ),
        "program_type": "ecb_html",
    },
}

_MONTHS = {
    m: i
    for i, m in enumerate(
        [
            "january",
            "february",
            "march",
            "april",
            "may",
            "june",
            "july",
            "august",
            "september",
            "october",
            "november",
            "december",
        ],
        start=1,
    )
}
_DATE_RE = re.compile(r"(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})")
_TIME_RE = re.compile(r"^(\d{1,2})[:.](\d{2})$")

#: Headings that mark the start of a logistics-only slot we keep out of papers.
_LOGISTICS = (
    "registration",
    "coffee",
    "lunch",
    "buffet",
    "dinner",
    "end of",
    "break",
    "reception",
    "welcome coffee",
)


def _day_iso(text: str, fallback_year: int) -> str | None:
    match = _DATE_RE.search(text)
    if not match:
        return None
    day, month_name, year = match.groups()
    month = _MONTHS.get(month_name.lower())
    if not month:
        return None
    return f"{int(year):04d}-{month:02d}-{int(day):02d}"


def _cell_text(node: Tag | None) -> str:
    return _clean(node.get_text(" ") if node else None)


def parse_person(raw: str) -> Author:
    """Split ``Name, Institution`` (presenter flagged by a trailing ``*``)."""
    raw = _clean(raw)
    is_presenter = raw.endswith("*") or ", *" in raw or "*," in raw
    clean = raw.replace("*", "").strip().rstrip(",").strip()
    if "," in clean:
        name, institution = clean.split(",", 1)
    else:
        name, institution = clean, ""
    name = _clean(name)
    institutions = [_clean(institution)] if _clean(institution) else []
    return Author(name=name, institutions=institutions, is_presenter=is_presenter, raw=raw)


def _parse_people_list(node: Tag) -> tuple[list[Author], list[Author]]:
    """Return (authors, discussants) from a ``<dd>`` body."""
    authors: list[Author] = []
    discussants: list[Author] = []
    for li in node.find_all("li"):
        text = _cell_text(li)
        if not text:
            continue
        if text.lower().startswith("discussant"):
            _, _, rest = text.partition(":")
            for chunk in re.split(r";\s*(?=[A-ZÀ-Ý])", rest.strip()):
                if _clean(chunk):
                    discussants.append(parse_person(chunk))
        else:
            authors.append(parse_person(text))
    for para in node.find_all("p", recursive=False):
        text = _cell_text(para)
        if text.lower().startswith("discussant"):
            _, _, rest = text.partition(":")
            for chunk in re.split(r";\s*(?=[A-ZÀ-Ý])", rest.strip()):
                if _clean(chunk):
                    discussants.append(parse_person(chunk))
    return authors, discussants


def _parse_people_inline(text: str) -> list[Author]:
    """Parse a ``Name, Inst; Name, Inst`` run (used for chairs / discussants / panels)."""
    people: list[Author] = []
    for chunk in re.split(r";\s*(?=[A-ZÀ-Ý])|\s{2,}(?=[A-ZÀ-Ý][a-z])", text):
        chunk = _clean(chunk)
        if not chunk:
            continue
        people.append(parse_person(chunk))
    return people


def _looks_like_session(title: str) -> bool:
    low = title.lower()
    return bool(
        re.match(r"session\s+[ivx\d]", low)
        or low.startswith(("policy panel", "panel discussion", "lightning session"))
    )


def _looks_like_paper_heading(title: str) -> bool:
    low = title.lower()
    return not (
        low.startswith(
            (
                "welcome",
                "keynote",
                "jean monnet",
                "dinner speech",
                "chair:",
                "closing",
                "end of",
            )
        )
        or any(low.startswith(word) for word in _LOGISTICS)
    )


def _discussants_of(node: Tag) -> list[Author]:
    people: list[Author] = []
    for li in node.find_all("li"):
        text = _cell_text(li)
        if text.lower().startswith("discussant"):
            people.extend(_parse_people_inline(text.split(":", 1)[1]))
    for para in node.find_all("p"):
        text = _cell_text(para)
        if text.lower().startswith("discussant"):
            people.extend(_parse_people_inline(text.split(":", 1)[1]))
    return people


def _authors_of(node: Tag) -> list[Author]:
    people: list[Author] = []
    for li in node.find_all("li"):
        text = _cell_text(li)
        if not text or text.lower().startswith("discussant"):
            continue
        people.append(parse_person(text))
    return people


def _make_paper(title: str, people: list[Author], conf: dict) -> Paper | None:
    if not title or not people:
        return None
    if not any(a.is_presenter for a in people):
        people[0].is_presenter = True
    return Paper(
        title=title,
        paper_id=_stable_id("paper", conf["conference_id"], _clean(title).casefold()),
        authors=people,
    )


def _slot_papers(dd: Tag, session: Session, conf: dict) -> tuple[list[Paper], Author | None]:
    """Extract every paper embedded in one ``<dd>`` slot, in document order.

    Handles three layouts seen across the two ECB events:
      * bare paper: ``<h3>Title</h3><ul>authors</ul>`` (optionally a later
        ``Discussant:`` paragraph);
      * session header followed by its first paper(s) in the same slot;
      * lightning/accordion: ``div.accordion`` with ``.header>.title`` +
        ``.content-box>ul`` per paper;
      * panel: ``<h3>Panel</h3><ul>panellists</ul><p>Moderator: ...</p>``.

    Returns ``(papers, moderator)``; the moderator becomes the session chair.
    """
    papers: list[Paper] = []
    heading: str | None = None
    pending: list[Author] = []
    pending_discussant: Author | None = None
    moderator: Author | None = None

    def flush(inline_disc: Author | None = None) -> None:
        nonlocal heading, pending, pending_discussant
        if heading and pending:
            paper = _make_paper(heading, pending, conf)
            if paper is not None:
                paper.discussant = inline_disc or pending_discussant
                papers.append(paper)
        heading, pending, pending_discussant = None, [], None

    for child in dd.children:
        if not isinstance(child, Tag):
            continue
        name = child.name
        if name in ("h3", "h4"):
            text = _cell_text(child)
            if not text or _looks_like_session(text):
                continue
            if heading and pending:
                flush()
            heading = text
        elif name == "ul":
            authors = _authors_of(child)
            if authors:
                if heading is None:
                    # Panellists listed directly under the session heading.
                    heading = session.title
                pending.extend(authors)
            for disc in _discussants_of(child):
                pending_discussant = pending_discussant or disc
        elif name == "p":
            text = _cell_text(child)
            low = text.lower()
            if low.startswith("chair:"):
                continue
            if low.startswith("moderator:"):
                people = _parse_people_inline(text.split(":", 1)[1])
                if people:
                    moderator = people[0]
                continue
            if low.startswith("discussant"):
                disc = _parse_people_inline(text.split(":", 1)[1])
                if not disc:
                    continue
                if heading and pending:
                    pending_discussant = pending_discussant or disc[0]
                elif papers:
                    papers[-1].discussant = papers[-1].discussant or disc[0]
                continue
            if low.startswith(("panellists:", "panelists:")):
                people = _parse_people_inline(text.split(":", 1)[1])
                if heading is None:
                    heading = session.title
                pending.extend(people)
                continue
            if heading and not pending and text:
                people = _parse_people_inline(text)
                if people:
                    pending.extend(people)
        elif (
            isinstance(child, Tag)
            and child.name == "div"
            and "accordion" in (child.get("class") or [])
        ):
            # Each paper is a .header/.title followed by a .content-box>ul.
            current_title: str | None = None
            for node in child.children:
                if not isinstance(node, Tag):
                    continue
                if "header" in (node.get("class") or []):
                    title_node = node.select_one(".title")
                    current_title = _cell_text(title_node)
                elif "content-box" in (node.get("class") or []):
                    people: list[Author] = []
                    for ul in node.find_all("ul"):
                        people.extend(_authors_of(ul))
                    paper = _make_paper(current_title or session.title, people, conf)
                    if paper is not None:
                        papers.append(paper)
                    current_title = None
    if heading and pending:
        flush()
    return papers, moderator


def parse_page(document: str, conf: dict) -> list[Session]:
    soup = BeautifulSoup(document, "html.parser")
    sessions: list[Session] = []
    current: Session | None = None
    order = 0

    for block in soup.select("div.definition-list"):
        header = block.select_one(".header .title")
        day = _day_iso(_cell_text(header), conf["year"]) if header else None
        dl = block.find("dl")
        if dl is None:
            continue
        for dt in dl.find_all("dt", recursive=False):
            dd = dt.find_next_sibling("dd")
            if dd is None:
                continue
            time_text = _cell_text(dt)
            start = None
            match = _TIME_RE.match(time_text)
            if match:
                start = f"{int(match.group(1)):02d}:{match.group(2)}"

            headings = [_cell_text(h) for h in dd.find_all(["h3", "h4"])]
            primary = headings[0] if headings else _cell_text(dd.find("p", recursive=False))
            if not primary and not dd.find("ul"):
                continue
            if any(primary.lower().startswith(word) for word in _LOGISTICS) and not (dd.find("ul")):
                continue

            chair = None
            chair_para = next(
                (p for p in dd.find_all("p") if _cell_text(p).lower().startswith("chair:")),
                None,
            )
            if chair_para:
                chair_people = _parse_people_inline(_cell_text(chair_para).split(":", 1)[1])
                chair = chair_people[0] if chair_people else None

            if primary and _looks_like_session(primary):
                subtitle = ""
                if len(headings) > 1 and not _looks_like_session(headings[1]):
                    subtitle = headings[1]
                title = f"{primary} {subtitle}".strip() if subtitle else primary
                order += 1
                current = Session(
                    session_id=_stable_id("session", conf["conference_id"], str(order)),
                    title=title,
                    day=day,
                    chair=chair,
                )
                sessions.append(current)
                slot_papers, moderator = _slot_papers(dd, current, conf)
                if current.chair is None and moderator is not None:
                    current.chair = moderator
                for paper in slot_papers:
                    paper.start = start
                    current.papers.append(paper)
                continue

            if current is None:
                order += 1
                current = Session(
                    session_id=_stable_id("session", conf["conference_id"], str(order)),
                    title="Plenary",
                    day=day,
                )
                sessions.append(current)

            slot_papers, moderator = _slot_papers(dd, current, conf)
            if current.chair is None and moderator is not None:
                current.chair = moderator
            for paper in slot_papers:
                paper.start = start
                current.papers.append(paper)

    return sessions


def _archived_html(raw_dir: Path) -> str:
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    seen: set[str] = set()
    for run in reversed(runs):
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in report.get("pages", []):
            sha = page.get("sha256")
            if not sha or sha in seen:
                continue
            seen.add(sha)
            candidate = raw_dir / f"{sha}.html"
            if candidate.is_file():
                return candidate.read_text(encoding="utf-8", errors="ignore")
    candidates = sorted(raw_dir.glob("*.html"))
    if not candidates:
        raise SystemExit(f"no archived HTML in {raw_dir}")
    return candidates[-1].read_text(encoding="utf-8", errors="ignore")


def validate(sessions: list[Session]) -> list[str]:
    return validate_sessions(sessions)


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, list(sessions))
    data["scrape_metadata"]["pipeline"]["extractor"] = EXTRACTOR
    data["scrape_metadata"]["pipeline"]["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(edition: str, raw_dir: Path, output_dir: Path, published: Path) -> dict:
    conf = CONFERENCES[edition]
    sessions = parse_page(_archived_html(raw_dir), conf)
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
    parser = argparse.ArgumentParser(description="Extract ECB conference programmes")
    parser.add_argument("--edition", required=True, choices=sorted(CONFERENCES))
    parser.add_argument("--raw-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.edition, args.raw_dir, args.output_dir, args.published)
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

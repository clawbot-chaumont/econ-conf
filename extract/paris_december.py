"""Paris December Finance Meeting (PDFM) 2026 extractor from the archived programme.

The meeting site (https://www.paris-december.eu/) embeds the full programme in a
Bootstrap tab pane ``#pills-Program``. The ``sessions`` sub-pane lists one
accordion card per slot; paper sessions carry a ``div.session`` (title plus
``Presiding : Name (Institution)``) followed by one ``div.paper`` per paper::

    <div class="paper" id="paper-8312-Program">
      <h3>Transaction Costs and Stochastic Discount Factors</h3>
      <p>Authors : <strong>Ma Hao (Inst) ; Bianchi Daniele (Inst) ; ...</strong></p>
      <p>Presenter : <strong>Hao Ma (Inst)</strong></p>
      <p>Discussant : <strong>Victor DeMiguel (LBS)</strong></p>
      <p>...abstract...</p>
      <a href="sites/default/files//papers/2026/....pdf">Download paper</a>
    </div>

The page is archived offline (never fetched here) and parsed with BeautifulSoup
into the shared ``Session``/``Paper``/``Author`` model, then published through the
shared ``build`` envelope. Presenters are explicit in the markup.

Usage::

    python -m extract.paris_december --raw-dir data/raw/pdfm2026 \\
        --published data/conferences/pdfm2026/published/data.json
"""

from __future__ import annotations

import argparse
import html
import json
import re
from datetime import UTC, datetime
from pathlib import Path

from bs4 import BeautifulSoup

from extract.cepr import (
    Author,
    Paper,
    Session,
    _clean_institutions,
    _stable_id,
    validate_sessions,
)
from extract.cepr import (
    build as _shared_build,
)

EXTRACTOR = "extract.paris_december"
EXTRACTOR_VERSION = "0.1.0"

DEFAULT_RAW_DIR = Path("data/raw/pdfm2026")
DEFAULT_OUTPUT_DIR = Path("data/outputs/pdfm2026")
DEFAULT_PUBLISHED = Path("data/conferences/pdfm2026/published/data.json")

CONFERENCE = {
    "conference_id": "pdfm-2026",
    "name": "Paris December Finance Meeting",
    "short_name": "PDFM",
    "year": 2026,
    "start_date": "2026-12-17",
    "end_date": "2026-12-17",
    "location": "Paris, France",
    "source_url": "https://www.paris-december.eu/",
    "program_type": "paris_december_html",
}

_NON_PAPER = re.compile(
    r"^(Welcome|Registration|Coffee Break|Lunch|Breakfast|Keynote|Panel|Award|"
    r"Closing|Opening|Reception|Cocktail)\b",
    re.IGNORECASE,
)
_DAY = re.compile(
    r"(January|February|March|April|May|June|July|August|September|October|"
    r"November|December)\s+(\d{1,2}),\s*(\d{4})",
    re.IGNORECASE,
)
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


def _clean(value: str | None) -> str:
    value = html.unescape(value or "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", value).strip()


def _person(segment: str) -> Author | None:
    """Parse ``Name (Institution)``; the name part may contain several words."""
    text = _clean(segment)
    if not text:
        return None
    match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*$", text)
    if match:
        name = _clean(match.group(1))
        institutions = _clean_institutions(match.group(2))
        if name:
            return Author(name=name, institutions=institutions, raw=text)
    return Author(name=text, raw=text) if text else None


def _name_tokens(name: str) -> frozenset[str]:
    """Order-insensitive name key so ``Ma Hao`` matches ``Hao Ma``."""
    return frozenset(
        token.casefold().strip(".,'’")
        for token in re.split(r"\s+", _clean(name))
        if token.strip(".,'’")
    )


def _people(value: str) -> list[Author]:
    """Parse ``Name (Inst) ; Name (Inst) ; ...`` author lists."""
    people: list[Author] = []
    for segment in re.split(r"\s*;\s*", _clean(value)):
        person = _person(segment)
        if person is not None:
            people.append(person)
    return people


def _label_value(paragraph) -> tuple[str, str]:
    label_node = paragraph.find("strong")
    text = _clean(paragraph.get_text(" ", strip=True))
    if ":" in text:
        label, _, value = text.partition(":")
        return _clean(label).casefold(), _clean(value)
    if label_node is not None:
        return "", _clean(label_node.get_text(" ", strip=True))
    return "", text


def _sessions_pane(soup: BeautifulSoup):
    pane = soup.find(id="pills-Program")
    if pane is None:
        return None
    return pane.find("div", class_="tab-pane sessions") or pane.find("div", class_="sessions")


def _parse_session_card(card, conf: dict, day: str | None) -> Session | None:
    header = card.find(class_="card-header")
    if header is None:
        return None
    title = ""
    button = header.find("button")
    title = _clean(button.get_text(" ", strip=True)) if button else ""
    if not title:
        return None
    if _NON_PAPER.match(title) and card.find(class_="paper") is None:
        return None

    papers: list[Paper] = []
    chair: Author | None = None
    for block in card.find_all("div", class_="paper"):
        paper = _parse_paper(block, conf)
        if paper is not None:
            papers.append(paper)

    session_div = card.find("div", class_="session")
    if session_div is not None:
        presiding = session_div.find("p")
        if presiding is not None:
            _, value = _label_value(presiding)
            chair = _person(value)
    if not papers:
        return None

    return Session(
        session_id=_stable_id("session", conf["conference_id"], _clean(title).casefold()),
        title=_clean(title),
        day=day,
        chair=chair,
        papers=papers,
    )


def _parse_paper(block, conf: dict) -> Paper | None:
    heading = block.find(["h3", "h4"])
    if heading is None:
        return None
    title = _clean(heading.get_text(" ", strip=True))
    if not title:
        return None

    authors: list[Author] = []
    presenter: Author | None = None
    discussant: Author | None = None
    for paragraph in block.find_all("p", recursive=False):
        label, value = _label_value(paragraph)
        if label.startswith("author"):
            authors = _people(value)
        elif label.startswith("presenter"):
            presenter = _person(value)
        elif label.startswith("discussant"):
            discussant = _person(value)

    if presenter is not None:
        matched = False
        target = _name_tokens(presenter.name)
        for author in authors:
            if _name_tokens(author.name) == target:
                author.is_presenter = True
                if not author.institutions and presenter.institutions:
                    author.institutions = presenter.institutions
                matched = True
                break
        if not matched:
            presenter.is_presenter = True
            authors.insert(0, presenter)
    elif authors:
        authors[0].is_presenter = True

    return Paper(
        title=title,
        paper_id=_stable_id("paper", conf["conference_id"], title.casefold()),
        authors=authors,
        discussant=discussant,
    )


def parse_html(document: str, conf: dict) -> list[Session]:
    soup = BeautifulSoup(document, "html.parser")
    pane = _sessions_pane(soup)
    if pane is None:
        return []

    day: str | None = None
    day_match = _DAY.search(pane.get_text(" ", strip=True))
    if day_match:
        month = _MONTHS.get(day_match.group(1).casefold())
        if month:
            day = f"{int(day_match.group(3)):04d}-{month:02d}-{int(day_match.group(2)):02d}"

    sessions: list[Session] = []
    for card in pane.find_all("div", class_="card"):
        session = _parse_session_card(card, conf, day)
        if session is not None:
            sessions.append(session)
    return sessions


def _archived_html(raw_dir: Path) -> Path:
    for suffix in ("*.html", "*.htm"):
        candidates = sorted(raw_dir.glob(suffix))
        if candidates:
            return candidates[-1]
    raise SystemExit(f"no archived HTML in {raw_dir}")


def validate(sessions: list[Session]) -> list[str]:
    return validate_sessions(sessions)


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, list(sessions))
    data["scrape_metadata"]["pipeline"]["extractor"] = EXTRACTOR
    data["scrape_metadata"]["pipeline"]["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict = CONFERENCE) -> dict:
    sessions = parse_html(_archived_html(raw_dir).read_text(encoding="utf-8"), conf)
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
    parser = argparse.ArgumentParser(description="Extract Paris December Finance Meeting")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--published", type=Path, default=DEFAULT_PUBLISHED)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.raw_dir, args.output_dir, args.published)
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

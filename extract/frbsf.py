"""Federal Reserve Bank of San Francisco event-page extractor (ACMFR 2026).

The San Francisco Fed builds event pages with WordPress blocks: a flat run of
``h4.wp-block-heading`` headings (session labels, paper titles, logistics), each
followed by one or more 25%/75% column pairs whose left cell is a label
(``Speaker:``/``Chair:``/``Authors:``/``Discussant:``) and whose right cell holds
``<strong>name</strong>, <em>affiliation</em>`` entries. Presenters are marked with
``<span style="text-decoration: underline;">`` (or a leading ``*``).

Offline parse over the archived page; never touches the network. Reuses the shared
CEPR model and ``build`` envelope.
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

EXTRACTOR = "extract.frbsf"
EXTRACTOR_VERSION = "0.1.0"

CONFERENCE = {
    "conference_id": "acmfr-2026",
    "name": "Annual Conference on Macro-Finance Research",
    "short_name": "ACMFR",
    "year": 2026,
    "start_date": "2026-10-09",
    "end_date": "2026-10-09",
    "location": "San Francisco, CA, USA",
    "source_url": (
        "https://www.frbsf.org/news-and-media/events/conferences/2026/10/"
        "conference-on-macro-finance-research-2026/"
    ),
    "program_type": "frbsf_html",
}

_SESSION_RE = re.compile(r"^Session\s+\d+", re.IGNORECASE)
_LOGISTICS = re.compile(
    r"^(reception|dinner|lunch|breakfast|coffee|break|registration|welcome remarks|"
    r"introductory remarks|award ceremony|presentation of|award speech|closing)",
    re.IGNORECASE,
)
_LABELS = {"speaker:", "chair:", "authors:", "discussant:", "presenter:", "panelists:"}


def _people(cell: Tag) -> list[Author]:
    """Parse a value cell (``<strong>Name</strong>, <em>Inst</em>`` repeated) into people."""
    people: list[Author] = []
    # Split into runs separated by <br>; each run = one person.
    runs: list[list[str]] = [[]]
    runs_presenter: list[bool] = [False]
    for node in cell.descendants:
        if isinstance(node, Tag) and node.name == "br":
            runs.append([])
            runs_presenter.append(False)
            continue
        if isinstance(node, Tag) and node.name == "span":
            style = node.get("style", "")
            if "underline" in style:
                text = _clean(node.get_text(" "))
                if text and runs[-1] is not None:
                    runs[-1].append(text)
                    runs_presenter[-1] = True
            continue
        if isinstance(node, Tag):
            continue
        # Skip text that lives inside an underline span (already captured above).
        parent_span = node.parent
        inside_underline = False
        while parent_span is not None and parent_span is not cell:
            if getattr(parent_span, "name", None) == "span" and "underline" in (
                parent_span.get("style", "")
            ):
                inside_underline = True
                break
            parent_span = parent_span.parent
        if inside_underline:
            continue
        text = str(node)
        if text.strip():
            runs[-1].append(text)
    for parts, is_presenter in zip(runs, runs_presenter):
        raw = _clean(" ".join(parts))
        if not raw:
            continue
        frag = BeautifulSoup(raw, "html.parser")
        text = frag.get_text(" ")
        if "underline" in str(cell) and text in cell.get_text(" "):
            pass
        marked = raw.rstrip().endswith("*") or is_presenter
        text = text.replace("*", "").strip().rstrip(",").strip()
        name, _, inst = text.partition(",")
        name = _clean(name)
        institutions = [_clean(inst)] if _clean(inst) else []
        people.append(Author(name=name, institutions=institutions, is_presenter=marked, raw=text))
    return people


def _person_from_text(text: str) -> Author:
    text = _clean(text).replace("*", "")
    name, _, inst = text.partition(",")
    institutions = [_clean(inst)] if _clean(inst) else []
    return Author(name=_clean(name), institutions=institutions)


def parse_page(document: str, conf: dict) -> list[Session]:
    soup = BeautifulSoup(document, "html.parser")
    headings = soup.find_all("h4", class_=lambda c: c and "wp-block-heading" in c)

    sessions: list[Session] = []
    current: Session | None = None
    pending_paper: Paper | None = None
    order = 0

    def ensure_session() -> Session:
        nonlocal current, order
        if current is None:
            order += 1
            current = Session(
                session_id=_stable_id("session", conf["conference_id"], str(order)),
                title="Plenary",
                day=conf["start_date"],
            )
            sessions.append(current)
        return current

    for h4 in headings:
        title = _clean(h4.get_text(" "))
        title = title.strip("*").strip()
        if not title:
            continue

        # Collect the label/value column pairs that follow this heading, up to
        # the next h4 heading.
        pairs: list[tuple[str, Tag]] = []
        node = h4
        while True:
            node = node.find_next()
            if node is None or (isinstance(node, Tag) and node.name == "h4"):
                break
            if isinstance(node, Tag) and node.name == "p":
                text = _clean(node.get_text(" "))
                low = text.lower()
                label = low.split(":", 1)[0] + ":" if ":" in low else ""
                if label in _LABELS:
                    # value is the paragraph in the following sibling column
                    value_cell = node
                    col = node.find_parent("div", class_=lambda c: c and "wp-block-column" in c)
                    if col is not None:
                        sib = col.find_next_sibling(
                            "div", class_=lambda c: c and "wp-block-column" in c
                        )
                        if sib is not None:
                            value_cell = sib
                    pairs.append((label, value_cell))

        if _SESSION_RE.match(title):
            order += 1
            current = Session(
                session_id=_stable_id("session", conf["conference_id"], str(order)),
                title=title,
                day=conf["start_date"],
            )
            sessions.append(current)
            pending_paper = None
            for label, cell in pairs:
                if label == "chair:":
                    people = _people(cell)
                    if people:
                        current.chair = people[0]
            continue

        if _LOGISTICS.match(title):
            # Skip pure logistics headings (no paper record).
            continue

        # A titled paper/speech/keynote/award.
        paper = Paper(
            title=title,
            paper_id=_stable_id("paper", conf["conference_id"], _clean(title).casefold()),
            authors=[],
        )
        for label, cell in pairs:
            if label in ("authors:", "speaker:", "presenter:", "panelists:"):
                paper.authors.extend(_people(cell))
            elif label == "discussant:":
                disc = _people(cell)
                if disc:
                    paper.discussant = disc[0]
            elif label == "chair:":
                people = _people(cell)
                if people:
                    ensure_session()
                    if current is not None and current.chair is None:
                        current.chair = people[0]
        if not paper.authors:
            continue
        if not any(a.is_presenter for a in paper.authors):
            paper.authors[0].is_presenter = True
        ensure_session()
        if current is not None:
            current.papers.append(paper)
        pending_paper = paper
    _ = pending_paper
    return sessions


def _archived_html(raw_dir: Path) -> str:
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    for run in reversed(runs):
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in report.get("pages", []):
            sha = page.get("sha256")
            if sha:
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


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict = CONFERENCE) -> dict:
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
    parser = argparse.ArgumentParser(description="Extract the FRBSF ACMFR programme")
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

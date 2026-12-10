"""International Symposium on Forecasting (ISF) Book of Abstracts extractor.

The ISF publishes its programme as a single PDF *Book of Abstracts* (no session or
time grid). Each abstract is a block of::

    <Title, bold>                      (one or more wrapped bold lines)
    Presenter: Name (Institution)
    Author(s): Name; Name; ...
    <Abstract body, optionally "<Institution> — ...">

Only the presenter is recorded as the paper's author: the book lists an institution
for the presenter but not for the co-authors, so co-authors are intentionally dropped
(owner instruction). One synthetic session (the abstract book) holds every paper.

The 2025 book prints each title directly above its presenter. The 2026 book is a
re-export whose title blocks were detached and reflowed (a title may sit below the
abstract it belongs to), but titles and presenters still pair one-to-one *within a
page*, in reading order, which is how the two are matched here. Titles and presenter
regions come from the 12pt bold (titles) and 10pt regular (presenter) spans.

Offline parse; reuses the shared CEPR model and ``build`` envelope.
"""

from __future__ import annotations

import argparse
import json
import re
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
from extract.cepr import build as _shared_build

EXTRACTOR = "extract.isf_pdf"
EXTRACTOR_VERSION = "0.1.0"

CONFERENCES: dict[str, dict] = {
    "isf-2025": {
        "conference_id": "isf-2025",
        "name": "International Symposium on Forecasting",
        "short_name": "ISF",
        "year": 2025,
        "start_date": "2025-06-29",
        "end_date": "2025-07-02",
        "location": "Beijing, China",
        "source_url": (
            "https://isf.forecasters.org/wp-content/uploads/"
            "BookOfAbstracts-ISF2025a_FINAL.pdf"
        ),
        "program_type": "isf_book_of_abstracts",
        "folder": "isf2025",
    },
    "isf-2026": {
        "conference_id": "isf-2026",
        "name": "International Symposium on Forecasting",
        "short_name": "ISF",
        "year": 2026,
        "start_date": "2026-06-28",
        "end_date": "2026-07-01",
        "location": "Montreal, Canada",
        "source_url": (
            "https://isf.forecasters.org/wp-content/uploads/"
            "BookOfAbstracts-ISF-2026_updated-092526.pdf"
        ),
        "program_type": "isf_book_of_abstracts",
        "folder": "isf2026",
    },
}

SESSION_NAME = "Book of Abstracts"

_SEP = "\u037e"  # the books separate authors with the Greek ano teleia, not ";"
_BOOK_TITLE = "Book of Abstracts"


def _archived_pdf(raw_dir: Path, source_url: str | None = None) -> Path:
    """Return the archived Book-of-Abstracts PDF (matched by source URL when given)."""
    for meta_path in raw_dir.glob("*.meta.json"):
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        storage = Path(meta.get("storage_path", ""))
        if storage.suffix.lower() != ".pdf" or not storage.is_file():
            continue
        if source_url and meta.get("source_url") == source_url:
            return storage
    pdfs = sorted(raw_dir.glob("*.pdf"), key=lambda path: path.stat().st_size, reverse=True)
    if pdfs:
        return pdfs[0]
    raise SystemExit(f"no archived Book-of-Abstracts PDF in {raw_dir}")


def _is_title_line(spans: list[dict]) -> bool:
    text_spans = [span for span in spans if span["text"].strip()]
    if not text_spans:
        return False
    dominant = max(text_spans, key=lambda span: len(span["text"]))
    text = _clean("".join(span["text"] for span in text_spans))
    return (
        "Bold" in dominant["font"]
        and 11.9 <= dominant["size"] <= 12.2
        and text != _BOOK_TITLE
    )


def _page_lines(page) -> list[tuple[bool, str]]:
    """Flat ``(is_title, text)`` lines for one page in reading order."""
    lines: list[tuple[bool, str]] = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            text = _clean("".join(span["text"] for span in spans))
            if not text:
                continue
            lines.append((_is_title_line(spans), text))
    return lines


def _page_groups(page) -> tuple[list[str], list[str]]:
    """Return ``(presenter_lines, title_groups)`` for one page in reading order.

    Titles are grouped per text block: consecutive bold lines inside one block form a
    single (possibly wrapped) title. A presenter line whose institution wraps is joined
    with the following body lines until its parentheses balance (the continuation always
    sits before ``Author(s):``).
    """
    presenters: list[str] = []
    titles: list[str] = []
    lines = _page_lines(page)
    for block in page.get_text("dict")["blocks"]:
        buffer: list[str] = []
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            text = _clean("".join(span["text"] for span in spans))
            if not text:
                continue
            if _is_title_line(spans):
                buffer.append(text)
                continue
            if buffer:
                titles.append(" ".join(buffer))
                buffer = []
        if buffer:
            titles.append(" ".join(buffer))

    index = 0
    while index < len(lines):
        is_title, text = lines[index]
        if text.startswith("Presenter") and not is_title:
            joined = text
            while joined.count("(") > joined.count(")") and index + 1 < len(lines):
                next_title, next_text = lines[index + 1]
                if next_title or next_text.startswith(("Author(s)", "Presenter")):
                    break
                index += 1
                joined = _clean(f"{joined} {next_text}")
            presenters.append(joined)
        index += 1
    return presenters, titles


def _collapse_overflow(titles: list[str], presenter_count: int) -> list[str]:
    """Fold title fragments that wrapped onto their own line back into the title.

    A page prints one title per presenter, but a long title can be broken so that its
    tail (`—A Structural Break`, or a lower-case remainder) becomes a separate group.
    Merge such fragments into the preceding title until the counts line up.
    """
    merged: list[str] = []
    extra = len(titles) - presenter_count
    for title in titles:
        continuation = (
            bool(merged)
            and (
                title.startswith(("\u2014", "\u2013", "-"))
                or title[:1].islower()
            )
        )
        if extra > 0 and continuation:
            merged[-1] = _clean(f"{merged[-1]} {title}")
            extra -= 1
        else:
            merged.append(title)
    while len(merged) > presenter_count and len(merged) >= 2:
        merged[-2] = _clean(f"{merged[-2]} {merged[-1]}")
        merged.pop()
    return merged


def _split_person(part: str) -> tuple[str, str | None]:
    """Split ``Name (Institution)`` where the institution is the last parenthetical.

    Handles nested institutions (``University of ... (UCAS)``) and nickname
    parentheticals (``Chenyu(Sev) Hou (Simon Fraser University)``): the institution is
    the outermost trailing ``(...)``; any remaining bracketed nickname is removed from
    the name.
    """
    part = _clean(part)
    if not part or part.casefold() == "none":
        return ("", None)
    if not part.endswith(")") or "(" not in part:
        return (part, None)
    depth = 0
    start = None
    for index in range(len(part) - 1, -1, -1):
        char = part[index]
        if char == ")":
            depth += 1
        elif char == "(":
            depth -= 1
            if depth == 0:
                start = index
                break
    if start is None:
        return (part, None)
    name = _clean(part[:start])
    institution = _clean(part[start + 1 : -1])
    name = _clean(re.sub(r"\([^()]*\)", " ", name)).strip(" ,;")
    return (name, institution or None)


def _presenters(line: str) -> list[tuple[str, str | None]]:
    body = line.split(":", 1)[1] if ":" in line else ""
    result: list[tuple[str, str | None]] = []
    for part in body.split(_SEP):
        name, institution = _split_person(part)
        if name:
            result.append((name, institution))
    return result


def _title_from_previous(lines: list[str]) -> str:
    """Fallback title when a page's titles cannot be aligned: best-effort line."""
    return _clean(lines[0]) if lines else ""


def parse_pdf(path: Path, conf: dict) -> list[Session]:
    document = pymupdf.open(path)
    papers: list[Paper] = []
    by_title: dict[str, Paper] = {}
    for page in document:
        presenters, titles = _page_groups(page)
        if len(titles) > len(presenters):
            titles = _collapse_overflow(titles, len(presenters))
        for index, presenter_line in enumerate(presenters):
            people = _presenters(presenter_line)
            if not people:
                continue
            title = titles[index] if index < len(titles) else ""
            if not title:
                title = _title_from_previous(people[0][0].split())
            title = title.replace(_SEP, ";")
            name, institution = people[0]
            author = Author(
                name=name,
                institutions=[institution] if institution else [],
                is_presenter=True,
                raw=presenter_line,
            )
            # A paper presented by two people shares its exact title in the book; keep
            # one paper and record both presenters (and their institutions) rather than
            # collapsing a presenter away.
            existing = by_title.get(title.casefold())
            if existing is not None:
                existing.authors.append(author)
                continue
            paper = Paper(
                title=title,
                paper_id=_stable_id(
                    "paper", conf["conference_id"], title.casefold(), name.casefold()
                ),
                authors=[author],
            )
            by_title[title.casefold()] = paper
            papers.append(paper)
    session = Session(
        session_id=_stable_id("session", conf["conference_id"], SESSION_NAME),
        title=SESSION_NAME,
        day=conf["start_date"],
        papers=papers,
    )
    return [session] if papers else []


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, list(sessions))
    pipeline = data["scrape_metadata"]["pipeline"]
    pipeline["extractor"] = EXTRACTOR
    pipeline["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict) -> dict:
    sessions = parse_pdf(_archived_pdf(raw_dir, conf["source_url"]), conf)
    errors = validate_sessions(sessions)
    data = build(conf, sessions)
    data["scrape_metadata"]["source_url"] = conf["source_url"]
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
    parser = argparse.ArgumentParser(description="Extract an ISF Book of Abstracts PDF")
    parser.add_argument("--edition", required=True, choices=sorted(CONFERENCES))
    parser.add_argument("--raw-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.raw_dir, args.output_dir, args.published, CONFERENCES[args.edition])
    print(json.dumps(summary, indent=2))
    if args.strict and summary["validation_errors"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

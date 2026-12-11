"""International Risk Management Conference (IRMC) 2026 programme PDF extractor.

The conference publishes its programme as a landscape PDF: a plenary/keynote agenda
first, then days of *parallel sessions* laid out as a multi-column table (one area per
column, one paper per column per time slot), plus poster lists and a "Meet the Editors"
panel.

Parsing is offline and reads only the archived PDF (``data/raw/<edition_id>/``). The
parallel layout is resolved from PyMuPDF text *blocks*: each paper is one block that
begins inside a column whose left edge is anchored by the area header (``A1.``,
``B3.`` …); the block is assigned to the nearest area column and its time slot comes
from the nearest time-marker block above it on that column. This isolates the interleaved
multi-column text without relying on fragile midpoints. Plenaries/keynotes, the poster
lists and the "Meet the Editors" panel are read from their plain-text lines.

Every paper requires at least one author (the contract rejects author-less papers); a
title block without a recognisable author record is dropped rather than invented.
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

EXTRACTOR = "extract.irmc_pdf"
EXTRACTOR_VERSION = "0.1.0"

CONFERENCES: dict[str, dict] = {
    "irmc-2026": {
        "conference_id": "irmc-2026",
        "name": "International Risk Management Conference",
        "short_name": "IRMC",
        "year": 2026,
        "start_date": "2026-06-22",
        "end_date": "2026-06-23",
        "location": "Warsaw, Poland",
        "source_url": (
            "https://www.therisksociety.com/wp-content/uploads/2026/06/"
            "PROGRAM_IRMC2026_Plenary-and-Parallel-sessions_18062026.pdf"
        ),
        "program_type": "pdf_agenda",
        "folder": "irmc2026",
    },
}

_DAY = re.compile(r"June\s+(\d{1,2}),\s*(\d{4})")
_AREA = re.compile(r"^([A-D])(\d)\.\s*(.*)$")
_RANGE = re.compile(r"^(\d{1,2})[.:](\d{2})\s*[-–]\s*(\d{1,2})[.:](\d{2})")
_PARALLEL = re.compile(r"Parallel session\s*\(([A-D])\)", re.IGNORECASE)
_PLENARY = re.compile(r"^Plenary\s+\d+", re.IGNORECASE)
_CHAIR = re.compile(r"^Chairs?(?:man|men)?\s*:\s*(.*)$")

_NOISE = (
    "La parte di immagine",
    "Timing:",
)


def _archived_pdf(raw_dir: Path, source_url: str | None = None) -> Path:
    best: tuple[tuple[bool, bool], Path] | None = None
    for meta_path in raw_dir.glob("*.meta.json"):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        storage = Path(meta.get("storage_path", ""))
        if storage.suffix.lower() != ".pdf" or not storage.is_file():
            continue
        key = (meta.get("source_url") == source_url, meta.get("kind") == "program")
        if best is None or key > best[0]:
            best = (key, storage)
    if best is not None:
        return best[1]
    pdfs = sorted(raw_dir.glob("*.pdf"), key=lambda p: p.stat().st_size, reverse=True)
    if not pdfs:
        raise SystemExit(f"no archived PDF in {raw_dir}")
    return pdfs[0]


def _day(text: str, conf: dict) -> str | None:
    match = _DAY.search(text)
    if not match:
        return None
    return f"{int(match.group(2)):04d}-06-{int(match.group(1)):02d}"


def _hm(hh: str, mm: str) -> str | None:
    hour, minute = int(hh), int(mm)
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def _range(text: str) -> tuple[str | None, str | None]:
    match = _RANGE.match(text.strip())
    if not match:
        return None, None
    return _hm(match.group(1), match.group(2)), _hm(match.group(3), match.group(4))


def _authors(text: str) -> list[Author]:
    """Split ``Name (Inst); Name (Inst)`` into authors, keeping full institutions."""
    text = _clean(text)
    authors: list[Author] = []
    depth = 0
    current = ""
    for char in text:
        if char == "(":
            depth += 1
        elif char == ")":
            depth = max(0, depth - 1)
        if depth == 0 and char in ";,":
            if current.strip():
                authors.append(current.strip())
            current = ""
            continue
        current += char
    if current.strip():
        authors.append(current.strip())
    result: list[Author] = []
    for chunk in authors:
        chunk = _clean(chunk).strip(" .,;")
        if not chunk:
            continue
        match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*$", chunk)
        if match and match.group(1):
            name = _clean_name(match.group(1))
            institution = _clean(match.group(2))
            if not name:
                continue
            result.append(
                Author(
                    name=name,
                    institutions=[institution] if institution else [],
                    is_presenter=False,
                    raw=chunk,
                )
            )
    if result:
        result[0].is_presenter = True
    return result


def _clean_name(text: str) -> str:
    """Strip role/title prefixes from a person name (``Keynote Speaker: Xing``, ``- Prof. Y``)."""
    text = _clean(text)
    for _ in range(4):
        before = text
        text = re.sub(r"^\s*[-–—]\s*", "", text)
        text = re.sub(
            r"^(?:Keynote speakers?|Founder[’']s Talk|Opening Speech|Opening Remarks|"
            r"Keynote Address|Panel Discussion|Presenter|Speaker|Moderator)\s*[:\-–]\s*",
            "", text, flags=re.IGNORECASE,
        )
        text = re.sub(
            r"^(?:Prof\.?|Professor|Dr\.?|Mr\.?|Ms\.?|Mrs\.?)\s+", "", text,
            flags=re.IGNORECASE,
        )
        text = text.strip(" -–—:,;")
        if text == before:
            break
    return text


def _looks_like_name(text: str) -> bool:
    """True when ``text`` is a short capitalised person name (author-record prefix)."""
    text = _clean(text).strip(" ,;")
    if not text or len(text) > 50 or re.search(r"\d", text):
        return False
    tokens = [tok for tok in text.split() if tok]
    if not 1 <= len(tokens) <= 4:
        return False
    particles = {"de", "del", "den", "der", "di", "da", "do", "du", "van", "von",
                 "la", "le", "ter", "ten", "bin", "al", "el", "y"}
    for token in tokens:
        bare = token.strip(".,;:-")
        if not bare:
            return False
        if bare[:1].isupper():
            continue
        if bare.casefold() in particles:
            continue
        if re.fullmatch(r"[A-Z]\.?", bare):
            continue
        return False
    return True


def _split_title_authors(block_text: str) -> tuple[str, list[Author], Author | None]:
    """Split a paper block into ``(title, authors, discussant)``.

    The block prints the title first (lines without a parenthesised institution tail),
    then one or more author records that end in ``(Institution)`` (and may wrap), and
    optionally a ``Discussant: Name (Inst)`` line. The title/authors boundary is the
    first line whose text ends in ``)`` (an institution tail); everything before it is
    the title.
    """
    raw_lines = [_clean(v) for v in block_text.splitlines()]
    lines = [line for line in raw_lines if line]
    title_lines: list[str] = []
    author_text_parts: list[str] = []
    discussant: Author | None = None
    in_authors = False
    for line in lines:
        low = line.casefold()
        if low.startswith("discussant"):
            text = line.split(":", 1)[1] if ":" in line else line[10:]
            parsed = _authors(text)
            if parsed:
                discussant = parsed[0]
                discussant.is_presenter = False
            continue
        if not in_authors:
            # The author region begins at the first line whose leading ``(`` prefix is a
            # person name (``Dongxu Li (Stevens …)``); titles do not start that way. Once
            # in the author region it stays, because author records wrap onto later lines
            # whose text may not itself end in an institution tail.
            head = line.split("(", 1)[0]
            if "(" in line and _looks_like_name(head):
                in_authors = True
            else:
                title_lines.append(line)
                continue
        author_text_parts.append(line)
    title = _clean(" ".join(title_lines))
    authors = _authors(" ".join(author_text_parts))
    return title, authors, discussant


def _paper(conf: dict, title: str, authors: list[Author],
           start: str | None = None, end: str | None = None,
           discussant: Author | None = None) -> Paper:
    cleaned = _clean(title)
    return Paper(
        title=cleaned,
        paper_id=_stable_id("paper", conf["conference_id"], cleaned.casefold()),
        authors=authors,
        start=start,
        end=end,
        discussant=discussant,
    )


def _session(conf: dict, title: str, day: str | None, order: int) -> Session:
    return Session(
        session_id=_stable_id("session", conf["conference_id"], str(order)),
        title=_clean(title),
        day=day,
    )


def _chair(text: str) -> Author | None:
    text = _clean(text)
    match = re.match(r"^(.*?)\s*\(([^()]*)\)", text)
    if match and match.group(1):
        return Author(
            name=_clean(match.group(1)),
            institutions=[_clean(match.group(2))],
            is_presenter=True,
            raw=text,
        )
    if text:
        return Author(name=text, is_presenter=True, raw=text)
    return None


def _parse_parallel_page(conf: dict, page, day: str, sessions: list[Session]) -> None:
    """Parse one parallel-session page into per-area sessions using text blocks."""
    words = page.get_text("words")
    area_headers: list[tuple[float, str, str]] = []  # (x_left, code, title-fragment)
    area_title: dict[str, list[str]] = {}
    for x0, y0, _x1, _y1, token, *_ in words:
        match = _AREA.match(token)
        if match:
            code = f"{match.group(1)}{match.group(2)}"
            area_headers.append((x0, code, match.group(3)))
            area_title.setdefault(code, [match.group(3)])
    if not area_headers:
        return
    area_headers.sort(key=lambda item: item[0])
    anchors = [(x, code) for x, code, _ in area_headers]
    anchor_xs = [x for x, _ in anchors]

    def column_for(x0: float) -> str:
        return min(anchors, key=lambda a: abs(x0 - a[0]))[1]

    # Assemble the area titles (header fragments + wrapped lines in the same column).
    area_rect: dict[str, dict] = {}
    for x, code, _ in area_headers:
        left = x - 6
        right = min(
            [ax for ax in anchor_xs if ax > x] + [page.rect.width], default=page.rect.width
        )
        area_rect[code] = {"left": left, "right": right, "title": [], "room": None, "chair": None}

    # Order blocks: time markers, area header blocks and paper blocks.
    blocks = page.get_text("blocks")
    time_markers: list[tuple[float, float, str, str | None, str | None]] = []
    paper_blocks: list[tuple[float, float, str]] = []
    header_blocks: list[tuple[float, float, str]] = []
    for x0, y0, x1, y1, text, _bn, _bt in blocks:
        first = _clean(text.splitlines()[0]) if text.strip() else ""
        if not first or any(first.startswith(n) for n in _NOISE):
            continue
        if first.casefold().startswith(("poster session", "plenary")):
            continue
        low = first.casefold()
        if first == "Area" and any(_AREA.match(_clean(v)) for v in text.splitlines()):
            header_blocks.append((y0, x0, text))
            continue
        if (
            low.startswith(("plenary", "time", "event", "parallel session"))
            or first == "Area"
            or _PARALLEL.search(first)
        ):
            if _AREA.match(first):
                header_blocks.append((y0, x0, text))
            continue
        rng = _RANGE.match(first)
        if rng and (len(_clean(text)) <= 24 or _PARALLEL.search(text)):
            start, end = _range(first)
            time_markers.append((y0, x0, text, start, end))
            continue
        if rng and len(_clean(text)) <= 40 and not any(
            _clean(v).endswith(")") and ";" in v for v in text.splitlines()
        ):
            # A combined time + session-header block (e.g. "11.10-13.15\nParallel session (A)").
            start, end = _range(first)
            time_markers.append((y0, x0, text, start, end))
            continue
        if _AREA.match(first):
            header_blocks.append((y0, x0, text))
            continue
        # A paper block prints a title followed by author records ending in ")".
        if "(Room" in text or "Room " in text:
            header_blocks.append((y0, x0, text))
            continue
        if any(_clean(v).endswith(")") and "(" in v for v in text.splitlines()):
            paper_blocks.append((y0, x0, text))

    # Area titles from header blocks: gather every header line in a column that sits
    # above the column's first paper block, skipping room/chair fragments.
    first_paper_y: dict[str, float] = {}
    for y0, x0, _text in paper_blocks:
        code = column_for(x0)
        if code not in first_paper_y or y0 < first_paper_y[code]:
            first_paper_y[code] = y0
    for y0, x0, text in sorted(header_blocks, key=lambda item: (item[0], item[1])):
        code = column_for(x0)
        has_area_code = any(_AREA.match(_clean(v)) for v in text.splitlines())
        if not has_area_code and code in first_paper_y and y0 > first_paper_y[code]:
            continue
        for raw in text.splitlines():
            line = _clean(raw)
            if not line or line == "Area" or line.startswith("("):
                continue
            match = _AREA.match(line)
            if match:
                if match.group(3):
                    area_rect[code]["title"].append(match.group(3))
                continue
            area_rect[code]["title"].append(line)

    # Chair row: a block whose first line is "Chair(s): ..." spans all columns; the
    # per-column chairs are assigned from word positions by ``_assign_chairs``.
    _assign_chairs(page, area_rect, column_for)

    # Paper block -> session.
    session_by_area: dict[str, Session] = {}
    for code in [c for _, c in anchors]:
        title = _clean(" ".join(area_rect[code]["title"])) or code
        session = _session(conf, title, day, len(sessions) + 1)
        session.chair = area_rect[code]["chair"]
        session.room = area_rect[code]["room"]
        session_by_area[code] = session

    # Rooms from the "(Room ...)" fragments.
    for code, rect in area_rect.items():
        for line in rect.get("room_lines", []):
            if "Room" in line:
                session_by_area[code].room = _clean(line.strip("()"))

    for y0, x0, text in sorted(paper_blocks, key=lambda item: (item[1], item[0])):
        code = column_for(x0)
        session = session_by_area.get(code)
        if session is None:
            continue
        title, authors, discussant = _split_title_authors(text)
        if not title or not authors:
            continue
        start, end = _nearest_time(time_markers, x0, y0)
        session.papers.append(_paper(conf, title, authors, start, end, discussant))

    for code in [c for _, c in anchors]:
        session = session_by_area[code]
        if session.papers:
            sessions.append(session)


def _assign_chairs(page, area_rect: dict, column_for) -> None:
    """Assign each column's chair from the shared ``Chair(s):`` row using word x-positions.

    The chair row prints one label per column on the same baseline. Words are grouped by
    y; on a row that contains chair labels, each label plus the following name tokens (up
    to the next chair label) are assigned to the column of the label's x-position.
    """
    words = page.get_text("words")
    for x0, y0, _x1, _y1, token, *_ in words:
        if token.startswith("(Room") or token == "(Room":
            code = column_for(x0)
            area_rect[code].setdefault("room_lines", [])

    labels = ("Chairman:", "Chair:", "Chairmen:", "Chairs:", "Chairwoman:")
    rows: dict[int, list[tuple[float, str]]] = {}
    for x0, y0, _x1, _y1, token, *_ in words:
        rows.setdefault(round(y0), []).append((x0, token))
    for cells in rows.values():
        cells.sort()
        starts = [i for i, (_x, tok) in enumerate(cells) if tok in labels]
        if not starts:
            continue
        for pos, start in enumerate(starts):
            end = starts[pos + 1] if pos + 1 < len(starts) else len(cells)
            label_x, _label = cells[start]
            code = column_for(label_x)
            name = _clean(" ".join(tok for _x, tok in cells[start + 1:end]))
            if not name or area_rect[code]["chair"] is not None:
                continue
            parsed = _chair(name)
            if parsed is not None:
                area_rect[code]["chair"] = parsed


def _nearest_time(time_markers, x0: float, y0: float,
                  max_dx: float = 60.0) -> tuple[str | None, str | None]:
    best = None
    for ty0, tx0, _text, start, end in time_markers:
        if ty0 > y0 + 2:
            continue
        if abs(tx0 - x0) > max_dx and tx0 > x0 and tx0 > 30:
            # time markers sit left of the first column; allow the leftmost column.
            continue
        if best is None or ty0 > best[0]:
            best = (ty0, start, end)
    if best is None:
        return None, None
    return best[1], best[2]


_TALK_PREFIX = re.compile(
    r"^(?:Opening Speech|Opening remarks|Keynote speakers?|Keynote Address|"
    r"Founder[’']s Talk)\b",
    re.IGNORECASE,
)


def _parse_plenary_page(conf: dict, lines: list[str], day: str,
                        sessions: list[Session]) -> None:
    """Parse plenary/keynote lines into sessions of talks (skip ceremony rows).

    A parallel table may sit in the middle of a plenary page; talks with an
    explicit prefix (``Keynote Speaker``, ``Founder's Talk``...) that appear
    after the table still belong to the day's plenary session.
    """
    current: Session | None = None

    def plenary_for_day() -> Session:
        nonlocal current
        if current is None:
            for existing in reversed(sessions):
                if existing.date == day and existing.session_title.lower().startswith(
                    "plenary"
                ):
                    current = existing
                    return current
            current = _session(conf, f"Plenary {day}", day, len(sessions) + 1)
            sessions.append(current)
        return current

    for line in lines:
        if _PARALLEL.search(line) or line == "Area":
            current = None
            continue
        plenary = _PLENARY.match(line)
        if plenary:
            title = line.split("(")[0].strip() if "(" in line else line
            current = _session(conf, _clean(title), day, len(sessions) + 1)
            chair = re.search(r"Chair(?:man|men)?\s*:\s*(.+)$", line)
            if chair:
                current.chair = _chair(chair.group(1))
            sessions.append(current)
            continue
        if line.casefold() in {"keynote speakers", "keynote speaker"}:
            continue
        target = current
        if target is None and _TALK_PREFIX.match(line):
            target = plenary_for_day()
        if target is None:
            continue
        body = line
        rng = _RANGE.match(line)
        start = end = None
        if rng:
            start, end = _range(line)
            body = _clean(line[rng.end():])
        low = body.casefold()
        if low.startswith("discussant"):
            text = body.split(":", 1)[1] if ":" in body else body[10:]
            parsed = _authors(text)
            if parsed and target.papers:
                parsed[0].is_presenter = False
                target.papers[-1].discussant = parsed[0]
            continue
        if low.startswith((
            "opening remarks", "greetings", "q&a", "q & a", "registration",
            "coffee", "lunch", "welcome", "closing remarks", "concluding",
            "meet the editors", "moderator",
        )):
            continue
        if rng:
            if body:
                _consume_talk(body, target, conf, start, end)
            continue
        if "“" in line or "”" in line or " – " in line or " - " in line:
            _consume_talk(line, target, conf, None, None)
    # Drop a plenary session that produced no talks (e.g. "Meet the Editors" only).
    sessions[:] = [s for s in sessions if s.papers]


def _consume_talk(text: str, session: Session, conf: dict,
                  start: str | None, end: str | None) -> None:
    """Parse ``Speaker (Inst) - “Title”`` or ``Keynote: Name (Inst) – “Title”``."""
    text = _clean(text)
    quote = re.search(r"[“\"]([^”\"]+)[”\"]", text)
    title = ""
    head = text
    if quote:
        title = _clean(quote.group(1))
        head = _clean(text[: quote.start()])
    head = re.sub(
        r"^(?:Keynote speakers?|Opening Speech|Opening remarks|Opening Remarks|"
        r"Founder[’']s Talk|Keynote Address|Panel Discussion)\s*[:\-–]\s*",
        "", head,
    )
    head = re.sub(r"\s*[:\-–]\s*$", "", head).strip()
    authors = _authors(head)
    if not title:
        parts = re.split(r"\s+[–-]\s+", text, maxsplit=1)
        if len(parts) == 2:
            maybe_title = _clean(parts[1])
            if maybe_title and "(" not in maybe_title:
                title = maybe_title
                authors = _authors(parts[0]) or authors
    if not title:
        return
    if not authors:
        return
    session.papers.append(_paper(conf, title, authors, start, end))


def _split_poster(text: str) -> tuple[str, list[Author]] | None:
    """Split ``Title - Name (Inst); Name (Inst)`` where the title may contain ':' and '-'."""
    for sep in re.finditer(r"\s+[–-]\s+", text):
        tail = text[sep.end():]
        name = r"[A-ZÀ-Ý][\w.'’\-]+(?:\s+[A-ZÀ-Ý][\w.'’\-]*\.?)+"
        if re.match(name + r"\s*\(", tail):
            title = _clean(text[: sep.start()])
            authors = _authors(tail)
            if title and authors:
                return title, authors
    return None


def _parse_posters(conf: dict, lines: list[str], day: str,
                   sessions: list[Session]) -> None:
    papers: list[Paper] = []
    active = False
    buffer: list[str] = []

    def flush() -> None:
        if not buffer:
            return
        joined = _clean(" ".join(buffer))
        buffer.clear()
        split = _split_poster(joined)
        if split:
            papers.append(_paper(conf, split[0], split[1]))

    for line in lines:
        if line.casefold().startswith("poster session"):
            flush()
            active = True
            continue
        if not active:
            continue
        if re.match(r"^\d{1,2}[.:]\d{2}", line):
            flush()
            active = False
            continue
        buffer.append(line)
        if line.rstrip().endswith(")"):
            flush()
    flush()
    if papers:
        session = _session(conf, "Poster Session", day, len(sessions) + 1)
        session.papers = papers
        sessions.append(session)


def _text_lines(page) -> list[str]:
    lines: list[str] = []
    for raw in page.get_text().splitlines():
        line = _clean(raw)
        if not line:
            continue
        if any(line.startswith(noise) for noise in _NOISE):
            continue
        if line.startswith("June ") and "Timing:" in line:
            continue
        if line in ("Time", "Event"):
            continue
        lines.append(line)
    return lines


def parse_pdf(path: Path, conf: dict) -> list[Session]:
    document = pymupdf.open(path)
    sessions: list[Session] = []
    for page in document:
        page_text = page.get_text()
        day = _day(page_text, conf) or conf["start_date"]
        lines = _text_lines(page)
        # Plenary/keynote talks (the head region of a page, before any parallel table).
        _parse_plenary_page(conf, lines, day, sessions)
        if _PARALLEL.search(page_text):
            _parse_parallel_page(conf, page, day, sessions)
        _parse_posters(conf, lines, day, sessions)
    return sessions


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
    summary["validation_errors"] = errors
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract the IRMC 2026 programme PDF")
    parser.add_argument("--edition", required=True, choices=sorted(CONFERENCES))
    parser.add_argument("--raw-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    summary = run(args.raw_dir, args.output_dir, args.published, CONFERENCES[args.edition])
    print(json.dumps(summary, indent=2, default=list))
    if args.strict and summary["validation_errors"]:
        return 1
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

"""Oligo Workshop programme PDF extractor (offline).

The programme PDF has three parts that matter here:

* pages with a "Parallel Sessions" grid (one page per half-day): three columns
  (Conference Room / Pia O2 / Pia P2), each holding ``Session NX: <name>``, a
  ``Chair:`` line and papers written as ``Presenter (Institution): Title`` followed by
  ``Discussant: Name``. Row times (``09:00``) sit in a left margin.
* a participant list (Name / Affiliation / Email triplets) giving an institution for
  every participant. It is used only for discussant and chair institutions.
* an abstract book whose presenter lines repeat the grid. It is used as a cross-check
  (paper count and title agreement), not as a source of new papers.

Keynote lectures are not contributed papers and are not extracted.

Columns are split by word x-position, not by text order, because PyMuPDF interleaves
the three columns when it returns plain text.

Offline parse; reuses the shared CEPR model and ``build`` envelope.
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from datetime import UTC, datetime
from pathlib import Path

import pymupdf

from extract.cepr import Author, Paper, Session, _clean, _stable_id, validate_sessions
from extract.cepr import build as _shared_build

EXTRACTOR = "extract.oligo_pdf"
EXTRACTOR_VERSION = "0.1.0"

PDF_URL_2026 = (
    "https://oligoworkshop2026.ec.unipi.it/wp-content/uploads/2026/06/"
    "Oligo_2026_Final_Program-4.pdf"
)

CONFERENCES: dict[str, dict] = {
    "oligo-2026": {
        "conference_id": "oligo-2026",
        "name": "Oligo Workshop",
        "short_name": "OLIGO",
        "year": 2026,
        "start_date": "2026-06-10",
        "end_date": "2026-06-12",
        "location": "Pisa, Italy",
        "source_url": PDF_URL_2026,
        "program_type": "oligo_programme_pdf",
        "folder": "oligo2026",
    },
}

# Column x-bands (PDF points, page width 842). The time margin sits left of 115.
TIME_MAX_X = 115.0
COLUMNS = (
    ("Conference Room", 115.0, 340.0),
    ("Pia O2", 340.0, 567.0),
    ("Pia P2", 567.0, 900.0),
)

_TIME_RE = re.compile(r"^\d{2}:\d{2}$")
_DAY_RE = re.compile(r"(Monday|Tuesday|Wednesday|Thursday|Friday), (January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (\d{4})")
_SESSION_RE = re.compile(r"^Session (\w+): (.+)$")
_PRESENTER_START_RE = re.compile(r"^[^():;]{3,80}\(")
# Lines that end a title or discussant entry: section breaks, not paper text.
_STOP_PREFIXES = (
    "Keynote", "Coffee", "Lunch", "Registration", "Adjourn",
    "Group photo", "Conference Group", "Welcome cocktail", "Guided tour",
    "Conference dinner", "Luggage", "Parallel Sessions", "Time", "Conference Room",
    "Pia O2", "Pia P2", "–", "-",
)
# A short break sits inside a session block (11:35-11:40), so it skips a line rather
# than ending the session.
_SKIP_EXACT = {"–", "-", "Time", "Conference Room", "Pia O2", "Pia P2", "Parallel Sessions", "Short break"}


def _archived_pdf(raw_dir: Path, source_url: str | None = None) -> Path:
    """Return the archived programme PDF (matched by source URL when given)."""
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
    raise SystemExit(f"no archived programme PDF in {raw_dir}")


def _fold(text: str) -> str:
    """Accent- and case-insensitive key for matching person names."""
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", stripped).strip().casefold()


def _display_name(name: str) -> str:
    """Turn the participant-list form ``Last, First`` into ``First Last``."""
    if "," in name:
        last, first = (part.strip() for part in name.split(",", 1))
        return f"{first} {last}"
    return name.strip()


def _line_groups(words: list[tuple]) -> list[tuple[float, str]]:
    """Group words into text lines by baseline, left to right, sorted by y."""
    rows: dict[float, list[tuple[float, str]]] = {}
    for x0, y0, _x1, _y1, text, *_rest in words:
        key = round(y0)
        for existing in rows:
            if abs(existing - y0) <= 2.5:
                key = existing
                break
        rows.setdefault(key, []).append((x0, text))
    lines = []
    for y, items in sorted(rows.items()):
        text = _clean(" ".join(word for _x, word in sorted(items)))
        if text:
            lines.append((y, text))
    return lines


def _page_day(page_text: str) -> str | None:
    match = _DAY_RE.search(page_text)
    if not match:
        return None
    return datetime.strptime(
        f"{match.group(2)} {match.group(3)} {match.group(4)}", "%B %d %Y"
    ).date().isoformat()


def _parse_person_block(text: str) -> tuple[str, str | None]:
    """Parse ``Name (Institution)`` where the institution is the outermost bracket."""
    text = _clean(text)
    if "(" not in text or not text.endswith(")"):
        return text, None
    depth = 0
    start = None
    for index in range(len(text) - 1, -1, -1):
        if text[index] == ")":
            depth += 1
        elif text[index] == "(":
            depth -= 1
            if depth == 0:
                start = index
                break
    if start is None:
        return text, None
    return _clean(text[:start]), _clean(text[start + 1 : -1]) or None


def read_participants(page_texts: list[str]) -> dict[str, str]:
    """Map folded ``First Last`` names to their institution from the participant list.

    Each entry is ``Last, First`` / affiliation (one line) / email. A name is kept only
    when its affiliation line is unambiguous (the line before the affiliation is a
    ``Last, First`` name); anything doubtful is left out rather than guessed.
    """
    mapping: dict[str, str] = {}
    lines: list[str] = []
    for text in page_texts:
        lines.extend(line.strip() for line in text.splitlines() if line.strip())
    for index, line in enumerate(lines):
        if "@" not in line or index < 2:
            continue
        affiliation = lines[index - 1]
        name = lines[index - 2]
        if name in {"Name", "Affiliation", "Email"} or affiliation in {"Name", "Affiliation"}:
            continue
        if "," not in name or "@" in name or len(name.split()) > 6:
            continue
        key = _fold(_display_name(name))
        if key in mapping and mapping[key] != affiliation:
            mapping.pop(key)  # two different affiliations: ambiguous, drop
            continue
        mapping[key] = affiliation
    return mapping


def _grid_pages(doc) -> list[tuple[int, str, str]]:
    """Return ``(page_index, day, text)`` for grid pages in document order."""
    pages = []
    for index, page in enumerate(doc):
        text = page.get_text()
        if "Parallel Sessions" in text and "Session " in text:
            day = _page_day(text)
            if day:
                pages.append((index, day, text))
    return pages


def _time_labels(words: list[tuple]) -> list[tuple[float, str]]:
    labels = [
        (y0, text)
        for x0, y0, _x1, _y1, text, *_rest in words
        if x0 < TIME_MAX_X and _TIME_RE.match(text)
    ]
    return sorted(labels)


def _column_of(x0: float) -> str | None:
    for name, low, high in COLUMNS:
        if low <= x0 < high:
            return name
    return None


def _time_at(labels: list[tuple[float, str]], y: float) -> str | None:
    current = None
    for label_y, label in labels:
        if label_y <= y + 1:
            current = label
        else:
            break
    return current


class _ColumnState:
    """Reads one column's lines in order and assembles sessions and papers."""

    def __init__(self, room: str, day: str, labels: list[tuple[float, str]]):
        self.room = room
        self.day = day
        self.labels = labels
        self.sessions: list[dict] = []
        self.session: dict | None = None
        self.paper: dict | None = None
        self.mode: str | None = None  # "title" | "discussant" | None (idle)

    def _close_paper(self) -> None:
        if self.paper is not None and self.session is not None:
            self.session["papers"].append(self.paper)
        self.paper = None
        self.mode = None

    def _close_session(self) -> None:
        self._close_paper()
        self.session = None

    def feed(self, y: float, text: str, lines: list[tuple[float, str]], index: int) -> int:
        """Consume ``lines[index]`` (already at ``index``). Return the next index."""
        if text in _SKIP_EXACT:
            return index + 1
        if text.startswith(_STOP_PREFIXES):
            self._close_session()
            return index + 1
        match = _SESSION_RE.match(text)
        if match:
            self._close_session()
            self.session = {
                "code": match.group(1),
                "name": _clean(match.group(2)),
                "room": self.room,
                "day": self.day,
                "chair": None,
                "papers": [],
            }
            self.sessions.append(self.session)
            return index + 1
        if text.startswith("Chair:"):
            if self.session is not None:
                self.session["chair"] = _clean(text.split(":", 1)[1])
            return index + 1
        if text.startswith("Discussant:"):
            if self.paper is None:
                return index + 1
            rest = _clean(text.split(":", 1)[1])
            if rest in {"", "---", "–"} and index + 1 < len(lines):
                # Name on the next line, unless the next line is a new entry.
                nxt = lines[index + 1][1]
                if not _PRESENTER_START_RE.match(nxt) and not nxt.startswith(
                    ("Session ", "Discussant:", "Chair:") + _STOP_PREFIXES
                ) and not _TIME_RE.match(nxt):
                    rest = nxt
                    index += 1
            self.paper["discussant"] = None if rest in {"", "---", "–"} else rest
            self.mode = None
            return index + 1
        if self.session is None:
            return index + 1
        if self.mode != "title" and _PRESENTER_START_RE.match(text):
            return self._start_paper(y, text, lines, index)
        if self.mode == "title" and _PRESENTER_START_RE.match(text) and ":" not in text.split("(")[0]:
            # A line that opens a new entry even though the previous paper has no
            # discussant line (a missing or merged discussant); close and start anew.
            self._close_paper()
            return self._start_paper(y, text, lines, index)
        if self.mode == "title" and self.paper is not None:
            self.paper["title"] = _clean(f"{self.paper['title']} {text}")
            return index + 1
        return index + 1

    def _start_paper(self, y: float, text: str, lines: list[tuple[float, str]], index: int) -> int:
        self._close_paper()
        joined = text
        cursor = index
        while joined.count("(") > joined.count(")") and cursor + 1 < len(lines):
            nxt = lines[cursor + 1][1]
            if nxt.startswith(("Discussant:", "Session ", "Chair:") + _STOP_PREFIXES):
                break
            cursor += 1
            joined = _clean(f"{joined} {nxt}")
        open_index = joined.index("(")
        depth = 0
        close_index = None
        for pos in range(open_index, len(joined)):
            if joined[pos] == "(":
                depth += 1
            elif joined[pos] == ")":
                depth -= 1
                if depth == 0:
                    close_index = pos
                    break
        if close_index is None:
            # Unbalanced even after joining: keep the name, leave affiliation empty.
            name = _clean(joined[:open_index])
            affiliation = None
            rest = ""
        else:
            name = _clean(joined[:open_index])
            affiliation = _clean(joined[open_index + 1 : close_index]) or None
            rest = _clean(joined[close_index + 1 :]).lstrip(":").strip()
        self.paper = {
            "presenter": name,
            "affiliation": affiliation,
            "title": rest,
            "discussant": None,
            "raw": joined,
            "time_y": y,
        }
        self.mode = "title"
        return cursor + 1


def parse_grid(doc, participants: dict[str, str]) -> list[Session]:
    sessions: list[Session] = []
    for page_index, day, _text in _grid_pages(doc):
        page = doc[page_index]
        words = page.get_text("words")
        labels = _time_labels(words)
        for room, low, high in COLUMNS:
            column_words = [w for w in words if low <= w[0] < high and w[0] >= TIME_MAX_X]
            lines = _line_groups(column_words)
            state = _ColumnState(room, day, labels)
            index = 0
            while index < len(lines):
                y, text = lines[index]
                index = state.feed(y, text, lines, index)
            # The column can end on a paper with no following header: close it here,
            # otherwise the last paper of every column is silently dropped.
            state._close_session()
            # Keep only sessions with at least one paper (a closing "Keynote" line can
            # leave an empty stub session behind).
            for raw_session in state.sessions:
                if not raw_session["papers"]:
                    continue
                sessions.append(_to_session(raw_session, labels, participants))
    return sessions


def _to_session(raw: dict, labels: list[tuple[float, str]], participants: dict[str, str]) -> Session:
    chair = None
    if raw["chair"]:
        chair_name = raw["chair"]
        chair = Author(
            name=chair_name,
            institutions=_institutions_for(chair_name, participants),
            is_presenter=False,
            raw=f"Chair: {chair_name}",
        )
    session_title = f"Session {raw['code']}: {raw['name']}"
    papers: list[Paper] = []
    for entry in raw["papers"]:
        author = Author(
            name=entry["presenter"],
            institutions=[entry["affiliation"]] if entry["affiliation"] else [],
            is_presenter=True,
            raw=entry["raw"],
        )
        discussant = None
        if entry["discussant"]:
            discussant = Author(
                name=entry["discussant"],
                institutions=_institutions_for(entry["discussant"], participants),
                is_presenter=False,
                raw=f"Discussant: {entry['discussant']}",
            )
        papers.append(
            Paper(
                title=entry["title"].replace("\u037e", ";"),
                paper_id=_stable_id(
                    "paper", "oligo-2026", entry["title"].casefold(),
                    entry["presenter"].casefold(),
                ),
                authors=[author],
                start=_time_at(labels, entry["time_y"]),
                discussant=discussant,
            )
        )
    return Session(
        session_id=_stable_id("session", "oligo-2026", session_title, raw["room"]),
        title=session_title,
        day=raw["day"],
        room=raw["room"],
        chair=chair,
        papers=papers,
    )


def _institutions_for(name: str, participants: dict[str, str]) -> list[str]:
    institution = participants.get(_fold(name))
    return [institution] if institution else []


def parse_pdf(path: Path, conf: dict) -> list[Session]:
    doc = pymupdf.open(path)
    try:
        participant_pages = [page.get_text() for page in doc if "List of Participants" in page.get_text()]
        participants = read_participants(participant_pages)
        sessions = parse_grid(doc, participants)
    finally:
        doc.close()
    return sessions


def cross_check_abstract_book(path: Path, sessions: list[Session]) -> dict:
    """Compare grid papers with the abstract book's presenter lines (no data change)."""
    doc = pymupdf.open(path)
    try:
        abstract_titles: list[str] = []
        for page in doc:
            for line in page.get_text().splitlines():
                if line.startswith("Presenter:"):
                    abstract_titles.append(_clean(line.split(":", 1)[1]))
    finally:
        doc.close()
    grid_presenters = sorted(
        _fold(paper.authors[0].name) for session in sessions for paper in session.papers
    )
    book_presenters = sorted(_fold(name) for name in abstract_titles)
    return {
        "abstract_presenter_lines": len(abstract_titles),
        "grid_papers": sum(len(s.papers) for s in sessions),
        "presenter_names_match": grid_presenters == book_presenters,
    }


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, list(sessions))
    # The programme gives only a start time per paper (25-minute slots), so drop the
    # shared builder's " - None" end placeholder rather than publish an invented end.
    for session in data["sessions"]:
        for paper in session["papers"]:
            if paper.get("time") and paper["time"].endswith(" - None"):
                paper["time"] = paper["time"][: -len(" - None")]
    pipeline = data["scrape_metadata"]["pipeline"]
    pipeline["extractor"] = EXTRACTOR
    pipeline["extractor_version"] = EXTRACTOR_VERSION
    return data


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict) -> dict:
    pdf = _archived_pdf(raw_dir, conf["source_url"])
    sessions = parse_pdf(pdf, conf)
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
    summary["papers"] = sum(len(s.papers) for s in sessions)
    summary["sessions"] = len(sessions)
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract the Oligo Workshop programme PDF")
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

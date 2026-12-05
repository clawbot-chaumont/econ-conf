"""German Finance Association (DGF) annual-meeting programme extractor (GFA 2026).

The DGF programme is a single-column PDF. From the "programme" pages onward each
session block reads::

    Date: Friday, 25/Sept/2026
    8:00am - 4:00pm Registration Friday
    ...
    9:00am - 10:30am
    A1: Anomalies
    Location: HHU - Room ...
    Session Chair: Baris Ince

    9:00am - 9:30am
    Persistent Mispricing and the Beta Anomaly
    Baris Ince, Christian Schlag
    Goethe University Frankfurt, Germany
    Discussant: Jonas Wortmann (University of Münster)
    <abstract ...>
    Ince-Persistent Mispricing and the Beta Anomaly-135.pdf

Authors carry affiliation superscripts (``Beckmeyer1``) resolved against a numbered
legend (``1: University of Münster; 2: ...``). The programme does not mark a
presenter, so the first author is treated as the presenter (same fallback as the
CEPR Paris PDF path). Offline parse; reuses the shared CEPR model and ``build``.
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
from extract.cepr import (
    build as _shared_build,
)

EXTRACTOR = "extract.dgf_pdf"
EXTRACTOR_VERSION = "0.1.0"

CONFERENCE = {
    "conference_id": "gfa-2026",
    "name": "German Finance Association (DGF) Annual Meeting",
    "short_name": "GFA",
    "year": 2026,
    "start_date": "2026-09-24",
    "end_date": "2026-09-26",
    "location": "Duesseldorf, Germany",
    "source_url": (
        "https://www.whu.edu/fileadmin/CONTENT/whu.edu/2_Faculty___Research/"
        "2.6_Finance___Accounting_Group/2.6.4_Chair_of_Empirical_Capital_Market_Research/"
        "Program__DGF_Dusseldorf_Final.pdf"
    ),
    "program_type": "dgf_pdf",
}

_MONTHS = {
    m: i
    for i, m in enumerate(
        ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
        start=1,
    )
}
_MONTHS["sept"] = 9
_DATE_RE = re.compile(r"Date:\s*\w+,\s*(\d{1,2})/(\w{3,4})/(\d{4})")
_SESSION_RE = re.compile(r"^([A-E]\d+):\s*(.+)$")
_SLOT_RE = re.compile(
    r"^(\d{1,2}:\d{2}(?:am|pm)?)\s*-\s*(\d{1,2}:\d{2}(?:am|pm)?)\b", re.IGNORECASE
)
_CHAIR_RE = re.compile(r"^Session Chair:\s*(.+)$", re.IGNORECASE)
_LOCATION_RE = re.compile(r"^Location:", re.IGNORECASE)
_NON_PAPER_RE = re.compile(
    r"^(Coffee Break|Lunch|Breakfast|Registration|Welcome|General Assembly|Social Event)\b",
    re.IGNORECASE,
)
_DISCUSSANT_RE = re.compile(r"^Discussant:\s*(.+)$", re.IGNORECASE)
_PDF_RE = re.compile(r"^.+\.pdf\s*$", re.IGNORECASE)
_LEGEND_RE = re.compile(r"((?:^|\s)\d+:\s*[^;]+(?:;|$))")
_SUPERSCRIPT_RE = re.compile(r"(?<=[A-Za-z])[\d,]+")

#: The programme proper starts on this page (1-indexed); earlier pages are front matter.
PROGRAMME_START_PAGE = 19


def _page_lines(path: Path) -> list[str]:
    doc = pymupdf.open(path)
    lines: list[str] = []
    for index in range(PROGRAMME_START_PAGE - 1, doc.page_count):
        for raw in doc[index].get_text().splitlines():
            text = _clean(raw)
            if re.fullmatch(r"\d{1,3}", text):  # bare page number
                continue
            lines.append(text)
    return lines


def _day(lines: list[str]) -> str | None:
    for line in lines:
        match = _DATE_RE.search(line)
        if match:
            day, month_name, year = match.groups()
            month = _MONTHS.get(month_name.lower())
            if month:
                return f"{int(year):04d}-{month:02d}-{int(day):02d}"
    return None


def _affiliation_legend(line: str) -> dict[str, str]:
    legend: dict[str, str] = {}
    # Keys are numbered ``k:`` entries; a value may itself be free text on the same
    # or a following line (joined by the caller), so split on ``;`` boundaries only
    # where a new ``N:`` key begins.
    for match in re.finditer(r"(?:^|;\s*)(\d+):\s*(.*?)(?=;\s*\d+:|$)", line):
        ident, value = match.group(1), _clean(match.group(2))
        if value:
            legend[ident] = value
    return legend


def _parse_authors(line: str, legend: dict[str, str]) -> list[Author]:
    authors: list[Author] = []
    # Split on commas that are NOT followed by a bare superscript id, so
    # ``Timo Wiedemann1,3`` stays one author while ``A B1, C D2`` splits.
    for chunk in re.split(r",(?=\s*[A-Za-z])", line):
        chunk = _clean(chunk)
        if not chunk:
            continue
        marks = re.findall(r"(?<=[A-Za-z])(\d+(?:,\d+)*)", chunk)
        name = _clean(_SUPERSCRIPT_RE.sub("", chunk)).rstrip(",;").strip()
        institutions: list[str] = []
        if marks and legend:
            ids = [m for group in marks for m in group.split(",")]
            for ident in ids:
                inst = legend.get(ident)
                if inst and inst not in institutions:
                    institutions.append(inst)
        if not name or re.fullmatch(r"[\d,\s]+", name):
            continue
        authors.append(Author(name=name, institutions=institutions, raw=chunk))
    if authors and not any(a.is_presenter for a in authors):
        authors[0].is_presenter = True
    return authors


def _parse_discussant(line: str) -> Author | None:
    text = _clean(line)
    match = re.match(r"^(.*?)\s*\(([^)]*)\)\s*$", text)
    if match:
        return Author(name=_clean(match.group(1)), institutions=[_clean(match.group(2))])
    return Author(name=text) if text else None


def _join_wrapped(lines: list[str]) -> str:
    """Join wrapped PDF lines, repairing soft hyphens at line breaks."""
    out = ""
    for line in lines:
        line = _clean(line)
        if not line:
            continue
        if out.endswith("-"):
            out = out[:-1] + line
        elif out:
            out = out + " " + line
        else:
            out = line
    return _clean(out)


def _looks_like_names(line: str) -> bool:
    text = _clean(line)
    if not text or _AFFILIATION_HINT.search(text):
        return False
    parts = [p.strip() for p in re.split(r",(?=\s*[A-Z])", text) if p.strip()]
    if not parts:
        return False
    for part in parts:
        words = part.rstrip("-,;").split()
        if not 1 <= len(words) <= 5:
            return False
        for word in words:
            # names are Capitalized; reject lowercase function words (title glue)
            if not (word[:1].isupper() or word[:1] in "(-"):
                return False
    return True


_AFFILIATION_HINT = re.compile(
    r"(Univers|Institut|School|College|Faculty|Department|Bank|Board|Center|Centre|"
    r"Germany|Deutschland|United Kingdom|Netherlands|Switzerland|Austria|Singapore|"
    r"USA|U\.S\.|Europe|NBER|CEPR|ESMT|Fed\b)",
    re.IGNORECASE,
)


def _strip_label(title: str) -> str:
    label = _NON_PAPER_RE.match(title)
    if label and label.group(0).casefold() != title.casefold():
        stripped = title[label.end() :].lstrip("-–—: ").strip()
        if stripped:
            return stripped
    return title


def _parse_paper_block(
    block: list[str], slot_start: str, day: str | None, conf: dict, inline_title: str = ""
) -> Paper | None:
    block = [line for line in block if line and not _LOCATION_RE.match(line)]
    if inline_title:
        if _NON_PAPER_RE.match(inline_title):
            return None
        if not block:
            title = inline_title
            authors: list[Author] = []
            return (
                None
                if not authors
                else Paper(
                    title=title,
                    paper_id=_stable_id("paper", conf["conference_id"], title.casefold()),
                    authors=authors,
                    start=slot_start[:5] if ":" in slot_start else None,
                )
            )
        name_idx = None
        for idx in range(len(block) - 1, -1, -1):
            if _looks_like_names(block[idx]):
                name_idx = idx
                break
        if name_idx is None:
            return None
        author_line = _join_wrapped(block[name_idx:])
        authors = _parse_authors(author_line, {})
        title = inline_title
        return Paper(
            title=title,
            paper_id=_stable_id("paper", conf["conference_id"], title.casefold()),
            authors=authors,
            start=slot_start[:5] if ":" in slot_start else None,
        )
    if not block:
        return None

    disc_idx = next((idx for idx, line in enumerate(block) if _DISCUSSANT_RE.match(line)), None)
    legend_start = next((idx for idx, line in enumerate(block) if re.match(r"^\d+:", line)), None)

    # Head = title lines + author line (+ optional bare affiliation), before the
    # legend or discussant block.
    head_end = min([idx for idx in (disc_idx, legend_start) if idx is not None], default=len(block))
    head = block[:head_end]

    legend: dict[str, str] = {}
    if legend_start is not None:
        tail_end = disc_idx if disc_idx is not None else len(block)
        legend_text = _join_wrapped(block[legend_start:tail_end])
        legend.update(_affiliation_legend(legend_text))

    if not head:
        return None

    if legend:
        author_line = head[-1]
        title_lines = head[:-1]
        authors = _parse_authors(author_line, legend)
    else:
        # No numbered legend: the author line is the last head line that looks
        # like a name list; anything after it (up to the discussant) is a bare
        # affiliation for the (single) listed author.
        name_idx = None
        for idx in range(len(head) - 1, -1, -1):
            if _looks_like_names(head[idx]):
                name_idx = idx
                break
        if name_idx is None:
            title_lines = head
            authors = []
        else:
            title_lines = head[:name_idx]
            name_end = name_idx + 1
            # absorb a wrapped surname fragment (continues on a lowercase line)
            while (
                name_end < len(head)
                and head[name_end][:1].islower()
                and not _AFFILIATION_HINT.search(head[name_end])
            ):
                name_end += 1
            author_line = _join_wrapped(head[name_idx:name_end])
            affiliation = _join_wrapped(head[name_end:])
            authors = _parse_authors(author_line, {})
            if affiliation:
                for author in authors:
                    if not author.institutions:
                        author.institutions = [affiliation]

    title = _join_wrapped(title_lines) if title_lines else _clean(author_line)
    if not title:
        return None
    if not authors:
        return None
    if _NON_PAPER_RE.fullmatch(title):
        return None
    title = _strip_label(title)

    discussant = None
    if disc_idx is not None:
        disc_match = _DISCUSSANT_RE.match(block[disc_idx])
        discussant = _parse_discussant(disc_match.group(1)) if disc_match else None

    return Paper(
        title=title,
        paper_id=_stable_id("paper", conf["conference_id"], title.casefold()),
        authors=authors,
        start=slot_start[:5] if ":" in slot_start else None,
        discussant=discussant,
    )


def parse_pdf(path: Path, conf: dict) -> list[Session]:
    lines = _page_lines(path)
    sessions: list[Session] = []
    current: Session | None = None
    day = _day(lines)
    current_day = day
    order = 0

    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]

        day_match = _DATE_RE.search(line)
        if day_match:
            parsed = _day([line])
            if parsed:
                current_day = parsed
            i += 1
            continue

        session_match = _SESSION_RE.match(line)
        if session_match and (i + 1 > 0):
            order += 1
            current = Session(
                session_id=_stable_id("session", conf["conference_id"], session_match.group(1)),
                title=_clean(session_match.group(2)),
                day=current_day,
            )
            sessions.append(current)
            i += 1
            # optional Location / Session Chair lines
            while i < n and not _SLOT_RE.match(lines[i]) and not _SESSION_RE.match(lines[i]):
                chair_match = _CHAIR_RE.match(lines[i])
                if chair_match:
                    current.chair = Author(name=_clean(chair_match.group(1)))
                if _DATE_RE.search(lines[i]) or lines[i].startswith(("Date:",)):
                    break
                if _PDF_RE.match(lines[i]):
                    break
                i += 1
                if i < n and _SESSION_RE.match(lines[i]):
                    break
            continue

        if _SLOT_RE.match(line) and current is not None:
            slot_match = _SLOT_RE.match(line)
            slot_start = _clean(slot_match.group(1))
            inline_title = _clean(line[slot_match.end() :]).lstrip("-–—: ").strip()
            # Locate the end of this paper block: the next slot / session / day marker,
            # or the filename line, whichever comes first.
            j = i + 1
            while j < n:
                nxt = lines[j]
                if _PDF_RE.match(nxt):
                    break
                if _SLOT_RE.match(nxt) or _SESSION_RE.match(nxt) or _DATE_RE.search(nxt):
                    break
                j += 1
            block = lines[i + 1 : j]
            paper = _parse_paper_block(block, slot_start, current_day, conf, inline_title)
            if paper is not None:
                current.papers.append(paper)
            i = j + 1 if j < n and _PDF_RE.match(lines[j]) else j
            continue

        i += 1

    return sessions


def _archived_pdf(raw_dir: Path) -> Path:
    candidates = sorted(raw_dir.glob("*.pdf"))
    if candidates:
        return candidates[-1]
    runs = sorted((raw_dir / "fetch-runs").glob("*.json"))
    for run in reversed(runs):
        report = json.loads(run.read_text(encoding="utf-8"))
        for page in report.get("pages", []):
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


def run(raw_dir: Path, output_dir: Path, published: Path, conf: dict = CONFERENCE) -> dict:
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract the DGF/GFA programme PDF")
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

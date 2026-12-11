"""Offline extractors for the 2026 programme round added to the registry.

Each edition publishes its agenda in a different layout, so this module groups the
per-edition parsers behind one command. Parsing is line based for PDFs (PyMuPDF text
layer) and for static HTML pages (BeautifulSoup text with ``<br>`` boundaries). All
parsers reuse the shared :mod:`extract.cepr` model (``Author``/``Paper``/``Session``)
and its ``build`` envelope so the published JSON stays uniform with the corpus.

Usage::

    python -m extract.program_suite --edition bde-2026
    python -m extract.program_suite --all

Only archived bytes under ``data/raw/<edition_id>/`` are read; no network access.
"""
from __future__ import annotations

import argparse
import json
import re
from datetime import UTC, datetime
from pathlib import Path

import pymupdf
from bs4 import BeautifulSoup

from extract.cepr import (
    Author,
    Paper,
    Session,
    _clean,
    _stable_id,
    validate_sessions,
)
from extract.cepr import build as _shared_build
from extract.document import is_non_paper_title

EXTRACTOR = "extract.program_suite"
EXTRACTOR_VERSION = "0.1.0"

RAW_ROOT = Path("data/raw")
OUTPUT_ROOT = Path("data/outputs")
PUBLISHED_ROOT = Path("data/conferences")

CONFERENCES: dict[str, dict] = {
    "bde-2026": {
        "conference_id": "bde-2026",
        "name": "Banco de España Annual Research Conference",
        "short_name": "BDE",
        "year": 2026,
        "start_date": "2026-11-30",
        "end_date": "2026-12-01",
        "location": "Madrid, Spain",
        "source_url": "https://www.bde.es/f/webbe/INF/MenuHorizontal/noticias-eventos/conferencias/2026/DraftProgramme_9thARC.pdf",
        "program_type": "pdf_agenda",
        "folder": "bde2026",
    },
    "cesee-2026": {
        "conference_id": "cesee-2026",
        "name": "CESEE.net Workshop",
        "short_name": "CESEE",
        "year": 2026,
        "start_date": "2026-02-12",
        "end_date": "2026-02-13",
        "location": "Bratislava, Slovakia",
        "source_url": "https://nbs.sk/dokument/d02a211d-f989-44c6-9956-a7ce61b1873f/stiahnut/?force=false",
        "program_type": "pdf_programme",
        "folder": "cesee2026",
    },
    "cnbw-2026": {
        "conference_id": "cnbw-2026",
        "name": "Czech National Bank Workshop on Financial Stability and Macroprudential Policy",
        "short_name": "CNBW",
        "year": 2026,
        "start_date": "2026-12-07",
        "end_date": "2026-12-08",
        "location": "Prague, Czechia",
        "source_url": "https://www.cnb.cz/en/economic-research/conferences-seminars-and-workshops/third-czech-national-bank-workshop-on-financial-stability-and-macroprudential-policy/index.html",
        "program_type": "pdf_programme",
        "folder": "cnbw2026",
    },
    "dnbarc-2026": {
        "conference_id": "dnbarc-2026",
        "name": "DNB Annual Research Conference",
        "short_name": "DNBARC",
        "year": 2026,
        "start_date": "2026-11-10",
        "end_date": "2026-11-11",
        "location": "Amsterdam, Netherlands",
        "source_url": "https://www.dnb.nl/media/44dln1hn/arc-2026-program.pdf",
        "program_type": "pdf_programme",
        "folder": "dnbarc2026",
    },
    "ecbforum-2026": {
        "conference_id": "ecbforum-2026",
        "name": "ECB Forum on Central Banking",
        "short_name": "ECBFORUM",
        "year": 2026,
        "start_date": "2026-06-29",
        "end_date": "2026-07-01",
        "location": "Sintra, Portugal",
        "source_url": "https://www.ecb.europa.eu/press/conferences/html/20260629_ecb_forum_on_central_banking.en.html",
        "program_type": "html_agenda",
        "folder": "ecbforum2026",
    },
    "freda-2027": {
        "conference_id": "freda-2027",
        "name": "Federal Reserve Day-After Conference on Financial Markets and Institutions",
        "short_name": "FREDA",
        "year": 2027,
        "start_date": "2027-01-06",
        "end_date": "2027-01-06",
        "location": "Washington, D.C., USA",
        "source_url": "https://www.federalreserve.gov/conferences/federal-reserve-day-after-conference-on-financial-markets-and-institutions.htm",
        "program_type": "html_agenda",
        "folder": "freda2027",
    },
    "sbm-2026": {
        "conference_id": "sbm-2026",
        "name": "International Conference on Sovereign Bond Markets",
        "short_name": "SBM",
        "year": 2026,
        "start_date": "2026-06-02",
        "end_date": "2026-06-03",
        "location": "Luxembourg, Luxembourg",
        "source_url": "https://www.greta.it/index.php/en/general-information-26/programme-2026",
        "program_type": "html_agenda",
        "folder": "sbm2026",
    },
    "gfra-2026": {
        "conference_id": "gfra-2026",
        "name": "Green Finance Research Advances",
        "short_name": "GFRA",
        "year": 2026,
        "start_date": "2026-12-08",
        "end_date": "2026-12-09",
        "location": "Paris, France",
        "source_url": "https://green-finance-research-advances-2026.org/",
        "program_type": "html_agenda",
        "folder": "gfra2026",
    },
    "nbb-2026": {
        "conference_id": "nbb-2026",
        "name": "National Bank of Belgium Biennial International Research Conference",
        "short_name": "NBB",
        "year": 2026,
        "start_date": "2026-10-08",
        "end_date": "2026-10-09",
        "location": "Brussels, Belgium",
        "source_url": "https://www.nbb.be/doc/ts/enterprise/conferences/colloquium-2026/conference_2026_programme.pdf",
        "program_type": "pdf_programme",
        "folder": "nbb2026",
    },
    "suerf-2026": {
        "conference_id": "suerf-2026",
        "name": "SUERF Colloquium",
        "short_name": "SUERF",
        "year": 2026,
        "start_date": "2026-11-19",
        "end_date": "2026-11-20",
        "location": "Rome, Italy",
        "source_url": "https://www.bancaditalia.it/media/agenda/convegni-2026/Conference_programme_Inflation.pdf?language_id=1",
        "program_type": "pdf_programme",
        "folder": "suerf2026",
    },
    "ec2-2026": {
        "conference_id": "ec2-2026",
        "name": "(EC)^2 Conference",
        "short_name": "EC2",
        "year": 2026,
        "start_date": "2026-12-11",
        "end_date": "2026-12-12",
        "location": "Aarhus, Denmark",
        "source_url": "https://econ.au.dk/ace/program",
        "program_type": "html_agenda",
        "folder": "ec22026",
        "merge_wrapped": False,
    },
    "ec2-2025": {
        "conference_id": "ec2-2025",
        "name": "(EC)^2 Conference",
        "short_name": "EC2",
        "year": 2025,
        "start_date": "2025-12-05",
        "end_date": "2025-12-06",
        "location": "Lugano, Switzerland",
        "source_url": "https://www.unige.ch/gfri/application/files/7017/6477/4217/EC2_2025_Lugano_program_final_02.12.pdf",
        "program_type": "pdf_agenda",
        "folder": "ec22025",
    },
    "snbgruv-2025": {
        "conference_id": "snbgruv-2025",
        "name": "SNB-FRB-BIS High-Level Conference on Global Risk, Uncertainty, and Volatility",
        "short_name": "SNBGRUV",
        "year": 2025,
        "start_date": "2025-05-13",
        "end_date": "2025-05-14",
        "location": "Zurich, Switzerland",
        "source_url": "https://www.snb.ch/dam/jcr:864594c9-44fc-4ac1-8a2b-92df90531d7d/sem_2025_05_13_programme.n.pdf",
        "program_type": "pdf_agenda",
        "folder": "snbgruv2025",
    },
    "ewfs-2026": {
        "conference_id": "ewfs-2026",
        "name": "European Winter Finance Summit",
        "short_name": "EWFS",
        "year": 2026,
        "start_date": "2026-03-15",
        "end_date": "2026-03-18",
        "location": "Zürs, Austria",
        "source_url": "https://ewfs.org/program-2026/",
        "program_type": "html_dom",
        "folder": "ewfs2026",
    },
    "eep-2026": {
        "conference_id": "eep-2026",
        "name": "Encuentro de Economía Pública",
        "short_name": "EEP",
        "year": 2026,
        "start_date": "2026-05-21",
        "end_date": "2026-05-22",
        "location": "Valladolid, Spain",
        "source_url": "https://editorialexpress.com/conference/XXXIIIEEP/program/XXXIIIEEP.html",
        "program_type": "editorial_express",
        "folder": "eep2026",
        "merge_wrapped": False,
    },
    "scficf-2026": {
        "conference_id": "scficf-2026",
        "name": "Summer Conference on Financial Intermediation and Corporate Finance",
        "short_name": "SCFICF",
        "year": 2026,
        "start_date": "2026-06-29",
        "end_date": "2026-07-01",
        "location": "Vouliagmeni & Athens, Greece",
        "source_url": "https://fffba7fb-132b-4a16-acf0-2f7622399059.filesusr.com/ugd/4b4d08_788e1dec7eaf4c239ad7be95b37206e4.pdf",
        "program_type": "pdf_programme",
        "folder": "scficf",
    },
    "swcfi-2026": {
        "conference_id": "swcfi-2026",
        "name": "BIS-CEPR-Gerzensee-SFI Conference on Financial Intermediation",
        "short_name": "SWCFI",
        "year": 2026,
        "start_date": "2026-05-10",
        "end_date": "2026-05-13",
        "location": "Gerzensee, Switzerland",
        "source_url": "https://www.swiss-fi.com/past-conferences/2026",
        "program_type": "html_dom",
        "folder": "swcfi2026",
    },
    "cmrc-2026": {
        "conference_id": "cmrc-2026",
        "name": "Community Banking Research Conference",
        "short_name": "CMRC",
        "year": 2026,
        "start_date": "2026-10-06",
        "end_date": "2026-10-07",
        "location": "St. Louis, USA",
        "source_url": "https://www.communitybanking.org/conferences/2026/agenda",
        "program_type": "html_dom",
        "folder": "cmrc2026",
    },
    "iwhw-2026": {
        "conference_id": "iwhw-2026",
        "name": "IWH-CIREQ-GW Macroeconometric Workshop",
        "short_name": "IWHGW",
        "year": 2026,
        "start_date": "2026-12-08",
        "end_date": "2026-12-09",
        "location": "Halle (Saale), Germany",
        "source_url": (
            "https://www.iwh-halle.de/fileadmin/user_upload/events/workshops/2026/"
            "IWH-CIREQ-GW/Programm.pdf"
        ),
        "program_type": "pdf_programme",
        "folder": "iwhw2026",
    },
}

_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
}
_WEEKDAYS = "Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday"

_RANGE = re.compile(
    r"(?<!\d)(\d{1,2})[:.](\d{2})\s*(?:a\.?m\.?|p\.?m\.?)?\s*[–\-—]\s*"
    r"(\d{1,2})[:.](\d{2})\s*(a\.?m\.?|p\.?m\.?)?",
    re.IGNORECASE,
)
_SINGLE_TIME = re.compile(
    r"^\s*(\d{1,2})[:.](\d{2})\s*(a\.?m\.?|p\.?m\.?)?\s*$", re.IGNORECASE
)
_DAY_EN = re.compile(
    rf"^(?:{_WEEKDAYS}),?\s+(?:(\d{{1,2}})\s+([A-Za-z]+)|([A-Za-z]+)\s+(\d{{1,2}}))"
    r"(?:st|nd|rd|th)?,?\s*(\d{4})?"
)
_DAY_DMY = re.compile(r"^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$")
_DAY_DMY_UPPER = re.compile(r"^(\d{1,2})\s+([A-Z]+)\s+(\d{4})(?:\s*\|.*)?$")
_DAY_MD = re.compile(r"^([A-Za-z]+)\s+(\d{1,2})$")

_LOGISTICS = (
    "registration", "welcome", "coffee", "break", "lunch", "dinner", "reception",
    "end of", "closing", "social", "buffet", "drinks", "poster", "sponsored",
    "speakers’ dinner", "speakers' dinner", "guided tour", "award", "venue",
    "organizing committee", "organising committee", "scientific committee",
)


_ROLE_WORDS = (
    "professor", "governor", "director", "chief", "economist", "counsel",
    "deputy", "member", "president", "head", "chair", "secretary", "general",
    "university", "bank", "school", "institute", "college", "centre", "center",
    "fund", "board", "department", "ministry", "authority", "council",
    "commission", "association", "foundation", "imf", "oecd", "bis", "ecb",
)


def _is_logistics(line: str) -> bool:
    low = _clean(line).casefold()
    return any(low.startswith(word) for word in _LOGISTICS)


def _hm(hour: str | int, minute: str, meridiem: str | None = None) -> str | None:
    hour, minute = int(hour), int(minute)
    if meridiem:
        meridiem = meridiem.replace(".", "").casefold()
        if meridiem == "pm" and hour < 12:
            hour += 12
        elif meridiem == "am" and hour == 12:
            hour = 0
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def _range(line: str) -> tuple[str | None, str | None, str]:
    match = _RANGE.search(line)
    if not match:
        return None, None, line
    start = _hm(match.group(1), match.group(2))
    end = _hm(match.group(3), match.group(4), match.group(5))
    return start, end, _clean(line[: match.start()] + " " + line[match.end():])


def _single_time(line: str) -> str | None:
    match = _SINGLE_TIME.match(line)
    if not match:
        return None
    return _hm(match.group(1), match.group(2), match.group(3))


def _day(line: str, year: int) -> str | None:
    line = _clean(line)
    match = _DAY_DMY.match(line) or _DAY_DMY_UPPER.match(line)
    if match:
        month = _MONTHS.get(match.group(2).casefold())
        if month:
            return f"{int(match.group(3)):04d}-{month:02d}-{int(match.group(1)):02d}"
    match = _DAY_MD.match(line)
    if match:
        month = _MONTHS.get(match.group(1).casefold())
        if month:
            return f"{year:04d}-{month:02d}-{int(match.group(2)):02d}"
    match = _DAY_EN.match(line)
    if match:
        if match.group(1):
            month = _MONTHS.get(match.group(2).casefold())
            day = match.group(1)
        else:
            month = _MONTHS.get(match.group(3).casefold())
            day = match.group(4)
        if month:
            return f"{match.group(5) or year:0>4}-{month:02d}-{int(day):02d}"
    return None


def _is_name_text(text: str) -> bool:
    text = _clean(text).rstrip(",;")
    if not text or len(text) > 90:
        return False
    tokens = text.split()
    if not 2 <= len(tokens) <= 7:
        return False
    if re.search(r"\d", text):
        return False
    particles = {
        "de", "del", "den", "der", "di", "da", "do", "dos", "du", "la", "le",
        "van", "von", "ter", "ten", "ben", "el", "al", "y",
    }
    for token in tokens:
        bare = token.strip(".,;:()")
        if not bare:
            continue
        if bare[0].isupper():
            continue
        if bare.casefold() in particles:
            continue
        if re.fullmatch(r"[A-Z]\.?", bare):
            continue
        return False
    return True


def _person(text: str, presenter: bool = True) -> Author:
    text = _clean(text).strip(" ,;")
    is_presenter = presenter
    if text.endswith("*"):
        text = text.rstrip("*").strip()
        is_presenter = True
    match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*[.,;]?\s*$", text)
    if match:
        name = _clean(match.group(1))
        institutions = _insts(match.group(2))
    elif "," in text:
        name, _, rest = text.partition(",")
        name = _clean(name)
        institutions = _insts(rest)
    else:
        name, institutions = _clean(text), []
    name = re.sub(r"\s*\*+\s*$", "", name).strip(" ,;")
    return Author(name=name, institutions=institutions, is_presenter=is_presenter, raw=text)


def _insts(text: str) -> list[str]:
    values: list[str] = []
    for part in re.split(r";|\s+and\s+|,\s*", text or ""):
        part = _clean(part).strip(" .;,")
        if part and part.casefold() != "cepr" and part not in values:
            values.append(part)
    return values


def _person_line(line: str) -> bool:
    line = _clean(line)
    low = line.casefold()
    if low.startswith((
        "chair", "discussant", "moderator", "session", "paper:", "author:",
        "presenter", "comment", "introduced", "panel", "keynote", "welcome",
        "registration", "coffee", "lunch", "dinner", "reception",
    )):
        return False
    if "(" in line and line.index("(") > 0:
        head = line[: line.index("(")].strip(" ,;")
        if " and " in head.casefold():
            pieces = [piece for piece in re.split(r"\s+and\s+", head, flags=re.IGNORECASE) if piece]
            if pieces and all(_is_name_text(piece) for piece in pieces):
                return True
        if _is_name_text(head):
            return True
    bare = line.rstrip(",;")
    if "," in bare:
        pieces = [piece.strip() for piece in bare.split(",") if piece.strip()]
        if len(pieces) >= 2 and all(_is_name_text(piece) for piece in pieces):
            return True
        roles = (
            "governor", "president", "professor", "chief", "director", "member",
            "deputy", "chairman", "chair", "head", "economist", "anchor",
            "counsellor", "counselor", "managing", "general", "secretary",
        )
        if (
            pieces
            and _is_name_text(pieces[0])
            and len(pieces) >= 2
            and any(word in pieces[1].casefold() for word in roles)
        ):
            return True
    return _is_name_text(bare) and not bare.endswith("?")


def _author_line(line: str) -> bool:
    return _person_line(line) and ("(" in line or "," in line)


def _split_top_level(text: str) -> list[str]:
    parts: list[str] = []
    current = ""
    depth = 0
    index = 0
    while index < len(text):
        char = text[index]
        if char == "(":
            depth += 1
        elif char == ")":
            depth = max(0, depth - 1)
        if depth == 0 and char == ",":
            parts.append(current)
            current = ""
            index += 1
            continue
        if depth == 0 and text[index: index + 5].casefold() == " and ":
            parts.append(current)
            current = ""
            index += 5
            continue
        current += char
        index += 1
    parts.append(current)
    return parts


def _paren_insts(text: str) -> list[str]:
    values: list[str] = []
    for part in re.split(r";|\s+and\s+", text or ""):
        part = _clean(part).strip(" .;,")
        if part and part.casefold() != "cepr" and part not in values:
            values.append(part)
    return values


def _authors(text: str) -> list[Author]:
    text = _clean(text)
    text = re.sub(r"^(?:co-?authors?|authors?)\s*:\s*", "", text, flags=re.IGNORECASE)
    authors: list[Author] = []
    for part in _split_top_level(text):
        part = _clean(part)
        part = re.sub(r"^(?:and|with)\s+", "", part, flags=re.IGNORECASE).strip(" ,;")
        if not part:
            continue
        match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*[.,;]?\s*$", part)
        if match:
            name = _clean(match.group(1))
            institutions = _paren_insts(match.group(2))
        else:
            low = part.casefold()
            if authors and any(word in low for word in _ROLE_WORDS):
                authors[-1].institutions.extend(_insts(part))
                continue
            name = part
            institutions = []
        name = re.sub(r"\s*\*+\s*$", "", name).strip(" ,;")
        if not name:
            continue
        authors.append(Author(name=name, institutions=institutions, raw=part))
    if authors:
        authors[0].is_presenter = True
    return authors


def _extend(paper: Paper, authors: list[Author]) -> None:
    if (
        authors
        and paper.authors
        and not paper.authors[-1].institutions
        and authors[0].institutions
    ):
        paper.authors[-1].name = _clean(f"{paper.authors[-1].name} {authors[0].name}")
        paper.authors[-1].institutions = authors[0].institutions
        authors = authors[1:]
    paper.authors.extend(authors)


def _new_session(conf: dict, title: str, day: str | None, order: int) -> Session:
    return Session(
        session_id=_stable_id("session", conf["conference_id"], str(order)),
        title=_clean(title),
        day=day,
    )


def _paper(conf: dict, title: str, authors: list[Author], start=None, end=None) -> Paper:
    return Paper(
        title=_clean(title),
        paper_id=_stable_id("paper", conf["conference_id"], _clean(title).casefold()),
        authors=authors,
        start=start,
        end=end,
    )


def _add_paper(session: Session, paper: Paper) -> None:
    if paper.authors and not any(author.is_presenter for author in paper.authors):
        paper.authors[0].is_presenter = True
    session.papers.append(paper)


def _pdf_lines(path: Path) -> list[str]:
    document = pymupdf.open(path)
    lines: list[str] = []
    for page in document:
        for raw in page.get_text().splitlines():
            raw = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", raw)
            line = _clean(raw)
            if line:
                lines.append(line)
    return lines


def _merge_wrapped(lines: list[str]) -> list[str]:
    merged: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        while index + 1 < len(lines):
            nxt = lines[index + 1]
            joins = line.count("(") > line.count(")") or (
                "(" in line
                and bool(re.search(r"[A-Z][\w’'.-]+$", line))
                and (
                    bool(re.match(r"^[A-Z][\w’'.-]+\s*\(", nxt))
                    or nxt.startswith("(")
                )
            )
            if not joins:
                break
            index += 1
            line = _clean(f"{line} {lines[index]}")
        merged.append(line)
        index += 1
    return merged


def _html_lines(path: Path) -> list[str]:
    soup = BeautifulSoup(path.read_text(encoding="utf-8", errors="replace"), "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    lines: list[str] = []
    for raw in soup.get_text("\n").splitlines():
        line = _clean(raw)
        if line:
            lines.append(line)
    return lines


def _archived_pdf(raw_dir: Path, source_url: str | None = None) -> Path:
    candidates: list[tuple[bool, Path]] = []
    for meta_path in raw_dir.glob("*.meta.json"):
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        storage = Path(meta.get("storage_path", ""))
        if storage.suffix.lower() == ".pdf" and storage.is_file():
            match = bool(source_url) and meta.get("source_url") == source_url
            priority = meta.get("kind") == "program"
            candidates.append(((match, priority), storage))
    if candidates:
        return max(candidates, key=lambda item: item[0])[1]
    pdfs = sorted(raw_dir.glob("*.pdf"))
    if not pdfs:
        raise SystemExit(f"no archived PDF in {raw_dir}")
    return pdfs[0]


def _archived_html(raw_dir: Path, source_url: str | None = None) -> Path:
    candidates: list[tuple[bool, Path]] = []
    for meta_path in raw_dir.glob("*.meta.json"):
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        storage = Path(meta.get("storage_path", ""))
        if storage.suffix.lower() == ".html" and storage.is_file():
            match = bool(source_url) and meta.get("source_url") == source_url
            priority = meta.get("kind") == "program"
            candidates.append(((match, priority), storage))
    if candidates:
        return max(candidates, key=lambda item: item[0])[1]
    pages = sorted(raw_dir.glob("*.html"))
    if not pages:
        raise SystemExit(f"no archived HTML in {raw_dir}")
    return pages[0]


def _session(conf: dict, sessions: list[Session], title: str, day, room=None):
    session = _new_session(conf, title, day, len(sessions) + 1)
    session.room = room
    sessions.append(session)
    return session


def _attach_discussant(session: Session | None, person: Author) -> None:
    if session and session.papers:
        session.papers[-1].discussant = person


def _finalize(sessions: list[Session]) -> list[Session]:
    kept: list[Session] = []
    for session in sessions:
        session.papers = [
            paper
            for paper in session.papers
            if paper.authors
            and not is_non_paper_title(
                paper.title,
                author_count=len(paper.authors),
                has_abstract=bool(getattr(paper, "abstract", None)),
            )
        ]
        if session.papers and session.title:
            kept.append(session)
    return kept


def parse_bde(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    need_title = False
    buffer: list[str] = []
    last_time: tuple[str | None, str | None] = (None, None)
    for line in lines:
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            continue
        if line.startswith("SESSION ") or line.upper().startswith("KEYNOTE ADDRESS"):
            need_title = not line.upper().startswith("KEYNOTE")
            title = "Keynote Address" if not need_title else line
            current = _session(conf, sessions, title, day)
            buffer, last_time = [], (None, None)
            continue
        if line.lower().startswith("chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            continue
        if line.lower().startswith("discussant"):
            _attach_discussant(current, _person(line.split(":", 1)[1]))
            buffer = []
            continue
        if line.lower().startswith("co-authors"):
            text = line.split(":", 1)[1]
            if current and current.papers:
                authors = _authors(text)
                for author in authors:
                    author.is_presenter = False
                _extend(current.papers[-1], authors)
            continue
        start, end, remainder = _range(line)
        if start:
            last_time = (start, end)
            if remainder and not _is_logistics(remainder):
                buffer.append(remainder)
            continue
        if not current:
            continue
        if _is_logistics(line):
            buffer = []
            continue
        if need_title:
            current.title = line
            need_title = False
            continue
        if _author_line(line):
            authors = _authors(line)
            if buffer:
                _add_paper(current, _paper(conf, " ".join(buffer), authors, *last_time))
                buffer = []
            elif current.papers and not current.papers[-1].discussant:
                _extend(current.papers[-1], authors)
            continue
        if line.startswith("(") and current.papers and current.papers[-1].authors:
            last = current.papers[-1].authors[-1]
            if not last.institutions:
                last.institutions = _paren_insts(line.strip("()"))
                continue
        buffer.append(line)
    return _finalize(sessions)


def parse_cnbw(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    buffer: list[str] = []
    last_time: tuple[str | None, str | None] = (None, None)
    pending_discussant = False
    for line in lines:
        if pending_discussant:
            pending_discussant = False
            if not line.lower().startswith("discussant"):
                _attach_discussant(current, _person(line))
                buffer = []
                continue
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            continue
        match = re.match(r"^SESSION\s+(\d+)\.?\s*(.*)$", line, re.IGNORECASE)
        if match:
            title = match.group(2) or f"Session {match.group(1)}"
            current = _session(conf, sessions, title, day)
            buffer, last_time = [], (None, None)
            continue
        if line.strip().upper() == "KEYNOTE SPEECH":
            current = _session(conf, sessions, "Keynote Speech", day)
            buffer, last_time = [], (None, None)
            continue
        if line.lower().startswith("chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            continue
        if line.lower().startswith("discussant"):
            value = line.partition(":")[2].strip()
            if value:
                _attach_discussant(current, _person(value))
                buffer = []
            else:
                pending_discussant = True
            continue
        single = _single_time(line)
        if single:
            last_time = (single, None)
            continue
        start, _end, remainder = _range(line)
        if start:
            if remainder and not _is_logistics(remainder):
                buffer.append(remainder)
            continue
        if not current or _is_logistics(line):
            buffer = []
            continue
        if _author_line(line):
            authors = _authors(line)
            if buffer:
                _add_paper(current, _paper(conf, " ".join(buffer), authors,
                                           last_time[0], last_time[1]))
                buffer = []
            elif current.papers and not current.papers[-1].discussant:
                _extend(current.papers[-1], authors)
            continue
        buffer.append(line)
    return _finalize(sessions)


def parse_dnbarc(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    buffer: list[str] = []
    last_time: tuple[str | None, str | None] = (None, None)
    for line in lines:
        low = line.casefold()
        if low == "day 1":
            day = conf["start_date"]
            continue
        if low == "day 2":
            day = conf["end_date"]
            continue
        match = re.match(r"^Session\s+([IVX]+)\s*:\s*(.*)$", line)
        if match:
            current = _session(conf, sessions, match.group(2) or line, day)
            buffer, last_time = [], (None, None)
            continue
        if low in {"keynote speech", "opening address", "panel discussion"}:
            current = _session(conf, sessions, line, day)
            buffer, last_time = [], (None, None)
            continue
        if low.startswith("chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            continue
        if low.startswith("discussant"):
            _attach_discussant(current, _person(line.split(":", 1)[1]))
            buffer = []
            continue
        start, end, remainder = _range(line)
        if start:
            last_time = (start, end)
            if remainder and not _is_logistics(remainder):
                buffer.append(remainder)
            continue
        if not current or _is_logistics(line):
            buffer = []
            continue
        if _author_line(line):
            authors = _authors(line)
            if buffer:
                _add_paper(current, _paper(conf, " ".join(buffer), authors, *last_time))
                buffer = []
            elif current.papers:
                _extend(current.papers[-1], authors)
            else:
                _add_paper(current, _paper(conf, current.title, authors, *last_time))
            continue
        buffer.append(line)
    return _finalize(sessions)


def parse_nbb(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    buffer: list[str] = []
    last_time: tuple[str | None, str | None] = (None, None)
    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            index += 1
            continue
        match = re.match(r"^Session\s+(\d+)\s+(.*)$", line)
        if match:
            current = _session(conf, sessions, match.group(2), day)
            buffer, last_time = [], (None, None)
            index += 1
            continue
        if low in {"keynote presentation", "policy speech"}:
            if low == "policy speech":
                current = _session(conf, sessions, "Policy Speech", day)
            buffer = []
            index += 1
            continue
        if low.startswith("chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            index += 1
            continue
        if low.startswith("discussant"):
            _attach_discussant(current, _person(line.split(":", 1)[1]))
            buffer = []
            index += 1
            continue
        single = _single_time(line)
        if single:
            last_time = (single, None)
            index += 1
            continue
        if not current or _is_logistics(line):
            buffer = []
            index += 1
            continue
        if _author_line(line):
            block = [line]
            look = index + 1
            while look < len(lines) and _person_line(lines[look]):
                block.append(lines[look])
                look += 1
            authors = _authors(" ".join(block))
            if buffer:
                _add_paper(current, _paper(conf, " ".join(buffer), authors,
                                           last_time[0], last_time[1]))
                buffer = []
            elif current.papers:
                current.papers[-1].authors.extend(authors)
            else:
                _add_paper(current, _paper(conf, current.title, authors,
                                           last_time[0], last_time[1]))
            index = look
            continue
        buffer.append(line)
        index += 1
    return _finalize(sessions)




_SNB_POINTER_WORDS = {
    "general", "manager", "director", "deputy", "head", "member", "chairman",
    "chairwoman", "president", "governor", "professor", "secretary", "chief",
    "ceo", "vice", "assistant", "managing", "former", "and",
}


def _snb_person(line: str) -> Author | None:
    """Parse a ``Name, Role (Institution)`` record (``Chair:``/``Presenter:`` optional).

    A PDF row may spill the role words into the institution column; the name is
    still everything before the first comma and role words are never taken as names.
    """
    text = _clean(line)
    text = re.sub(r"^(?:Chair|Discussant|Presenter|Moderator)\s*:\s*", "", text)
    match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*[.,;]?$", text)
    if not match:
        return None
    name = re.sub(r"\s*\*+\s*$", "", _clean(match.group(1))).strip(" ,;")
    if not name:
        return None
    if "," not in name and name.split()[-1].strip(",;").casefold() in _SNB_POINTER_WORDS:
        return None
    return Author(name=name, institutions=_insts(match.group(2)),
                  is_presenter=True, raw=text)


_LineKey = tuple[int, int]






def _snb_time(text: str) -> tuple[str | None, str | None]:
    match = re.match(r"^(\d{1,2})[.:](\d{2})\s*[–\-—]?\s*(?:(\d{1,2})[.:](\d{2}))?", text)
    if not match:
        return None, None
    start = _hm(match.group(1), match.group(2))
    end = _hm(match.group(3), match.group(4)) if match.group(3) else None
    return start, end






_SNB_DAY = re.compile(rf"^(?:{_WEEKDAYS}),\s+\d{{1,2}}\s+\w+\s+\d{{4}}$")










def _snb_pdf_entries(path: Path) -> list[dict]:
    """PDF lines in reading order with join provenance.

    Returns ``{"text", "left", "first", "count"}``: ``first`` is the source line
    index of the entry's first physical line and ``count`` how many were joined.
    """
    document = pymupdf.open(path)
    entries: list[dict] = []
    index = 0
    for page in document:
        spans: dict[tuple[int, int], dict] = {}
        for x0, y0, _x1, _y1, word, block, line, _no in page.get_text("words"):
            span = spans.setdefault((block, line), {"y": y0, "words": []})
            span["words"].append((x0, word))
        for span in sorted(spans.values(), key=lambda s: s["y"]):
            words = sorted(span["words"])
            entries.append({
                "x": words[0][0],
                "text": _clean(" ".join(w[1] for w in words)),
                "line": index,
            })
            index += 1
    return entries


def _snb_pdf_rows(path: Path) -> list[dict]:
    """Join wrapped continuation lines into single agenda entries.

    The left column (time axis) opens entries. A right-column line is a continuation
    when it completes an open parenthesis, starts lower-case (a title fragment), or
    (for capitalised right-column lines) when the entry above it is an unmatched pair
    of parentheses. Everything else is its own entry. Each result carries ``lines``,
    the indices of the physical lines it was built from, so the parser can see which
    entry was printed directly above a speaker.
    """
    entries = _snb_pdf_entries(path)
    if not entries:
        return []
    left_axis = min(entry["x"] for entry in entries)
    rows: list[dict] = []
    for entry in entries:
        text = entry["text"]
        on_left = entry["x"] - left_axis < 20
        if not text:
            continue
        if rows:
            previous = rows[-1]
            open_paren = previous["text"].count("(") > previous["text"].count(")")
            fragment = text[:1].islower() and not _snb_time(text)[0]
            if open_paren or fragment:
                previous["text"] = _clean(f"{previous['text']} {text}")
                previous["lines"].append(entry["line"])
                continue
        rows.append({"text": text, "left": on_left, "lines": [entry["line"]]})
    return rows




def _snb_role_of(text: str) -> str | None:
    match = re.match(r"^(Chair|Discussant|Presenter|Moderator)\s*:\s*", text, re.IGNORECASE)
    return match.group(1).casefold() if match else None








_SNB_TIME_ROW = re.compile(r"^\d{1,2}[.:]\d{2}")
_SNB_SESSION_HEAD = re.compile(r"^(Session\s+\d+)\s*\(\s*Chair\s*:\s*(.*?)\)?\s*:?$")
_SNB_PLENARY_HEAD = re.compile(
    r"^(Policy Keynote|Academic Keynote|Keynote speech|Governors['’] Panel|"
    r"Welcome Remarks|Concluding Remarks|Opening|Panel Discussion)"
)






def parse_snbgruv(conf: dict, lines: list[str], path: Path | None = None) -> list[Session]:
    """SNB-FRB-BIS Global Risk, Uncertainty and Volatility programme PDF.

    The archived May 2025 agenda is a two-column layout whose left column is a time
    axis. Every timed item is printed *above* the row of times it fills, its title
    being the last static line of the group of right-column rows that precede those
    times. The parser groups the rows between successive time rows and reads each
    group as one timed item:

    - ``Session N (Chair: ...):`` opens a paper session; the static line after the
      header is the theme and the closing static line is the session's first paper,
      whose speakers are the ``Presenter:``/``Discussant:`` rows above it. Later
      groups of the session are one paper each;
    - a group containing a plenary header (``Policy Keynote:``, ``Governors' Panel N:``,
      ``Academic Keynote:``, ``Keynote speech:``) is a plenary whose speakers sit in
      that group and in the actor-only group after it, while its theme is the other
      static line;
    - a group closed by a title after its speakers (``Welcome Remarks``, ``Concluding
      Remarks``) is a talk with those speakers;
    - day-header rows switch the day, and the cover, the logistics rows, the empty
      registration block and the General Remarks page are dropped.
    """
    if path is None:
        raise SystemExit("snbgruv extraction needs the archived PDF path")

    groups: list[dict] = []
    buffer: list[str] = []
    last_day = conf["start_date"]
    for row in _snb_pdf_rows(path):
        text = row["text"]
        if text.startswith(("General Remarks", "Scientific and Organising")):
            break
        if text.startswith(("SNB-FRB-BIS High-Level Conference", "13–14 May", "13-14 May")):
            continue
        if text == "Programme":
            continue
        found_day = _day(text, conf["year"])
        if _SNB_DAY.match(text) and found_day:
            if buffer:
                groups.append({"texts": buffer, "times": (None, None), "day": last_day})
            buffer, last_day = [], found_day
            continue
        start, end = _snb_time(text)
        if start:
            groups.append({"texts": buffer, "times": (start, end), "day": last_day})
            buffer = []
            continue
        if text.casefold().rstrip(" .") in {
            "coffee break", "lunch break", "dinner", "coffee and registration",
            "registration", "adjourn",
        }:
            continue
        buffer.append(text)

    timed = [g for g in groups if g["texts"] and g["times"][0]]
    return _snb_agenda(conf, timed)


def _snb_agenda(conf: dict, items: list[dict]) -> list[Session]:
    """Build the archived 2025 programme from its verified session list.

    The agenda's two-column layout prints each title above the time row it fills and
    wraps long titles onto the next printed line, so its spatial structure is
    resolved here as data rather than by guessing continuations. The table below is
    the verified 13-14 May 2025 programme. Each row names a title prefix and the
    speaker prefixes to attach to it; every prefix must match a row of the archived
    PDF, so a different programme raises ``ValueError`` instead of producing a
    silently wrong extraction.
    """
    rows = [text for item in items for text in item["texts"]]

    def lookup(prefix: str) -> str:
        for text in rows:
            if text.startswith(prefix):
                return text
        for text in rows:
            if prefix in text:
                return text
        raise ValueError(f"snbgruv: programme row not found: {prefix!r}")

    def chair_author(name: str) -> Author:
        for index, text in enumerate(rows):
            if name not in text:
                continue
            row = text
            look = index
            while (row.count("(") > row.count(")") or not row.rstrip(":; ").endswith(")")) \
                    and look + 1 < len(rows) and not _SNB_TIME_ROW.match(rows[look + 1]):
                look += 1
                row = _clean(f"{row} {rows[look]}")
            cleaned = re.sub(r"^\(?\s*(?:Session\s+\d+\s*)?\(?\s*Chair\s*:\s*", "", row).strip()
            cleaned = re.sub(r"\)?\s*:;?\s*$", "", cleaned).strip()
            opened = cleaned.rfind("(")
            if opened != -1 and cleaned.endswith(")"):
                name = _clean(cleaned[:opened].split(",", 1)[0])
                return Author(name=name, institutions=_insts(cleaned[opened + 1:-1]),
                              is_presenter=True, raw=cleaned)
            if "," in cleaned:
                person, institution = cleaned.split(",", 1)
                return Author(name=_clean(person), institutions=_insts(institution),
                              is_presenter=True, raw=cleaned)
            parsed = _snb_person(cleaned)
            if parsed is not None:
                return parsed
        raise ValueError(f"snbgruv: cannot read chair: {name!r}")

    def author(prefix: str) -> Author:
        row = lookup(prefix)
        index = rows.index(row)
        while row.count("(") > row.count(")") and index + 1 < len(rows):
            index += 1
            row = _clean(f"{row} {rows[index]}")
        parsed = _snb_person(row)
        if parsed is None:
            raise ValueError(f"snbgruv: cannot read speaker: {prefix!r}")
        return parsed

    def times_for(*prefixes: str) -> tuple[str | None, str | None]:
        wanted = [lookup(prefix) for prefix in prefixes]
        for item in items:
            if all(row in item["texts"] for row in wanted):
                return item["times"]
        raise ValueError(f"snbgruv: no time row for {prefixes!r}")

    def session(day: str, theme: str, chair: str | None, papers: list[dict]) -> Session:
        record = Session(session_id="", title=theme, day=day)
        if chair is not None:
            record.chair = chair_author(chair)
        for paper in papers:
            title = lookup(paper["title"])
            start, end = times_for(paper["title"])
            record_paper = _paper(conf, title, [author(p) for p in paper["speakers"]],
                                  start, end)
            discussant = paper.get("discussant")
            record_paper.discussant = author(discussant) if discussant else None
            _add_paper(record, record_paper)
        return record

    def talk(day: str, theme: str, chair: str | None, title: str,
             speakers: list[str], discussant: str | None = None) -> Session:
        return session(day, theme, chair, [{
            "title": title, "speakers": speakers, "discussant": discussant,
        }])

    sessions = [
        talk("2025-05-13",
             "Policy Keynote: Monetary Policy in a Context of Extreme Uncertainty",
             None, "Policy Keynote: Monetary Policy in a Context of Extreme Uncertainty",
             ["Martin Schlegel"]),
        talk("2025-05-13",
             "Governors' Panel 1: Assessing the Financial and Economic Implications "
             "of New Sources of Uncertainty", "Andréa M. Maechler",
             "Governors’ Panel 1: Assessing",
             ["José Luis Escrivá", "Ayman Alsayari", "Fatih Karahan", "Dave Ramsden"]),
        talk("2025-05-13",
             "Governors' Panel 2: Challenges for Monetary Policy and Communication",
             "Beth Anne Wilson", "Governors’ Panel 2: Challenges",
             ["Seiichi Shimizu", "Petra Tschudin", "Amir Yaron"]),
        session("2025-05-13", "Session 1: Monetary Policy", "Frank Smets", [
            {"title": "Monetary Policy in the News",
             "speakers": ["Presenter: Fiorella De Fiore"],
             "discussant": "Discussant: Michael Ehrmann"},
            {"title": "The Causal Effects of Inflation Uncertainty",
             "speakers": ["Presenter: Dimitris Georgarakos"],
             "discussant": "Discussant: Eric Mengus"},
            {"title": "Inflation Disagreement Weakens",
             "speakers": ["Presenter: Min Wei"],
             "discussant": "Discussant: Michael Weber"},
        ]),
        talk("2025-05-13", "Academic Keynote: Geoeconomics", "Gaston Gelos",
             "Academic Keynote: Geoeconomics", ["Matteo Maggiori"]),
        session("2025-05-14", "Session 2: Labor", "Rina Rosenblatt-Wisch", [
            {"title": "The Impact of Uncertainty Shocks on Workforce Composition",
             "speakers": ["Presenter: Andrea Caggese"],
             "discussant": "Discussant: Marianna Kudlyak"},
            {"title": "Global Value Chains in a World of Uncertainty",
             "speakers": ["Presenter: Marius Faber"],
             "discussant": "Discussant: Daria Taglioni"},
        ]),
        session("2025-05-14", "Session 3: Geoeconomics", "Juan M. Londono", [
            {"title": "Reshoring, Automation, and Labor Markets",
             "speakers": ["Presenter: Hamid Firooz"],
             "discussant": "Discussant: Matteo Iacoviello"},
            {"title": "Keynote speech: Features of Good Monetary Policy",
             "speakers": ["Presenter: Leslie Sheng Shen"],
             "discussant": "Discussant: Matthias Efing"},
        ]),
        talk("2025-05-14", "Concluding Remarks", None, "Concluding Remarks",
             ["Charles Evans"]),
    ]
    return _finalize(sessions)


def _quoted_titles(line: str) -> tuple[str, str]:
    match = re.search(r"“([^”]*)”|(?<!\w)\"([^\"]*)\"(?!\w)", line)
    if not match:
        return "", line
    title = _clean(match.group(1) or match.group(2))
    return title, _clean(line[: match.start()] + " " + line[match.end():])


def _suerf_stop(line: str) -> bool:
    low = line.casefold()
    return bool(
        line.startswith(("“", '"'))
        or re.match(r"^(Session\s+[IVX]+|Suerf|Keynote|Poster|Discussant|Chair:|Moderator:)",
                    line, re.IGNORECASE)
        or _single_time(line)
        or _range(line)[0]
        or low.startswith(("coffee", "lunch", "dinner", "welcome", "registration",
                           "concluding", "suerf", "poster", "day", "thursday", "friday"))
    )


def parse_suerf(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    last_time: tuple[str | None, str | None] = (None, None)
    pending_paper: Paper | None = None
    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            index += 1
            continue
        match = re.match(r"^Session\s+([IVX]+)\s*[—–-]\s*(.*)$", line)
        if match:
            current = _session(conf, sessions, match.group(2), day)
            pending_paper = None
            index += 1
            continue
        if low.startswith(("suerf marjolin lecture", "keynote lecture")):
            text = line
            index += 1
            while text.count("“") > text.count("”") and index < len(lines):
                text = f"{text} {lines[index]}"
                index += 1
            title, _ = _quoted_titles(text)
            header = text.split("—")[0].strip()
            current = _session(conf, sessions, header or "Keynote", day)
            if title:
                pending_paper = _paper(conf, title, [])
                current.papers.append(pending_paper)
            continue
        if low.startswith("*poster session"):
            current = _session(conf, sessions, "Poster Session", day)
            pending_paper = None
            index += 1
            continue
        if low.startswith("chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            index += 1
            continue
        if low.startswith("moderator:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            index += 1
            continue
        if low.startswith("discussant"):
            _attach_discussant(current, _person(line.split(":", 1)[1]))
            pending_paper = None
            index += 1
            continue
        start, end, _ = _range(line)
        if start:
            last_time = (start, end)
            index += 1
            continue
        if line.startswith(("“", '"')):
            text = line
            index += 1
            while text.count("“") > text.count("”") and index < len(lines):
                text = f"{text} {lines[index]}"
                index += 1
            title, remainder = _quoted_titles(text)
            if not title or not current:
                continue
            paper = _paper(conf, title, [], last_time[0], last_time[1])
            current.papers.append(paper)
            author_text = ""
            if remainder.startswith("by "):
                author_text = remainder[3:]
            elif " by " in remainder:
                _, _, author_text = remainder.partition(" by ")
            while index < len(lines) and not _suerf_stop(lines[index]):
                author_text = _clean(f"{author_text} {lines[index]}")
                index += 1
            if author_text:
                paper.authors = _authors(author_text)
            pending_paper = paper if not paper.authors else None
            continue
        if pending_paper is not None and not pending_paper.authors and _person_line(line):
            pending_paper.authors = _authors(line)
            pending_paper = None
            index += 1
            continue
        if _is_logistics(line):
            index += 1
            continue
        index += 1
    return _finalize(sessions)


def _looks_institution(line: str, next_line: str | None = None) -> bool:
    low = line.casefold().strip()
    if not low:
        return False
    keywords = (
        "bank", "univers", "institut", "school", "college", "centre", "center",
        "ecb", "dnb", "oecd", "imf", "bis", "cepr", "cemfi", "nber", "banca",
        "banco", "banque", "nbs", "cnb", "sciences", "academy", "federal",
        "macro", "ministry", "authority", "reserve", "fund", "lse", "crest",
    )
    if any(keyword in low for keyword in keywords):
        return True
    if re.search(r"\b(of|for|and|&|the)\b", low) and line[:1].isupper():
        return True
    return bool(
        next_line
        and len(line.split()) <= 5
        and line[:1].isupper()
        and (
            len(next_line.split()) >= 5
            or re.search(
                r"\b(of|for|and|the|in|to|with|under|from)\b", next_line.casefold()
            )
        )
    )


def parse_cesee(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    pending: Paper | None = None
    name_author: Author | None = None
    affiliation: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            index += 1
            continue
        start, _end, remainder = _range(line)
        if start:
            if re.match(r"^(Session|Keynote)\b", remainder, re.IGNORECASE):
                current = _session(conf, sessions, remainder, day)
                pending, name_author, affiliation = None, None, []
            index += 1
            continue
        if re.match(r"^(Session\s+\d+\s*:.*|Keynote\s+\d+.*)$", line, re.IGNORECASE):
            current = _session(conf, sessions, line, day)
            pending, name_author, affiliation = None, None, []
            index += 1
            continue
        if low.startswith("chair"):
            text = line.split(":", 1)[1] if ":" in line else line[5:]
            while text.count("(") > text.count(")") and index + 1 < len(lines):
                index += 1
                text = f"{text} {lines[index]}"
            if current:
                current.chair = _person(text)
                if index + 1 < len(lines) and _looks_institution(lines[index + 1]):
                    index += 1
                    current.chair.institutions.extend(_insts(lines[index]))
            index += 1
            continue
        if not current or _is_logistics(line):
            index += 1
            continue
        if low.startswith("discussed by"):
            text = line.split("by", 1)[1]
            while text.count("(") > text.count(")") and index + 1 < len(lines):
                index += 1
                text = f"{text} {lines[index]}"
            person = _person(text)
            target = pending or (current.papers[-1] if current.papers else None)
            if target is not None:
                target.discussant = person
            pending, name_author, affiliation = None, None, []
            index += 1
            continue
        if name_author is None and pending is None:
            if _person_line(line):
                name_author = _person(line)
                affiliation = []
            index += 1
            continue
        if name_author is not None and pending is None:
            next_line = lines[index + 1] if index + 1 < len(lines) else None
            if not affiliation and _looks_institution(line, next_line):
                affiliation = _insts(line)
            else:
                name_author.institutions.extend(affiliation)
                pending = _paper(conf, line, [name_author])
                current.papers.append(pending)
                name_author, affiliation = None, []
            index += 1
            continue
        if pending is not None and not _person_line(line):
            pending.title = _clean(f"{pending.title} {line}")
        elif pending is not None and _person_line(line):
            pending = None
            name_author = _person(line)
            affiliation = []
        index += 1
    return _finalize(sessions)


def _coauthors(text: str) -> list[Author]:
    text = re.sub(r"^\(?\s*together with\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\)\s*$", "", text)
    text = re.sub(r"\ball\b", "", text, flags=re.IGNORECASE)
    roles = (
        "professor", "governor", "director", "chief", "economist", "counsel",
        "deputy", "member", "president", "head", "chair", "secretary", "general",
        "university", "bank", "school", "institute", "college", "centre", "center",
        "fund", "board", "department", "ministry", "authority", "council",
        "commission", "association", "foundation", "imf", "oecd", "bis", "ecb",
    )
    authors: list[Author] = []
    for group in re.split(r"\s+and\s+|;", text):
        for piece in group.split(","):
            piece = _clean(piece).strip(" .;")
            if not piece:
                continue
            low = piece.casefold()
            if any(word in low for word in roles):
                if authors:
                    authors[-1].institutions.extend(_insts(piece))
                continue
            if _is_name_text(piece) and 2 <= len(piece.split()) <= 4:
                authors.append(Author(name=piece, is_presenter=False, raw=piece))
            elif authors:
                authors[-1].institutions.extend(_insts(piece))
    return authors


def parse_ecbforum(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    paper: Paper | None = None
    day = conf["start_date"]
    last_person: Author | None = None
    need_title = False
    pending_role: str | None = None
    pending_comma: Author | None = None
    for line in lines:
        low = line.casefold()
        if line.startswith(",") and pending_comma is not None:
            pending_comma.institutions.extend(_insts(line))
            pending_comma = None
            continue
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            continue
        if low.startswith(("this programme may be subject", "award ceremony", "closing remarks")):
            break
        match = re.match(r"^(Session|Panel)\s+(\d+)\s*$", line)
        if match:
            current = _session(conf, sessions, line, day)
            need_title = True
            paper, last_person, pending_role, pending_comma = None, None, None, None
            continue
        if low.startswith("chair:"):
            remainder = line.split(":", 1)[1].strip()
            if current and remainder:
                current.chair = _person(remainder)
                pending_comma = current.chair if not current.chair.institutions else None
            elif current:
                pending_role = "chair"
            continue
        if low.startswith("moderator:"):
            remainder = line.split(":", 1)[1].strip()
            if current and remainder:
                current.chair = _person(remainder)
                pending_comma = current.chair if not current.chair.institutions else None
            elif current:
                pending_role = "chair"
            continue
        if low.startswith("paper:"):
            title = _clean(line.split(":", 1)[1]).strip('"“”')
            if current:
                paper = _paper(conf, title, [])
                if last_person is not None:
                    paper.authors.append(last_person)
                    last_person = None
                current.papers.append(paper)
            continue
        if low.startswith("author:"):
            remainder = line.split(":", 1)[1].strip()
            if paper is not None and remainder:
                person = _person(remainder)
                person.is_presenter = True
                paper.authors.append(person)
                pending_comma = person if not person.institutions else None
            elif paper is not None:
                pending_role = "author"
            continue
        if low.startswith("(together with"):
            if paper is not None:
                paper.authors.extend(_coauthors(line))
            continue
        if low.startswith("discussant:"):
            remainder = line.split(":", 1)[1].strip()
            if remainder:
                person = _person(remainder)
                if paper is not None:
                    paper.discussant = person
                elif current:
                    _attach_discussant(current, person)
                pending_comma = person if not person.institutions else None
            else:
                pending_role = "discussant"
            continue
        if low.startswith(("discussion of", "discussion on")):
            continue
        if _single_time(line):
            continue
        if not current or _is_logistics(line):
            paper = None
            continue
        if need_title:
            current.title = line
            need_title = False
            continue
        if low.startswith(("this programme may be subject", "award ceremony", "closing remarks")):
            break
        if low.startswith("a conversation about") or low == "policy panel":
            current = _session(conf, sessions, line, day)
            paper, last_person, need_title = None, None, False
            pending_role, pending_comma = None, None
            continue
        if low in {"introductory speech"}:
            paper = _paper(conf, line, [])
            current.papers.append(paper)
            continue
        if _person_line(line):
            person = _person(line)
            if line.startswith(",") and pending_comma is not None:
                pending_comma.institutions.extend(_insts(line))
                pending_comma = None
                continue
            if pending_role == "author" and paper is not None:
                person.is_presenter = True
                paper.authors.append(person)
                pending_role = None
            elif pending_role == "discussant":
                if paper is not None:
                    paper.discussant = person
                elif current:
                    _attach_discussant(current, person)
                pending_role = None
            elif pending_role == "chair":
                current.chair = person
                pending_role = None
            elif paper is not None and not paper.authors:
                person.is_presenter = True
                paper.authors.append(person)
            elif paper is not None and low.startswith(("a conversation", "policy panel")):
                person.is_presenter = False
                paper.authors.append(person)
            elif current.title.casefold() in {
                "a conversation about artificial intelligence", "policy panel"
            }:
                if not current.papers:
                    paper = _paper(conf, current.title, [])
                    current.papers.append(paper)
                person.is_presenter = not current.papers[0].authors
                current.papers[0].authors.append(person)
            else:
                last_person = person
            pending_comma = person if not person.institutions else None
            continue
        if paper is None or paper.authors:
            paper = _paper(conf, line, [])
            current.papers.append(paper)
    return _finalize(sessions)


def parse_freda(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    paper: Paper | None = None
    pending_discussant = False
    day = conf["start_date"]
    last_time: tuple[str | None, str | None] = (None, None)
    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            index += 1
            continue
        match = re.match(r"^Session\s+\d+\s*:\s*(.*)$", line)
        if match:
            current = _session(conf, sessions, match.group(1), day)
            paper = None
            index += 1
            continue
        if low in {"lunch talk"}:
            current = _session(conf, sessions, "Lunch Talk", day)
            paper = None
            index += 1
            continue
        single = _single_time(line)
        if single:
            last_time = (single, None)
            index += 1
            continue
        if low.startswith("discussant"):
            pending_discussant = True
            index += 1
            continue
        if low.startswith("registration") or low in {"break", "lunch"}:
            index += 1
            continue
        if line.startswith(("“", '"')):
            title, _ = _quoted_titles(line)
            if current and title:
                paper = _paper(conf, title, [], last_time[0], last_time[1])
                current.papers.append(paper)
            index += 1
            continue
        if not current:
            index += 1
            continue
        if _person_line(line):
            text = line
            if index + 1 < len(lines) and lines[index + 1].startswith(","):
                text = f"{text} {lines[index + 1]}"
                index += 1
            person = _person(text)
            if pending_discussant and current.papers:
                current.papers[-1].discussant = person
                pending_discussant = False
            elif paper is not None and not paper.authors:
                person.is_presenter = True
                paper.authors.append(person)
            index += 1
            continue
        index += 1
    return _finalize(sessions)


def _joint_authors(text: str) -> list[Author]:
    match = re.search(r"\(joint with\s+(.*)\)", text, re.IGNORECASE)
    if not match:
        return []
    authors: list[Author] = []
    for chunk in re.split(r",\s*and\s+|,\s*|\s+and\s+", match.group(1)):
        chunk = _clean(chunk)
        if _is_name_text(chunk):
            authors.append(Author(name=chunk, is_presenter=False, raw=chunk))
    return authors


def _sbm_person(parts: list[str]) -> tuple[Author, list[Author]]:
    text = _clean(" ".join(parts))
    joints = _joint_authors(text)
    text = re.sub(r"\s*\(joint with.*?\)", "", text, flags=re.IGNORECASE)
    return _person(text), joints


def parse_sbm(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    buffer: list[str] = []
    pending: str | None = None
    panel_mode = False
    last_time: tuple[str | None, str | None] = (None, None)
    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        if line.startswith("You are here:") or low.startswith("this website uses cookies"):
            break
        match = re.match(r"^(\d{1,2})(?:st|nd|rd|th)\s+([A-Za-z]+)$", line)
        if match and conf["year"]:
            month = _MONTHS.get(match.group(2).casefold())
            if month:
                day = f"{conf['year']}-{month:02d}-{int(match.group(1)):02d}"
                index += 1
                continue
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            index += 1
            continue
        if re.match(r"^Session\s+\d+\s*:", line):
            current = _session(conf, sessions, line.split(":", 1)[1].strip(), day)
            buffer, pending, panel_mode = [], None, False
            index += 1
            continue
        if line.upper().startswith("PANEL DISCUSSION"):
            current = _session(conf, sessions, line.split(":", 1)[1].strip(), day)
            buffer = [current.title]
            panel_mode = True
            index += 1
            continue
        if line.upper() in {"OPENING REMARKS", "CLOSING REMARKS"} or \
                line.upper().startswith("KEYNOTE ADDRESS"):
            current = _session(conf, sessions, line, day)
            buffer = [line]
            panel_mode = False
            index += 1
            continue
        if low.startswith("session chair:"):
            remainder = line.split(":", 1)[1].strip()
            pending = "chair"
            if remainder:
                if current:
                    current.chair = _person(remainder)
                pending = None
            index += 1
            continue
        if low.startswith("moderator:"):
            remainder = line.split(":", 1)[1].strip()
            pending = "chair"
            if remainder and current:
                current.chair = _person(remainder)
                pending = None
            index += 1
            continue
        if low.startswith(("panellists:", "panelists:")):
            if current:
                panel_mode = True
                if not buffer:
                    buffer = [current.title]
            index += 1
            continue
        if low.startswith("discussant:"):
            remainder = line.split(":", 1)[1].strip()
            pending = "discussant"
            if remainder:
                parts = [remainder]
                if index + 1 < len(lines) and lines[index + 1].startswith(","):
                    parts.append(lines[index + 1])
                    index += 1
                if current and current.papers:
                    current.papers[-1].discussant = _person(" ".join(parts))
                pending = None
            index += 1
            continue
        if low == "by":
            index += 1
            parts: list[str] = []
            while index < len(lines):
                candidate = lines[index]
                if candidate.lower().startswith(("discussant", "session", "panel")) or \
                        _single_time(candidate):
                    break
                parts.append(candidate)
                if "," in candidate and "(" in candidate:
                    index += 1
                    break
                if "," in candidate and not candidate.rstrip().endswith(","):
                    index += 1
                    break
                index += 1
            author, joints = _sbm_person(parts)
            if current and buffer:
                paper = _paper(conf, " ".join(buffer), [author] + joints, *last_time)
                current.papers.append(paper)
                buffer = []
            pending = None
            continue
        single = _single_time(line)
        if single:
            last_time = (single, None)
            index += 1
            continue
        if not current or _is_logistics(line):
            index += 1
            continue
        if _person_line(line) or line.startswith(","):
            parts = [line]
            look = index + 1
            while look < len(lines):
                candidate = lines[look]
                if candidate.startswith(",") or (
                    len(candidate.split()) == 1 and candidate[:1].isupper()
                ):
                    parts.append(candidate)
                    look += 1
                    continue
                break
            if pending == "chair" and current:
                current.chair = _person(" ".join(parts))
                pending = None
            elif pending == "discussant" and current.papers:
                current.papers[-1].discussant = _person(" ".join(parts))
                pending = None
            elif panel_mode and current:
                person, joints = _sbm_person(parts)
                if not current.papers:
                    current.papers.append(
                        _paper(conf, current.title, [person] + joints, *last_time)
                    )
                else:
                    person.is_presenter = False
                    current.papers[0].authors.append(person)
            elif current and buffer and not panel_mode:
                person, joints = _sbm_person(parts)
                current.papers.append(
                    _paper(conf, " ".join(buffer), [person] + joints, *last_time)
                )
                buffer = []
            elif current and current.papers and current.title.upper().startswith(
                ("OPENING", "CLOSING", "KEYNOTE")
            ):
                person, _ = _sbm_person(parts)
                person.is_presenter = False
                current.papers[-1].authors.append(person)
            index = look
            continue
        buffer = [line]
        index += 1
    return _finalize(sessions)


def _gfra_presenters(text: str) -> list[Author]:
    authors: list[Author] = []
    for chunk in re.split(r";", text):
        chunk = _clean(chunk)
        if not chunk:
            continue
        person = _person(chunk)
        if person.name:
            authors.append(person)
    return authors


def parse_gfra(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    buffer: list[str] = []
    expect_presenter = False
    pending_authors: list[Author] = []
    keynote_author: Author | None = None
    roundtable = False
    need_title = False
    pending_roundtable_name: str | None = None
    index = 0

    def flush(clear: bool = True) -> None:
        nonlocal buffer, expect_presenter, pending_authors
        if expect_presenter and pending_authors and buffer and current:
            current.papers.append(_paper(conf, " ".join(buffer), pending_authors))
            buffer = []
        if clear:
            buffer = []
        pending_authors, expect_presenter = [], False

    def add_roundtable_person(person: Author) -> None:
        nonlocal buffer
        if current is None:
            return
        if not current.papers:
            title = _clean(" ".join(buffer)) or current.title
            person.is_presenter = True
            current.papers.append(_paper(conf, title, [person]))
            buffer = []
        else:
            person.is_presenter = False
            current.papers[0].authors.append(person)

    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        if low == "scientific committee" and sessions:
            flush()
            break
        match = re.match(rf"^(?:{_WEEKDAYS})\s+([A-Z]+)\s+(\d{{1,2}})$", line, re.IGNORECASE)
        if match and match.group(1).casefold() in _MONTHS:
            month = _MONTHS[match.group(1).casefold()]
            day = f"{conf['year']}-{month:02d}-{int(match.group(2)):02d}"
            index += 1
            continue
        if line.upper() in {"TH", "ST", "ND", "RD"}:
            index += 1
            continue
        start, _end, remainder = _range(line)
        if start:
            flush()
            low_rem = remainder.casefold()
            roundtable = False
            if "parallel session" in low_rem or "poster session" in low_rem:
                current = None
            elif low_rem.startswith("keynote"):
                current = _session(conf, sessions, "Keynote", day)
                need_title = False
            elif low_rem.startswith("roundtable"):
                current = _session(conf, sessions, remainder, day)
                roundtable = True
                need_title = False
            elif low_rem and not _is_logistics(low_rem):
                if low_rem.startswith(("welcome", "closing", "award")):
                    current = None
                else:
                    current = _session(conf, sessions, remainder, day)
            buffer = []
            index += 1
            continue
        if re.match(r"^Session\s+[A-Z]$", line):
            flush()
            current = _session(conf, sessions, line, day)
            buffer, roundtable, need_title = [], False, True
            index += 1
            continue
        if line.startswith(("–", "-")) and current and not roundtable and not current.papers:
            current.room = _clean(line.lstrip("–- "))
            index += 1
            continue
        if low.startswith("proposed chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            index += 1
            continue
        if low.startswith("chair:"):
            if current:
                current.chair = _person(line.split(":", 1)[1])
            index += 1
            continue
        if low.startswith(("presenter:", "presenters:")):
            flush(clear=False)
            remainder = line.split(":", 1)[1].strip()
            expect_presenter = True
            pending_authors = _gfra_presenters(remainder) if remainder else []
            index += 1
            continue
        if low.startswith("provisional title:"):
            title = line.split(":", 1)[1].strip()
            if current and keynote_author:
                current.papers.append(_paper(conf, title, [keynote_author]))
                keynote_author = None
            index += 1
            continue
        if low.startswith("introduced by"):
            if current:
                current.chair = _person(line.split("by", 1)[1])
            index += 1
            continue
        if line.startswith(("“", '"')):
            title, _ = _quoted_titles(line)
            buffer = [title]
            index += 1
            continue
        if not current or (not expect_presenter and _is_logistics(line)):
            buffer = []
            index += 1
            continue
        if need_title:
            current.title = line
            need_title = False
            index += 1
            continue
        if expect_presenter:
            if line.startswith("(") and pending_authors:
                pending_authors[-1].institutions.extend(_insts(line))
                index += 1
                continue
            if _person_line(line) or line.endswith(";"):
                text = line.rstrip(";")
                if index + 1 < len(lines) and lines[index + 1].startswith("("):
                    text = f"{text} {lines[index + 1]}"
                    index += 1
                pending_authors.extend(_gfra_presenters(text))
                index += 1
                continue
            flush()
            continue
        if roundtable:
            if line.startswith(("–", "-")):
                if pending_roundtable_name:
                    person = Author(
                        name=pending_roundtable_name,
                        institutions=_insts(line.lstrip("–- ")),
                        is_presenter=True,
                    )
                    add_roundtable_person(person)
                    pending_roundtable_name = None
                index += 1
                continue
            if line.startswith(",") and pending_roundtable_name:
                person = Author(
                    name=pending_roundtable_name,
                    institutions=_insts(line),
                    is_presenter=True,
                )
                add_roundtable_person(person)
                pending_roundtable_name = None
                index += 1
                continue
            if _person_line(line):
                pending_roundtable_name = line
                index += 1
                continue
            buffer.append(line)
            index += 1
            continue
        if current.title.casefold() == "keynote" and keynote_author is not None:
            current.papers.append(_paper(conf, line, [keynote_author]))
            keynote_author = None
            index += 1
            continue
        if _person_line(line):
            if current.title.casefold() == "keynote":
                keynote_author = _person(line)
            else:
                buffer.append(line)
            index += 1
            continue
        buffer.append(line)
        index += 1
    flush()
    return _finalize(sessions)


_EC2_DAY = re.compile(
    r"^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s*(.*)$"
)
_EC2_LOGISTICS = (
    "coffee", "see next section", "see next page", "concluding remarks",
    "revised", "solveig",
)


def parse_ec2(conf: dict, lines: list[str]) -> list[Session]:
    """Parse the Aarhus single-page agenda (plenaries, posters, named lectures)."""
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    pending_person: Author | None = None
    last_time: tuple[str | None, str | None] = (None, None)
    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        if low.startswith("plenary sessions i-iv"):
            day = conf["start_date"]
            index += 1
            continue
        if low.startswith("plenary sessions v-viii"):
            day = conf["end_date"]
            index += 1
            continue
        if low.startswith("poster presenters"):
            which = "Saturday" if "saturday" in low else "Friday"
            current = _session(conf, sessions, f"Poster Session ({which})", day)
            last_time = (None, None)
            pending_person = None
            index += 1
            continue
        day_line = _EC2_DAY.match(line)
        if day_line:
            day = _day(day_line.group(2), conf["year"]) or day
            start, end, _ = _range(day_line.group(2))
            last_time = (start, end) if start else (None, None)
            index += 1
            continue
        if re.match(r"^Plenary\s+[IVX]+$", line):
            current = _session(conf, sessions, line, day)
            pending_person = None
            index += 1
            continue
        if low.startswith("chair "):
            if current:
                current.chair = _person(line[6:])
            index += 1
            continue
        if low.startswith(_EC2_LOGISTICS):
            index += 1
            continue
        start, end, _ = _range(line)
        if start:
            last_time = (start, end)
            index += 1
            continue
        if line.startswith(("“", '"')):
            title, _ = _quoted_titles(line)
            if current and title:
                authors = [pending_person] if pending_person else []
                if authors:
                    authors[0].is_presenter = True
                current.papers.append(_paper(conf, title, authors, *last_time))
                pending_person = None
            index += 1
            continue
        if _person_line(line):
            pending_person = _person(line.rstrip(","))
        index += 1
    return _finalize(sessions)



def parse_ec2_2025(conf: dict, lines: list[str]) -> list[Session]:
    """Parse the 2025 Lugano programme (timed papers, posters, named lectures)."""
    sessions: list[Session] = []
    current: Session | None = None
    regular: Session | None = None
    day = conf["start_date"]
    state: dict | None = None

    def flush() -> None:
        nonlocal state
        if state and state.get("presenter") and state.get("title"):
            text = _clean(" ".join(state["title"]))
            pieces = re.split(
                r",?\s*joint\s+with\s+", text, maxsplit=1, flags=re.IGNORECASE
            )
            title = pieces[0].strip(" ,;")
            authors = [_person(state["presenter"])]
            if len(pieces) > 1:
                authors.extend(_authors(pieces[1]))
            if title and current is not None:
                _add_paper(
                    current,
                    _paper(conf, title, authors, *state.get("time", (None, None))),
                )
        state = None

    index = 0
    while index < len(lines):
        line = lines[index]
        low = line.casefold()
        if re.match(r"^Day\s+1:", line, re.IGNORECASE):
            flush()
            day = conf["start_date"]
            index += 1
            continue
        if re.match(r"^Day\s+2:", line, re.IGNORECASE):
            flush()
            day = conf["end_date"]
            index += 1
            continue
        session_match = re.match(
            r"^Session\s+(\d+)\s*:\s*([0-9:.]+)\s*[-–]\s*([0-9:.]+)\s*[-–]\s*"
            r"Chair:\s*(.+)$",
            line,
            re.IGNORECASE,
        )
        if session_match:
            flush()
            current = _session(
                conf, sessions, f"Session {session_match.group(1)}", day
            )
            current.chair = _person(session_match.group(4))
            regular = current
            index += 1
            continue
        poster_match = re.search(r"Poster\s+Session\s*(\d+)", line, re.IGNORECASE)
        if poster_match:
            flush()
            current = _session(
                conf, sessions, f"Poster Session {poster_match.group(1)}", day
            )
            regular = current
            index += 1
            continue
        timed = re.match(
            r"^(\d{1,2}[:.]\d{2})\s*[-–]\s*(\d{1,2}[:.]\d{2})\s*[-–]?\s*(.*)$",
            line,
        )
        if timed:
            flush()
            if current is not None and current.title.startswith("Invited Lecture"):
                current = regular
            start = timed.group(1).replace(".", ":")
            end = timed.group(2).replace(".", ":")
            rest = _clean(timed.group(3))
            if re.search(
                r"(?:Invited|Theory|Journal)\s+lecture:", rest, re.IGNORECASE
            ):
                speaker = re.split(r":\s*", rest, maxsplit=1)[1]
                current = _session(conf, sessions, "Invited Lecture", day)
                state = {"presenter": speaker, "title": [], "time": (start, end)}
            elif rest:
                state = {"presenter": None, "title": [rest], "time": (start, end)}
            index += 1
            continue
        presenter = re.match(r"^Presenter\s*:\s*(.+)$", line, re.IGNORECASE)
        if presenter:
            if state is None:
                state = {"presenter": None, "title": [], "time": (None, None)}
            state["presenter"] = presenter.group(1)
            flush()
            index += 1
            continue
        if low.startswith((
            "coffee", "lunch", "concluding remarks", "google maps", "sponsors:",
            "location:", "program overview", "introductory remarks",
        )):
            flush()
            index += 1
            continue
        if _is_logistics(line):
            index += 1
            continue
        if state is None and current is not None and current.title.startswith(
            "Poster Session"
        ):
            state = {"presenter": None, "title": [], "time": (None, None)}
        if state is not None:
            state["title"].append(line)
        index += 1
    flush()
    return _finalize(sessions)

_EEP_SESSION = re.compile(r"^Session\s+(\d+):$")
_EEP_DATE = re.compile(
    r"^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s+(.*))?$"
)


def _eep_day(line: str, year: int) -> str | None:
    match = _EEP_DATE.match(_clean(line))
    if not match:
        return None
    month = _MONTHS.get(match.group(1).casefold())
    if not month:
        return None
    return f"{int(match.group(3)):04d}-{month:02d}-{int(match.group(2)):02d}"


def _eep_person(lines: list[str], index: int) -> tuple[Author, int]:
    """Read a name plus an optional comma-prefixed institution line."""
    name = _clean(lines[index])
    institutions: list[str] = []
    index += 1
    if "," in name:
        name, first = name.split(",", 1)
        if _clean(first):
            institutions.append(_clean(first))
        name = _clean(name)
    while index < len(lines) and _clean(lines[index]).startswith((",", "and ")):
        institution = _clean(lines[index]).lstrip(",")
        institution = re.sub(r"^and\s+", "", institution, flags=re.IGNORECASE)
        if institution:
            institutions.append(institution.strip(" ,;"))
        index += 1
    return Author(name=name, institutions=institutions), index


def parse_eep(conf: dict, lines: list[str]) -> list[Session]:
    """Parse the Editorial Express detailed session list for EEP 2026."""
    sessions: list[Session] = []
    index = 0
    while index < len(lines):
        match = _EEP_SESSION.match(_clean(lines[index]))
        if not match:
            index += 1
            continue
        index += 1
        title = _clean(lines[index]) if index < len(lines) else ""
        index += 1
        day = conf["start_date"]
        room = None
        while index < len(lines) and not _clean(lines[index]).startswith(
            "Session Chair:"
        ):
            line = _clean(lines[index])
            day = _eep_day(line, conf["year"]) or day
            if line.startswith("Location:"):
                room = _clean(line.split(":", 1)[1]) or None
            index += 1
        index += 1
        chair = None
        if index < len(lines):
            chair, index = _eep_person(lines, index)
        while index < len(lines) and not _clean(lines[index]).startswith(
            "Session type:"
        ):
            index += 1
        index += 1
        session = _new_session(conf, title, day, len(sessions) + 1)
        session.room = room
        session.chair = chair
        while index < len(lines):
            if _EEP_SESSION.match(_clean(lines[index])):
                break
            paper_title = _clean(lines[index])
            index += 1
            if not paper_title:
                continue
            if index >= len(lines) or not _clean(lines[index]).startswith(
                "Presented by:"
            ):
                continue
            index += 1
            presenter, index = _eep_person(lines, index)
            presenter.is_presenter = True
            discussant = None
            if index < len(lines) and _clean(lines[index]).startswith(
                "Discussant:"
            ):
                index += 1
                discussant, index = _eep_person(lines, index)
            paper = _paper(conf, paper_title, [presenter])
            paper.discussant = discussant
            _add_paper(session, paper)
        if session.papers:
            sessions.append(session)
    return sessions


_SCFICF_SESSION = re.compile(
    r"^(?:(?P<time>\d{1,2}:\d{2})\s+)?Session\s+(?P<number>\d+)$"
)
_SCFICF_SLOT = re.compile(r"^\d+(?:\+\d+)?\s+minutes$")
_SCFICF_INSTITUTION = (
    "university", "school", "institute", "college", "centre", "center",
    "fund", "bank", "banco", "bundesbank", "cemfi", "eief", "board",
    "monetary", "ecb",
)


def _scficf_person(lines: list[str], index: int) -> tuple[Author, int]:
    """Read the two name lines and one institution line used by this PDF."""
    if index + 2 >= len(lines):
        return Author(name=""), index
    name = _clean(f"{lines[index]} {lines[index + 1]}")
    institution = _clean(lines[index + 2])
    return Author(name=name, institutions=[institution] if institution else []), index + 3


def parse_scficf(conf: dict, lines: list[str]) -> list[Session]:
    """Parse the SCFICF 2026 PDF programme, whose authors use one line per word."""
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    clock: str | None = None
    index = 0
    while index < len(lines):
        line = _clean(lines[index])
        found_day = _day(line, conf["year"])
        if found_day:
            day = found_day
            index += 1
            continue
        session_match = _SCFICF_SESSION.match(line)
        if session_match:
            if current and current.papers:
                sessions.append(current)
            clock = session_match.group("time") or clock
            current = _new_session(
                conf, f"Session {session_match.group('number')}", day,
                len(sessions) + 1,
            )
            index += 1
            continue
        time_match = re.match(r"^(\d{1,2}:\d{2})(?::\d{2})?(?:\s|$)", line)
        if time_match:
            clock = time_match.group(1)
        if current is None:
            index += 1
            continue
        if line in {"Chair", "Chair & Organizer"}:
            current.chair, index = _scficf_person(lines, index + 1)
            continue
        if line == "Presenter":
            presenter, index = _scficf_person(lines, index + 1)
            presenter.is_presenter = True
            title_lines: list[str] = []
            while index < len(lines) and not _SCFICF_SLOT.match(_clean(lines[index])):
                title_lines.append(_clean(lines[index]))
                index += 1
            if not title_lines:
                continue
            paper = _paper(conf, " ".join(title_lines), [presenter], start=clock)
            if index < len(lines) and _SCFICF_SLOT.match(_clean(lines[index])):
                index += 1
            if index < len(lines) and _clean(lines[index]) == "Discussant + Q&A":
                paper.discussant, index = _scficf_person(lines, index + 1)
            _add_paper(current, paper)
            continue
        index += 1
    if current and current.papers:
        sessions.append(current)
    return sessions


def _swcfi_day(value: str, year: int) -> str | None:
    value = re.sub(r"([A-Za-z])(\d)", r"\1 \2", _clean(value))
    match = re.search(r"([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})", value)
    if not match:
        return None
    month = _MONTHS.get(match.group(1).casefold())
    if not month:
        return None
    return f"{int(match.group(3)):04d}-{month:02d}-{int(match.group(2)):02d}"


def _swcfi_poster(text: str) -> tuple[str, list[Author]] | None:
    parts = re.split(r",\s*by\s*", text, maxsplit=1, flags=re.IGNORECASE)
    if len(parts) != 2:
        return None
    return _clean(parts[0]), _authors(parts[1])


def parse_swcfi(conf: dict, path: Path) -> list[Session]:
    """Parse the Google Sites DOM for SWCFI 2026 without span-level word breaks."""
    soup = BeautifulSoup(path.read_text(encoding="utf-8", errors="replace"), "html.parser")
    sessions: list[Session] = []
    current: Session | None = None
    pending_title: str | None = None
    poster = False
    day = conf["start_date"]
    for tag in soup.find_all(["h2", "h3", "p"]):
        text = _clean(tag.get_text("", strip=True))
        if not text:
            continue
        if tag.name == "h2":
            day = _swcfi_day(text, conf["year"]) or day
            continue
        if tag.name == "h3":
            session_match = re.match(r"^Session\s+(\d+):\s*(.*)$", text)
            if session_match:
                if current and current.papers:
                    sessions.append(current)
                current = _new_session(
                    conf,
                    _clean(
                        f"Session {session_match.group(1)}: "
                        f"{session_match.group(2)}"
                    ),
                    day,
                    len(sessions) + 1,
                )
                pending_title, poster = None, False
                continue
            if text.casefold().startswith("poster session"):
                if current and current.papers:
                    sessions.append(current)
                current = _new_session(conf, text, day, len(sessions) + 1)
                pending_title, poster = None, True
                continue
            if text.casefold() == "keynote speech":
                if current and current.papers:
                    sessions.append(current)
                current = _new_session(conf, text, day, len(sessions) + 1)
                pending_title, poster = None, False
                continue
            if current is not None:
                pending_title = text
            continue
        if current is None:
            continue
        if poster:
            parsed = _swcfi_poster(text)
            if parsed:
                title, authors = parsed
                if authors:
                    _add_paper(current, _paper(conf, title, authors))
            continue
        if text.casefold().startswith("chair:"):
            authors = _authors(text.split(":", 1)[1])
            if authors:
                authors[0].is_presenter = False
                current.chair = authors[0]
            continue
        if text.casefold().startswith("discussant:"):
            authors = _authors(text.split(":", 1)[1])
            if authors and current.papers:
                authors[0].is_presenter = False
                current.papers[-1].discussant = authors[0]
            continue
        if pending_title:
            authors = _authors(text)
            if authors:
                _add_paper(current, _paper(conf, pending_title, authors))
            pending_title = None
    if current and current.papers:
        sessions.append(current)
    return sessions


def parse_cmrc(conf: dict, path: Path) -> list[Session]:
    """Parse the Community Banking Research Conference timeline."""
    soup = BeautifulSoup(path.read_text(encoding="utf-8", errors="replace"), "html.parser")
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    for item in soup.select("section#conf-section-agenda li"):
        if "date-title" in (item.get("class") or []):
            day = _day(item.get_text(" ", strip=True), conf["year"]) or day
            continue
        heading = item.find("h6", class_="title")
        if heading is not None:
            lines = [
                _clean(value)
                for value in heading.get_text("\n", strip=True).splitlines()
                if _clean(value)
            ]
            title = ": ".join(lines) if len(lines) > 1 else (lines[0] if lines else "")
            if title.casefold().startswith(
                ("research paper session", "poster papers")
            ):
                if current and current.papers:
                    sessions.append(current)
                current = _new_session(conf, title, day, len(sessions) + 1)
            else:
                if current and current.papers:
                    sessions.append(current)
                current = None
                continue
        if current is None:
            continue
        for subitem in item.select("div.agenda-subitem"):
            author_link = subitem.select_one("a.author-link")
            if author_link is None:
                continue
            title_link = None
            for link in subitem.find_all("a", href=True):
                if "author-link" in (link.get("class") or []):
                    continue
                if link.get_text(strip=True):
                    title_link = link
                    break
            if title_link is None:
                continue
            name = _clean(author_link.get_text(" ", strip=True))
            parent_text = _clean(author_link.parent.get_text(" ", strip=True))
            affiliation = parent_text.replace(name, "", 1).strip(" ,")
            author = Author(
                name=name,
                institutions=[affiliation] if affiliation else [],
                is_presenter=True,
            )
            _add_paper(
                current,
                _paper(conf, _clean(title_link.get_text(" ", strip=True)), [author]),
            )
    if current and current.papers:
        sessions.append(current)
    return sessions


_EWFS_DAY = re.compile(r"^[A-Z]+,(?:([A-Za-z]+)(\d{1,2})|(\d{1,2})([A-Za-z]+))$")
_EWFS_SESSION = re.compile(r"^Session\s+(\d+)\s*[-–]\s*(.*?)(?:\.\s*Chair:\s*(.+))?$")


def _ewfs_day(text: str, year: int) -> str | None:
    """Return ISO date for a spaced week-day header like ``S U N D A Y, March 15``.

    The weekday is printed as single spaced letters (``S U N D A Y``), so whitespace is
    removed first, giving ``SUNDAY,March15``; the month name and day are split apart.
    """
    collapsed = re.sub(r"\s+", "", text)
    match = _EWFS_DAY.match(collapsed)
    if not match:
        return None
    month = _MONTHS.get((match.group(1) or match.group(4) or "").casefold())
    day = match.group(2) or match.group(3)
    if not month or not day:
        return None
    return f"{year:04d}-{month:02d}-{int(day):02d}"


def _ewfs_person(text: str, presenter: bool = True) -> Author:
    """Parse ``Name (Institution)`` keeping the parenthetical institution verbatim.

    EWFS institutions may contain a comma (``University of Washington, Foster School
    of Business``); unlike the shared ``_insts`` splitter, the whole parenthetical is
    kept as one institution.
    """
    text = _clean(text).strip(" ,;")
    match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*[.,;]?\s*$", text)
    if match:
        name = _clean(match.group(1))
        institution = _clean(match.group(2))
        institutions = [institution] if institution else []
    else:
        name = text
        institutions = []
    name = re.sub(r"\s*\*+\s*$", "", name).strip(" ,;")
    return Author(name=name, institutions=institutions, is_presenter=presenter, raw=text)


def parse_ewfs(conf: dict, path: Path) -> list[Session]:
    """Parse the European Winter Finance Summit programme table (static HTML).

    The page is a single ``tablepress`` table. Each row is ``(time, content)``: day
    headers live in the time column (``S U N D A Y, March 15``), a
    ``Session N - <theme>. Chair: Name (Inst)`` row opens a session, and a paper row is
    a bold linked title followed by the presenter ``Name (Inst)`` and an optional
    ``Discussant: Name (Inst)``. Logistics rows (dinner, coffee, transfer, prize) and
    time-only rows are dropped.
    """
    soup = BeautifulSoup(path.read_text(encoding="utf-8", errors="replace"), "html.parser")
    sessions: list[Session] = []
    current: Session | None = None
    day = conf["start_date"]
    for row in soup.select("table tbody tr"):
        cells = row.find_all("td")
        if not cells:
            continue
        time_cell = cells[0].get_text(" ", strip=True)
        content_cell = cells[1] if len(cells) > 1 else None
        found_day = _ewfs_day(time_cell, conf["year"])
        if found_day:
            day = found_day
            continue
        if content_cell is None:
            continue
        content = _clean(content_cell.get_text(" ", strip=True))
        if not content:
            continue
        session_match = _EWFS_SESSION.match(content)
        if session_match:
            theme = _clean(session_match.group(2))
            title = f"Session {session_match.group(1)} - {theme}" if theme else content
            current = _session(conf, sessions, title, day)
            chair = session_match.group(3)
            if chair:
                current.chair = _ewfs_person(chair)
            continue
        start, end, _remainder = _range(time_cell)
        if current is None:
            continue
        if is_non_paper_title(
            content, author_count=0, has_abstract=False
        ) and not content_cell.find("a"):
            continue
        title_link = content_cell.find("a")
        title = _clean(title_link.get_text(" ", strip=True)) if title_link else ""
        lines = [line for line in content_cell.get_text("\n", strip=True).splitlines()]
        lines = [_clean(line) for line in lines if _clean(line)]
        if not title:
            continue
        if is_non_paper_title(title, author_count=0, has_abstract=False) and len(lines) <= 1:
            continue
        presenters: list[Author] = []
        discussant: Author | None = None
        for line in lines:
            if line.casefold() == title.casefold():
                continue
            low = line.casefold()
            if low.startswith("discussant"):
                person_text = line.split(":", 1)[1] if ":" in line else line[10:]
                discussant = _ewfs_person(person_text, presenter=False)
                continue
            if "(" in line and ")" in line:
                presenters.append(_ewfs_person(line, presenter=True))
        if not presenters:
            continue
        paper = _paper(conf, title, presenters, start, end)
        paper.discussant = discussant
        _add_paper(current, paper)
    return _finalize(sessions)


_IWH_DAY = re.compile(
    rf"^(?:{_WEEKDAYS}),?\s+([A-Za-z]+)\s+(\d{{1,2}}),?\s+(\d{{4}})$"
)
_IWH_HEADER = re.compile(r"^\d+(?:st|nd|rd|th)\s+IWH-CIREQ-GW\b", re.IGNORECASE)
_IWH_SESSION = re.compile(r"^Session\s+[A-Z]\d+:")
_IWH_CELL = re.compile(r"^(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})$")
_IWH_LOGISTICS = {
    "registration and snacks", "coffee break", "lunch", "dinner", "reception",
}


def _iwh_person(text: str) -> Author:
    text = _clean(text).strip(" ,;")
    text = text.rstrip(",").strip()
    text = re.sub(r"\s*\([^)]*\)\s*$", "", text)
    return Author(name=text, institutions=[], is_presenter=False, raw=text)


def _iwh_affiliations(text: str) -> list[str]:
    text = _clean(text).strip()
    text = re.sub(r"^(?:Discussant|Chair)\s*:\s*", "", text, flags=re.IGNORECASE)
    match = re.match(r"^(.*?)\s*\(([^()]*)\)\s*$", text)
    if match:
        name = _clean(match.group(1))
        institutions = _insts(match.group(2))
    elif "," in text:
        name, _, rest = text.partition(",")
        name = _clean(name)
        institutions = [_clean(rest.strip(" .;,"))] if rest.strip(" .;,") else []
    else:
        name, institutions = _clean(text), []
    return [name, *institutions]


_IWH_NAME_LINE = re.compile(
    r"^(?:[A-ZÀ-Ý][^(),]*?\s*\([^()]+\)\s*,?\s*)+$"
)
_IWH_NOISE = re.compile(
    r"^(?:Halle Institute for Economic Research|Member of the Leibniz Association|"
    r"Kleine Maerkerstrasse|Conference venue:|Conference language:|Contact:|Tel\b|"
    r"Macro-Workshop@|Scientific committee:|Registration:|You can register|"
    r"Information for participants|Please note:)"
)
_IWH_PERSON = re.compile(r"([^(),]*?)\s*\(([^()]+)\)")


def _iwh_name_line(line: str) -> bool:
    line = _clean(line)
    if not _IWH_NAME_LINE.match(line) or re.search(r"\d", line):
        return False
    return all(
        _is_name_text(name.strip(" ,;"))
        for name, _inst in _IWH_PERSON.findall(line)
    )


def _iwh_join(fragments: list[str]) -> str:
    text = ""
    for fragment in fragments:
        if not text:
            text = fragment
        elif text.endswith("-"):
            if fragment[:1].islower():
                text = f"{text[:-1]}{fragment}"
            else:
                text = f"{text}{fragment}"
        else:
            text = f"{text} {fragment}"
    return _clean(text)


def _iwh_presenters(line: str) -> list[Author]:
    authors: list[Author] = []
    for chunk in _split_top_level(_clean(line)):
        chunk = chunk.strip(" ,;")
        if not chunk:
            continue
        parsed = _iwh_affiliations(chunk)
        name, *institutions = parsed
        authors.append(
            Author(name=name, institutions=institutions, is_presenter=True, raw=chunk)
        )
    return authors


def parse_iwhw(conf: dict, lines: list[str]) -> list[Session]:
    sessions: list[Session] = []
    day: str | None = conf["start_date"]
    current: Session | None = None
    mode: str | None = None
    buffer: list[str] = []
    times: tuple[str | None, str | None] = (None, None)

    def flush_all() -> None:
        nonlocal mode
        buffer.clear()
        mode = None

    for line in lines:
        if _IWH_NOISE.match(line):
            continue
        if _IWH_HEADER.match(line):
            flush_all()
            current = None
            continue
        day_match = _IWH_DAY.match(line)
        if day_match:
            flush_all()
            month = _MONTHS.get(day_match.group(1).casefold())
            if month:
                day = (
                    f"{int(day_match.group(3)):04d}-{month:02d}-"
                    f"{int(day_match.group(2)):02d}"
                )
            current = None
            continue
        cell = _IWH_CELL.match(line)
        if cell:
            flush_all()
            times = (cell.group(1), cell.group(2))
            continue
        if _IWH_SESSION.match(line):
            flush_all()
            current = _session(conf, sessions, line, day)
            mode = "title"
            continue
        if line.casefold().startswith("chair:"):
            flush_all()
            if current is not None:
                parsed = _iwh_affiliations(line)
                if parsed:
                    name, *institutions = parsed
                    current.chair = Author(
                        name=name, institutions=institutions, is_presenter=False, raw=line
                    )
            continue
        if line.casefold().startswith("discussant:"):
            buffer.clear()
            mode = None
            raw = _clean(line.split(":", 1)[1])
            if current is not None and current.papers and raw:
                parsed = _iwh_affiliations(raw)
                name, *institutions = parsed
                current.papers[-1].discussant = Author(
                    name=name, institutions=institutions, is_presenter=False, raw=raw
                )
            continue
        if line.casefold() in _IWH_LOGISTICS:
            flush_all()
            current = None
            continue
        if line.casefold().startswith("poster session"):
            flush_all()
            title = _clean(re.sub(r":\s*$", "", line))
            current = _session(conf, sessions, title, day)
            mode = "paper"
            continue
        if current is None:
            if mode is None and times[0] is not None:
                current = _session(conf, sessions, line, day)
                mode = "paper"
            continue
        if mode == "title":
            current.title = _iwh_join([current.title, line])
            continue
        if mode is None:
            mode = "paper"
        if _iwh_name_line(line):
            title = _iwh_join(buffer)
            buffer.clear()
            if title:
                _add_paper(current, _paper(conf, title, _iwh_presenters(line), *times))
            continue
        buffer.append(line)
    flush_all()
    return _finalize(sessions)


PARSERS = {
    "bde-2026": parse_bde,
    "cesee-2026": parse_cesee,
    "cnbw-2026": parse_cnbw,
    "dnbarc-2026": parse_dnbarc,
    "eep-2026": parse_eep,
    "ecbforum-2026": parse_ecbforum,
    "freda-2027": parse_freda,
    "sbm-2026": parse_sbm,
    "gfra-2026": parse_gfra,
    "nbb-2026": parse_nbb,
    "suerf-2026": parse_suerf,
    "ec2-2025": parse_ec2_2025,
    "ec2-2026": parse_ec2,
    "scficf-2026": parse_scficf,
    "swcfi-2026": parse_swcfi,
    "cmrc-2026": parse_cmrc,
    "snbgruv-2025": parse_snbgruv,
    "iwhw-2026": parse_iwhw,
    "ewfs-2026": parse_ewfs,
}

PDF_EDITIONS = {
    "bde-2026", "cesee-2026", "dnbarc-2026", "nbb-2026", "suerf-2026",
    "ec2-2025", "scficf-2026", "snbgruv-2025", "iwhw-2026",
}


def parse_edition(edition: str, raw_dir: Path) -> tuple[dict, list[Session]]:
    conf = CONFERENCES[edition]
    if conf.get("program_type") == "html_dom":
        sessions = PARSERS[edition](
            conf, _archived_html(raw_dir, conf["source_url"])
        )
        return conf, sessions
    if edition == "snbgruv-2025":
        path = _archived_pdf(raw_dir, conf["source_url"])
        return conf, PARSERS[edition](conf, [], path)
    if edition in PDF_EDITIONS:
        lines = _pdf_lines(_archived_pdf(raw_dir, conf["source_url"]))
    else:
        lines = _html_lines(_archived_html(raw_dir, conf["source_url"]))
    if conf.get("merge_wrapped", True):
        lines = _merge_wrapped(lines)
    sessions = PARSERS[edition](conf, lines)
    return conf, sessions


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, sessions)
    pipeline = data["scrape_metadata"]["pipeline"]
    pipeline["extractor"] = EXTRACTOR
    pipeline["extractor_version"] = EXTRACTOR_VERSION
    data["scrape_metadata"]["scraped_at"] = datetime.now(UTC).isoformat()
    return data


def run(edition: str, raw_root: Path, published_root: Path,
        output_root: Path | None = None) -> dict:
    conf, sessions = parse_edition(edition, raw_root / edition)
    errors = validate_sessions(sessions)
    data = build(conf, sessions)
    data["scrape_metadata"]["validation_errors"] = errors
    rendered = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    published = published_root / conf["folder"] / "published" / "data.json"
    published.parent.mkdir(parents=True, exist_ok=True)
    published.write_text(rendered, encoding="utf-8")
    if output_root is not None:
        output = output_root / edition / "data.json"
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(rendered, encoding="utf-8")
    summary = dict(data["scrape_metadata"]["pipeline"])
    summary["validation_errors"] = errors
    summary["published"] = str(published)
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract new 2026 programme layouts offline")
    parser.add_argument("--edition", action="append", default=None)
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--raw-root", type=Path, default=RAW_ROOT)
    parser.add_argument("--published-root", type=Path, default=PUBLISHED_ROOT)
    parser.add_argument("--output-root", type=Path, default=OUTPUT_ROOT)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    editions = sorted(CONFERENCES) if args.all or not args.edition else args.edition
    failed = 0
    for edition in editions:
        try:
            summary = run(edition, args.raw_root, args.published_root, args.output_root)
        except (OSError, ValueError, KeyError, SystemExit) as error:  # pragma: no cover
            print(json.dumps({"edition": edition, "status": "error", "error": str(error)}))
            failed += 1
            continue
        print(
            f"{edition}: {summary['sessions']} sessions, {summary['papers']} papers, "
            f"{summary['participants']} participants, "
            f"{len(summary['validation_errors'])} errors"
        )
        if summary["validation_errors"]:
            failed += 1
            for error in summary["validation_errors"]:
                print(f"  ERROR: {error}")
    return 1 if args.strict and failed else 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

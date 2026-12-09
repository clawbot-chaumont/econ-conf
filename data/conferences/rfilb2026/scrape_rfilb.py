#!/usr/bin/env python3
"""RFILB (Financial Risks International Forum) 2026 programme scraper.

Parses the archived official programme page
(``data/raw/rfilb-2026/program-20260517.html``, a Wayback Machine capture of
https://www.risks-forum.org/PROGRAM taken while the 2026 programme was live) and
writes ``data/conferences/rfilb2026/published/data.json`` in the uniform
published envelope consumed by ``extract.adapters``.

Unlike the previous scrapers this keeps **per-author affiliations**: every
programme line lists authors as ``Name, Institution, Name, Institution, and
Name, Institution`` and the affiliations are split out and attached both to the
paper authors and to the top-level ``participants`` list.
"""
from __future__ import annotations

import argparse
import html
import json
import re
from collections import OrderedDict
from pathlib import Path

DEFAULT_HTML = Path("data/raw/rfilb-2026/program-20260517.html")
DEFAULT_OUT = Path("data/conferences/rfilb2026/published/data.json")
SOURCE_URL = "https://www.risks-forum.org/PROGRAM"

PARTICLES = {
    "DE", "VAN", "VON", "DER", "DEN", "DA", "DI", "DU", "LA", "LE", "DEL",
    "DOS", "DAS", "BEN", "AL", "EL", "UL", "ST", "OF", "THE", "LY", "Y", "MUNI",
}

# Words that mark a segment as an institution rather than a personal name.
INST_WORDS = {
    "universite", "university", "school", "business", "college", "institute",
    "institut", "department", "centre", "center", "research", "paris", "london",
    "cepr", "ensae", "cnrs", "crest", "ip", "dauphine", "psl", "saclay", "escp",
    "edhec", "cnam", "bnp", "amundi", "bank", "group", "economics", "management",
    "polytechnique", "ens", "normale", "superieure", "acpr", "banque", "france",
    "stem", "sciences", "po", "heg", "eth", "turino", "grp", "usa", "bureau",
    "lausanne", "turin", "york", "cambridge", "oxford",
}


def _text(fragment: str) -> str:
    fragment = re.sub(r"<br\s*/?>", "\n", fragment)
    fragment = re.sub(r"<[^>]+>", " ", fragment)
    fragment = html.unescape(fragment)
    fragment = fragment.replace("\xa0", " ").replace("\u2019", "'")
    fragment = fragment.replace("\u2018", "'").replace("\u201c", '"')
    fragment = fragment.replace("\u201d", '"').replace("\u2013", "-")
    fragment = fragment.replace("\u2014", "-")
    fragment = re.sub(r"[ \t]+", " ", fragment)
    fragment = re.sub(r"\n\s*\n+", "\n", fragment)
    return fragment.strip()


def _letters(value: str) -> str:
    return re.sub(r"[^A-Za-z\u00c0-\u00ff]", "", value)


def _is_upper(token: str) -> bool:
    letters = _letters(token)
    if len(letters) < 2:
        return False
    return sum(ch.isupper() for ch in letters) / len(letters) >= 0.85


def _is_title(token: str) -> bool:
    letters = _letters(token)
    if not letters:
        return False
    return letters[0].isupper() and not _is_upper(token)


def _is_name(segment: str) -> bool:
    text = segment.strip().strip(",").strip()
    if not text or len(text) > 60 or re.search(r"\d", text):
        return False
    tokens = text.split()
    if len(tokens) < 2:
        return False
    if not _is_upper(tokens[-1]):
        return False
    lowered = {_letters(tok).lower() for tok in tokens}
    if lowered & (INST_WORDS - PARTICLES):
        return False
    for token in tokens[:-1]:
        upper = _letters(token).upper()
        if upper in PARTICLES:
            continue
        letters = _letters(token)
        if len(letters) >= 2 and _is_upper(token) and len(lowered) > 1:
            continue
        if not _is_title(token) and not token.startswith("("):
            return False
    return True


GLUED_NAME = re.compile(
    r"^(?P<name>[A-Z][\w'.-]*(?: (?:[A-Z][\w'.-]*|[A-Za-z]\.))* [A-Z][A-Z-]{1,}) (?P<org>.+)$"
)
_ORG_TAIL_HINT = (
    "University", "Universit", "School", "Institut", "College", "Board", "Bank",
    "Centre", "Center", "Council", "Foundation", "Agency", "Bureau",
)


def _split_segments(line: str) -> list[str]:
    line = re.split(r"\s+Discussan", line, flags=re.I)[0]
    line = re.split(r"\n", line)[0].strip().rstrip(".?").strip()
    line = re.sub(r"\s+and\s+", " \x00 ", line)
    line = re.sub(r"\s+et\s+", " \x00 ", line, flags=re.I)
    parts: list[str] = []
    for chunk in line.split("\x00"):
        for piece in chunk.split(","):
            piece = piece.strip()
            if not piece or piece.lower() == "and":
                continue
            glued = GLUED_NAME.match(piece)
            if glued and any(hint in glued.group("org") for hint in _ORG_TAIL_HINT):
                parts.append(glued.group("name").strip())
                parts.append(glued.group("org").strip())
            else:
                parts.append(piece)
    return parts


def _split_authors(line: str) -> list[tuple[str, str]]:
    authors: list[tuple[str, str]] = []
    current: str | None = None
    aff: list[str] = []
    for piece in _split_segments(line):
        if _is_name(piece):
            if current is not None:
                authors.append((current, ", ".join(aff).strip()))
            current = piece
            aff = []
        elif current is not None:
            aff.append(piece)
    if current is not None:
        authors.append((current, ", ".join(aff).strip()))
    return authors


TITLE_RE = re.compile(
    r'-\s*["\u201c]\s*(.+?)\s*["\u201d]?\s*[?.]?\s*\n\s*(.+?)'
    r'(?=\n\s*-\s*["\u201c]|\n\s*Discuss|\Z)',
    re.S,
)

BLOCK_STOPS = (
    "\n 17:00", "\n 17:30", "\n 19:00", "\n 12:30", "\n 13:00", "\n 14:15",
    "\n 15:30", "\n 16:00", "\n 18:00", "\n 8:30", "\n 09:00", "\n 10:15",
    "\n 10:30", "\n PARALLEL", "\n POSTER", "\n COFFEE", "\nABOUT THE ORGANISATION",
    "\n EIF", "\n 08:30",
)


def _block_for(text: str, start: int, end: int) -> str:
    block = text[start:end]
    for stop in BLOCK_STOPS:
        idx = block.find(stop)
        if idx > 0:
            block = block[:idx]
    return block


def _clean_title(title: str) -> str:
    title = title.strip().rstrip(",").strip()
    title = title.strip('"\u201c\u201d').strip()
    return title


def _papers_in(block: str) -> list[dict]:
    papers: list[dict] = []
    for match in TITLE_RE.finditer(block):
        title = _clean_title(match.group(1))
        authors = _split_authors(match.group(2))
        if title and authors:
            papers.append({
                "title": title,
                "authors": [
                    {"name": name, "institutions": _insts(aff)}
                    for name, aff in authors
                ],
                "presenter": authors[0][0],
            })
    return papers


def _parallel_sessions(text: str) -> list[dict]:
    positions = [
        (m.start(), int(m.group(1)))
        for m in re.finditer(r"Parallel [Ss]ession (\d+)\s*[:\-]", text)
    ]
    by_number: "OrderedDict[int, list[dict]]" = OrderedDict()
    for index, (pos, number) in enumerate(positions):
        end = positions[index + 1][0] if index + 1 < len(positions) else len(text)
        papers = _papers_in(_block_for(text, pos, end))
        if papers:
            by_number.setdefault(number, []).extend(papers)
    sessions = []
    for number in sorted(by_number):
        dedup = OrderedDict()
        for paper in by_number[number]:
            dedup.setdefault(paper["title"].lower(), paper)
        sessions.append({
            "session_title": f"Session {number}",
            "papers": list(dedup.values()),
        })
    return sessions


POSTER_TITLE_RE = re.compile(
    r'(?:^|\n)\s*(?:-\s*)?["\u201c]\s*(.+?)\s*["\u201d]?\s*[?.]?\s*\n\s*([A-Z][^\n]+?)'
    r'(?=\n\s*-?\s*["\u201c]|\n\s*(?:Monday|Tuesday|19th|8:30|09:00)|\Z)',
    re.S,
)

_POSTER_STOPS = (
    "\n Tuesday", "\n Monday", "\n 19th", "\n 8:30", "\n 09:00", "\n 10:15",
    "\n 10:30", "\n 12:30", "\n PARALLEL", "\n Plenary", "\nPlenary",
)


def _posters(text: str) -> list[dict]:
    papers: list[dict] = []
    for hit in re.finditer(r'POSTER SESSION[^\n]*LA CORBEILLE', text, re.I):
        block = text[hit.end(): hit.end() + 2000]
        cuts = [block.find(stop) for stop in _POSTER_STOPS if block.find(stop) > 0]
        if cuts:
            block = block[: min(cuts)]
        for match in POSTER_TITLE_RE.finditer(block):
            title = _clean_title(match.group(1))
            if re.match(r"(Chair|Discussant)", match.group(2), re.I):
                continue
            authors = _split_authors(match.group(2))
            if title and authors and not re.match(r"(Chair|Discussant)", authors[0][0], re.I):
                papers.append({
                    "title": title,
                    "authors": [
                        {"name": name, "institutions": _insts(aff)}
                        for name, aff in authors
                    ],
                    "presenter": authors[0][0],
                })
    dedup = OrderedDict()
    for paper in papers:
        dedup.setdefault(paper["title"].lower(), paper)
    return list(dedup.values())


ORG_HINT = re.compile(
    r"(University|Universit|School|Institut|College|Board|Bank|Centre|Center|"
    r"Council|Foundation|Agency|Bureau|Fund|Institute|Autorit|Treasury|"
    r"Laboratoire|Research|Group|Firm)\b",
    re.I,
)


def _org_tail(affiliation: str) -> str:
    """Drop leading job-title phrases so only the organisation remains.

    Guest-speaker lines read like ``Name, Senior Associate Director, Division of
    International Finance, Federal Reserve Board`` or ``Name, Professor of
    Econometrics at Ca' Foscari University of Venice``; keep only the org phrase.
    """
    if " at " in affiliation:
        tail = affiliation.rsplit(" at ", 1)[1].strip()
        if ORG_HINT.search(tail):
            affiliation = tail
    segments = [seg.strip() for seg in affiliation.split(",") if seg.strip()]
    for index, segment in enumerate(segments):
        if ORG_HINT.search(segment):
            return ", ".join(segments[index:])
    return affiliation


_JUNK_INST = re.compile(
    r"^(?:Professor|Senior|Head|Chief|Director|Deputy|Division of|and$|"
    r"[A-Z][a-z]+ [A-Z][a-z]+$)"
)


def _is_junk_institution(value: str) -> bool:
    value = value.strip()
    if not value:
        return True
    return bool(_JUNK_INST.match(value))


def _insts(affiliation: str) -> list[str]:
    affiliation = affiliation.strip()
    if not affiliation or _is_junk_institution(affiliation):
        return []
    affiliation = re.sub(r",\s*Business School\b", " Business School", affiliation)
    affiliation = re.sub(r",\s*School\b", " School", affiliation)
    if ORG_HINT.search(affiliation):
        segments = [seg.strip() for seg in affiliation.split(",") if seg.strip()]
        kept = [
            seg for seg in segments
            if ORG_HINT.search(seg)
            or not re.fullmatch(r"[A-Z][\w'.-]*(?:[ -][A-Z][\w'.-]*)* [A-Z][a-z]+", seg)
        ]
        cleaned = ", ".join(kept)
        if cleaned and not _is_junk_institution(cleaned):
            return [cleaned]
    return [affiliation]


def _plenaries(text: str) -> list[dict]:
    out: list[dict] = []
    pattern = re.compile(
        r"Guest speaker\s*:?\s*(.+?)\s*\n\s*[\u201c\"](.+?)[\u201d\"]",
        re.S,
    )
    for match in pattern.finditer(text):
        speaker_line = match.group(1).strip()
        title = match.group(2).strip()
        people = _split_authors(speaker_line)
        cleaned = [(name, _org_tail(aff)) if aff else (name, aff) for name, aff in people]
        if cleaned and title:
            out.append({
                "session_title": f"Plenary - {title}",
                "papers": [{
                    "title": title,
                    "authors": [
                        {"name": name, "institutions": _insts(aff)}
                        for name, aff in cleaned
                    ],
                    "presenter": cleaned[0][0],
                }],
            })
    return out


def _fill_shared_affiliations(sessions: list[dict]) -> None:
    """Programme lines like "A, B, and C, Inst." share one trailing institution.

    When a paper lists some authors with an affiliation and others without, and
    the paper names exactly one distinct institution, the bare authors share it.
    """
    for session in sessions:
        for paper in session["papers"]:
            distinct = OrderedDict()
            for author in paper["authors"]:
                for inst in author["institutions"]:
                    distinct.setdefault(inst, None)
            if len(distinct) == 1:
                (shared,) = distinct
                for author in paper["authors"]:
                    if not author["institutions"]:
                        author["institutions"] = [shared]


def parse(html_text: str) -> dict:
    text = _text(html_text)
    poster_papers = _posters(text)
    sessions = _parallel_sessions(text)
    if poster_papers:
        sessions.append({"session_title": "Poster Session", "papers": poster_papers})
    sessions += _plenaries(text)
    _fill_shared_affiliations(sessions)
    participants: "OrderedDict[str, dict]" = OrderedDict()
    for session in sessions:
        for paper in session["papers"]:
            for author in paper["authors"]:
                name = author["name"]
                record = participants.setdefault(
                    name, {"name": name, "institutions": []}
                )
                if author["institutions"]:
                    for inst in author["institutions"]:
                        if inst not in record["institutions"]:
                            record["institutions"].append(inst)
    paper_count = sum(len(session["papers"]) for session in sessions)
    with_affiliation = sum(1 for row in participants.values() if row["institutions"])
    coverage = with_affiliation / len(participants) if participants else 0.0
    return {
        "conference": {
            "name": "Financial Risks International Forum (RFILB)",
            "short_name": "RFILB",
            "year": 2026,
            "start_date": "2026-03-30",
            "end_date": "2026-03-31",
            "location": "Paris, France",
            "conference_id": "conf_fedccb8240c551ba1a40",
        },
        "scrape_metadata": {
            "scraped_at": "2026-05-17T21:06:41",
            "source_url": SOURCE_URL,
            "program_available": True,
            "program_type": "web",
            "errors": [],
            "pipeline": {
                "extractor": "scrape_rfilb",
                "extractor_version": "1.0.0",
                "sessions": len(sessions),
                "papers": paper_count,
                "participants": len(participants),
                "affiliation_coverage": round(coverage, 4),
            },
        },
        "sessions": sessions,
        "participants": sorted(participants.values(), key=lambda row: row["name"]),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html", default=str(DEFAULT_HTML))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args(argv)
    data = parse(Path(args.html).read_text(encoding="utf-8", errors="replace"))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    papers = sum(len(s["papers"]) for s in data["sessions"])
    with_aff = sum(1 for p in data["participants"] if p["institutions"])
    print(
        f"wrote {out}: {len(data['sessions'])} sessions, {papers} papers, "
        f"{len(data['participants'])} participants ({with_aff} with institutions)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

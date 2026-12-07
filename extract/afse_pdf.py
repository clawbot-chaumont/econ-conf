"""AFSE annual congress programme extractor: offline parsing of the archived PDF.

The AFSE detailed programme is a grid PDF (one time band per page, up to eight
parallel sessions). Each paper is one text block whose spans are styled
consistently: the scheduled speaker is bold, their institution is italic and the
paper title is regular text. Session headings, room numbers and chairs are blocks
above the first paper row of each column.

This extractor reads only the archived PDF bytes in ``data/raw/<edition>/`` and
never opens a socket. It is registered as an explicit edition adapter because the
Sciencesconf HTML page for AFSE only links to the PDF; the HTML itself carries no
programme rows.
"""
from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path

from extract.document import Author, Document, Paper, Session

EXTRACTOR = "extract.afse_pdf"
EXTRACTOR_VERSION = "0.1.0"

ROOT = Path(__file__).resolve().parents[1]

_DAY_RE = re.compile(
    r"^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", re.IGNORECASE
)
_BAND_RE = re.compile(r"^parallel sessions\b", re.IGNORECASE)
_LOGISTICS_RE = re.compile(r"^(☕|🍽|•|\d{1,2}h\d{2}\b)")
_SESSION_TIME_RE = re.compile(r"(\d{1,2})h(\d{2})\s*[–-]\s*\d{1,2}h\d{2}")
_ROOM_RE = re.compile(r"\bRoom\s+([A-Za-z0-9][A-Za-z0-9\-]*)", re.IGNORECASE)
_CHAIR_RE = re.compile(r"\bChair\s*:\s*(.+)", re.IGNORECASE)
_AGORA_RE = re.compile(r"\bAgora\b", re.IGNORECASE)
_SPACE_RE = re.compile(r"\s+")
_HYPHEN_SUFFIX = ("-", "\u2010", "\u2013")


@dataclass(frozen=True)
class Span:
    """One styled text span inside a PDF block."""

    text: str
    bold: bool = False
    italic: bool = False


@dataclass(frozen=True)
class Block:
    """A PDF text block with its bounding box and styled spans."""

    x0: float
    y0: float
    x1: float
    y1: float
    spans: tuple[Span, ...]

    @property
    def text(self) -> str:
        return _clean(" ".join(span.text for span in self.spans))


def _clean(value: str) -> str:
    return _SPACE_RE.sub(" ", (value or "").replace("\xa0", " ")).strip()


def _join(parts: list[str] | tuple[str, ...]) -> str:
    """Join wrapped fragments, repairing hyphenated line breaks."""
    output = ""
    for raw in parts:
        fragment = _clean(raw)
        if not fragment:
            continue
        if not output:
            output = fragment
        elif output.endswith(_HYPHEN_SUFFIX):
            output += fragment
        else:
            output += " " + fragment
    return _clean(output)


def _split_block(block: Block) -> tuple[str, str, str] | None:
    """Return ``(name, institution, title)`` when the block is a paper row."""
    bold: list[str] = []
    italic: list[str] = []
    regular: list[str] = []
    for span in block.spans:
        if not span.text.strip():
            continue
        if span.bold:
            bold.append(span.text)
        elif span.italic:
            italic.append(span.text)
        else:
            regular.append(span.text)
    name = _join(bold)
    institution = _join(italic)
    title = _join(regular)
    if name and institution and title:
        return name, institution, title
    return None


def _column_centers(values: list[float]) -> list[float]:
    """Cluster block left edges into session columns."""
    ordered = sorted(values)
    clusters: list[list[float]] = []
    for value in ordered:
        if clusters and value - clusters[-1][-1] <= 40:
            clusters[-1].append(value)
        else:
            clusters.append([value])
    return [sum(cluster) / len(cluster) for cluster in clusters]


def _nearest_column(x: float, centers: list[float]) -> int:
    return min(range(len(centers)), key=lambda index: abs(x - centers[index]))


def _header_parts(blocks: list[Block]) -> tuple[str, str | None, str | None]:
    """Extract ``(title, room, chair)`` from the heading blocks of one column."""
    title_parts: list[str] = []
    room: str | None = None
    chair: str | None = None
    for block in sorted(blocks, key=lambda item: (item.y0, item.x0)):
        text = block.text
        if not text or _DAY_RE.match(text) or _BAND_RE.match(text) or _LOGISTICS_RE.match(text):
            continue
        if _split_block(block) is not None:
            continue
        match = _CHAIR_RE.search(text)
        if match:
            chair_text = _clean(match.group(1))
            room_match = _ROOM_RE.search(chair_text)
            if room_match and room is None:
                room = room_match.group(1)
            chair_text = _clean(_ROOM_RE.sub("", chair_text))
            if chair_text and chair is None:
                chair = chair_text.rstrip(" ,;")
            text = text[: match.start()]
        room_match = _ROOM_RE.search(text)
        if room_match:
            if room is None:
                room = room_match.group(1)
            text = _ROOM_RE.sub("", text)
        if _AGORA_RE.search(text) and room is None:
            room = "Agora"
        text = _AGORA_RE.sub("", text)
        fragment = _clean(text).strip(" ,;-–—|")
        if fragment:
            title_parts.append(fragment)
    title = _join(title_parts)
    return title, room, chair


def _band_block(blocks: list[Block]) -> Block | None:
    for block in blocks:
        if _BAND_RE.match(block.text):
            return block
    return None


def _band_start(blocks: list[Block]) -> str | None:
    band = _band_block(blocks)
    if band is None:
        return None
    match = _SESSION_TIME_RE.search(band.text)
    if match:
        return f"{int(match.group(1)):02d}:{match.group(2)}"
    return None


def _parse_page(blocks: list[Block]) -> list[Session]:
    papers: list[tuple[Block, str, str, str]] = []
    for block in blocks:
        parsed = _split_block(block)
        if parsed is not None:
            papers.append((block, *parsed))
    if not papers:
        return []

    centers = _column_centers([paper[0].x0 for paper in papers])
    grouped: dict[int, list[tuple[Block, str, str, str]]] = {
        index: [] for index in range(len(centers))
    }
    for paper in papers:
        grouped[_nearest_column(paper[0].x0, centers)].append(paper)

    start = _band_start(blocks)
    band = _band_block(blocks)
    band_top = band.y0 if band is not None else float("-inf")
    sessions: list[Session] = []
    for index in range(len(centers)):
        column_papers = sorted(grouped[index], key=lambda item: (item[0].y0, item[0].x0))
        if not column_papers:
            continue
        first_row = column_papers[0][0].y0
        header_blocks = [
            block
            for block in blocks
            if _nearest_column(block.x0, centers) == index
            and band_top <= block.y0 < first_row
            and _split_block(block) is None
        ]
        title, room, _chair = _header_parts(header_blocks)
        session_papers = [
            Paper(
                title=title_text,
                authors=[
                    Author(
                        name=name,
                        position=1,
                        affiliation_raw=institution,
                        is_presenter=True,
                    )
                ],
            )
            for _block, name, institution, title_text in column_papers
        ]
        sessions.append(
            Session(
                name=title or f"Session {len(sessions) + 1}",
                papers=session_papers,
                room=room,
                starts_at=start,
                ordinal=len(sessions) + 1,
            )
        )
    return sessions


def _blocks_from_page(page) -> list[Block]:
    blocks: list[Block] = []
    for raw in page.get_text("dict").get("blocks", []):
        lines = raw.get("lines")
        if not lines:
            continue
        spans: list[Span] = []
        for line in lines:
            for span in line.get("spans", []):
                text = span.get("text", "")
                if not text.strip():
                    continue
                font = str(span.get("font", "")).lower()
                flags = int(span.get("flags", 0))
                spans.append(
                    Span(
                        text=text,
                        bold="bold" in font or bool(flags & 16),
                        italic="italic" in font or bool(flags & 2),
                    )
                )
        if not spans:
            continue
        x0, y0, x1, y1 = raw["bbox"]
        blocks.append(Block(x0=x0, y0=y0, x1=x1, y1=y1, spans=tuple(spans)))
    return blocks


def parse_pdf(path: str | Path) -> list[Session]:
    """Parse an AFSE programme PDF into sessions, papers and presenters."""
    import pymupdf

    sessions: list[Session] = []
    with pymupdf.open(str(path)) as document:
        for page in document:
            page_sessions = _parse_page(_blocks_from_page(page))
            for session in page_sessions:
                session.ordinal = len(sessions) + 1
                sessions.append(session)
    return sessions


def _resolve_storage_path(storage_path: str) -> Path:
    candidate = Path(storage_path)
    if candidate.is_absolute() and candidate.is_file():
        return candidate
    for base in (Path.cwd(), ROOT):
        resolved = base / storage_path
        if resolved.is_file():
            return resolved
    return candidate


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str | None = None,
    **_ignored,
) -> Document:
    """Build the AFSE Document from its archived programme PDF."""
    row = connection.execute(
        "SELECT raw_file_id, storage_path FROM raw_file "
        "WHERE edition_id = ? AND (LOWER(COALESCE(content_type, '')) LIKE '%pdf%' "
        "OR LOWER(source_url) LIKE '%.pdf') ORDER BY byte_size DESC LIMIT 1",
        (edition_id,),
    ).fetchone()
    if row is None:
        raise ValueError(f"{edition_id}: no archived PDF raw file")
    path = _resolve_storage_path(row["storage_path"])
    if not path.is_file():
        raise ValueError(f"{edition_id}: archived PDF not found at {path}")
    sessions = parse_pdf(path)
    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from {path}")
    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=EXTRACTOR,
        extractor_version=EXTRACTOR_VERSION,
        raw_file_id=row["raw_file_id"],
        source_family=family or "sciencesconf",
    )


def main(argv: list[str] | None = None) -> int:
    import argparse
    import json

    parser = argparse.ArgumentParser(description="Parse the archived AFSE programme PDF.")
    parser.add_argument("--pdf", required=True, type=Path)
    args = parser.parse_args(argv)
    sessions = parse_pdf(args.pdf)
    papers = [paper for session in sessions for paper in session.papers]
    summary = {
        "sessions": len(sessions),
        "papers": len(papers),
        "authors": sum(len(paper.authors) for paper in papers),
        "authors_with_affiliation": sum(
            1
            for paper in papers
            for author in paper.authors
            if author.affiliation_raw
        ),
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

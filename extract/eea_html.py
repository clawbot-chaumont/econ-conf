"""EEA-ESEM congress programme extractor: offline parsing of archived session pages.

The congress published one HTML page per session. Each session page lists its
presenters in order (``td.speakers-content a``) and, under a "Papers" heading, one
``p.papers-syllabus`` per paper, *in the same presenter order*. The page repeats the
titles under a separate "Presentations" heading (and sometimes adds slide files such
as "Slides"), so only the "Papers" block is read; otherwise the count no longer
matches the presenter list.

Reading only the "Papers" block keeps a paper distinct from its author: a session
whose presenter is "Aurélien Espic" gets the real title ("The Micro-Aggregated
Phillips Curve"), never the presenter name. Sessions without a paper title (panels,
coffee breaks, welcome remarks) are dropped, so only actual papers remain.

This extractor reads only the archived HTML bytes in ``data/raw/<edition>/`` and
never opens a socket. Presenter affiliations are not on the session pages; they are
taken from the archived published JSON's ``participants`` list when one is present.
"""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

from bs4 import BeautifulSoup

from extract.document import Author, Document, Paper, Session

EXTRACTOR = "extract.eea_html"
EXTRACTOR_VERSION = "0.1.0"

ROOT = Path(__file__).resolve().parents[1]
_SPACE_RE = re.compile(r"\s+")
# Titles that are not papers but page furniture, if they ever reach the Papers block.
_NON_PAPER = re.compile(
    r"^(slides?|presentation|discussant|coffee( break)?|lunch( break)?|welcome( remarks)?|"
    r"opening( remarks)?|registration|discussion|q\s*&\s*a)$",
    re.IGNORECASE,
)


def _clean(value: str) -> str:
    return _SPACE_RE.sub(" ", (value or "").replace("\xa0", " ")).strip()


def _resolve_storage_path(storage_path: str) -> Path:
    candidate = Path(storage_path)
    if candidate.is_absolute() and candidate.is_file():
        return candidate
    for base in (Path.cwd(), ROOT):
        resolved = base / storage_path
        if resolved.is_file():
            return resolved
    return candidate


def _papers_block(soup: BeautifulSoup) -> list[str]:
    """Return the paper titles listed under the "Papers" heading, in order."""
    for header in soup.select("div.view-header"):
        heading = header.select_one("h2.papers-heading")
        if heading is None or _clean(heading.get_text()) != "Papers":
            continue
        container = header.parent
        if container is None:
            continue
        titles: list[str] = []
        for node in container.select("p.papers-syllabus"):
            title = _clean(node.get_text(" "))
            if title and not _NON_PAPER.match(title):
                titles.append(title)
        return titles
    return []


def _presenters(soup: BeautifulSoup) -> list[str]:
    """Return the session's presenters from the desktop table, in order."""
    table = soup.select_one("table:not(.mob-table) td.speakers-content")
    if table is None:
        table = soup.select_one("td.speakers-content")
    if table is None:
        return []
    return [_clean(anchor.get_text()) for anchor in table.select("a") if _clean(anchor.get_text())]


def _session_name(soup: BeautifulSoup, meta: dict) -> str:
    title = soup.select_one("h1")
    if title is not None and _clean(title.get_text()):
        return _clean(title.get_text())
    slug = str(meta.get("source_url") or "").rstrip("/").rsplit("/", 1)[-1]
    return slug.replace("-", " ").title() or "Session"


def _session_room(soup: BeautifulSoup) -> str | None:
    field = soup.select_one("div.field--name-field-physical-room")
    if field is not None and _clean(field.get_text()):
        return _clean(field.get_text())
    return None


def parse_page(path: Path, meta: dict, affiliations: dict[str, str | None]) -> Session | None:
    """Parse one archived session page into a :class:`Session` of papers."""
    soup = BeautifulSoup(path.read_text(encoding="utf-8", errors="replace"), "html.parser")
    titles = _papers_block(soup)
    if not titles:
        return None
    presenters = _presenters(soup)
    papers: list[Paper] = []
    for index, title in enumerate(titles):
        presenter = presenters[index] if index < len(presenters) else None
        authors: list[Author] = []
        if presenter:
            authors.append(
                Author(
                    name=presenter,
                    position=1,
                    affiliation_raw=affiliations.get(presenter),
                    is_presenter=True,
                )
            )
        papers.append(Paper(title=title, authors=authors))
    if not papers:
        return None
    return Session(
        name=_session_name(soup, meta),
        papers=papers,
        room=_session_room(soup),
    )


def parse_edition(raw_dir: Path, affiliations: dict[str, str | None]) -> list[Session]:
    """Parse every archived ``/sessions/`` page under ``raw_dir`` in URL order."""
    pages: list[tuple[str, Path, dict]] = []
    for meta_path in raw_dir.glob("*.meta.json"):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if "/sessions/" not in str(meta.get("source_url") or ""):
            continue
        html_path = meta_path.with_name(meta_path.name.replace(".meta.json", ".html"))
        if html_path.is_file():
            pages.append((str(meta["source_url"]), html_path, meta))
    sessions: list[Session] = []
    for _url, html_path, meta in sorted(pages, key=lambda item: item[0]):
        session = parse_page(html_path, meta, affiliations)
        if session is not None:
            session.ordinal = len(sessions) + 1
            sessions.append(session)
    return sessions


def _participant_affiliations(published: dict | None) -> dict[str, str | None]:
    if not published:
        return {}
    mapping: dict[str, str | None] = {}
    for participant in published.get("participants") or []:
        name = _clean(participant.get("name") or "")
        if not name:
            continue
        institutions = participant.get("institutions") or participant.get("institution")
        if isinstance(institutions, str):
            institutions = [institutions]
        cleaned = [value for value in (institutions or []) if value]
        mapping[name] = "; ".join(cleaned) if cleaned else None
    return mapping


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str | None = None,
    published_path: str | Path | None = None,
    **_ignored,
) -> Document:
    """Build the EEA Document from its archived session pages."""
    rows = connection.execute(
        "SELECT raw_file_id, storage_path FROM raw_file "
        "WHERE edition_id = ? AND source_url LIKE '%/sessions/%' "
        "AND LOWER(COALESCE(content_type, '')) LIKE '%html%'",
        (edition_id,),
    ).fetchall()
    if not rows:
        raise ValueError(f"{edition_id}: no archived session pages")
    published: dict | None = None
    if published_path and Path(published_path).is_file():
        published = json.loads(Path(published_path).read_text(encoding="utf-8"))
    affiliations = _participant_affiliations(published)
    raw_dir = _resolve_storage_path(rows[0]["storage_path"]).parent
    sessions = parse_edition(raw_dir, affiliations)
    if not sessions:
        raise ValueError(f"{edition_id}: no sessions parsed from {raw_dir}")
    seed_path = _resolve_storage_path(rows[0]["storage_path"])
    seed = next(
        (row["raw_file_id"] for row in rows if _resolve_storage_path(row["storage_path"]) == seed_path),
        rows[0]["raw_file_id"],
    )
    return Document(
        edition_id=edition_id,
        sessions=sessions,
        extractor_name=EXTRACTOR,
        extractor_version=EXTRACTOR_VERSION,
        raw_file_id=seed,
        source_family=family or "static_html",
    )


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Parse archived EEA-ESEM session pages.")
    parser.add_argument("--raw-dir", required=True, type=Path)
    parser.add_argument("--published", type=Path, default=None)
    args = parser.parse_args(argv)
    published = None
    if args.published and args.published.is_file():
        published = json.loads(args.published.read_text(encoding="utf-8"))
    sessions = parse_edition(args.raw_dir, _participant_affiliations(published))
    papers = [paper for session in sessions for paper in session.papers]
    print(
        json.dumps(
            {
                "sessions": len(sessions),
                "papers": len(papers),
                "authors": sum(len(paper.authors) for paper in papers),
                "authors_with_affiliation": sum(
                    1 for paper in papers for author in paper.authors if author.affiliation_raw
                ),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

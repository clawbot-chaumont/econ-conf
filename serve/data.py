"""Read-only aggregation over the canonical SQLite database.

Everything the site pre-computes is derived here, once, from
``data/conferences.sqlite``. Only approved affiliations
(``v_approved_match``) and current JEL heads (``v_current_paper_jel``) are used, so
the numbers match the CSV export exactly.
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from pathlib import Path

from schema.db import DEFAULT_DB_PATH


def connect(database: Path | str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    connection = sqlite3.connect(f"file:{Path(database)}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def level2(code: str | None) -> str | None:
    return code[:2] if code else None


@dataclass
class Paper:
    paper_id: str
    edition_id: str
    series_id: str
    year: int
    session_name: str
    title: str
    jel_letter: str | None = None
    jel_code: str | None = None
    jel_description: str | None = None
    institutions: set[str] = field(default_factory=set)
    authors: list[str] = field(default_factory=list)


@dataclass
class Institution:
    institution_id: str
    canonical_name: str
    ror_id: str | None
    country: str | None
    ror_status: str
    is_policy: bool


def load_institutions(connection: sqlite3.Connection) -> dict[str, Institution]:
    rows = connection.execute(
        "SELECT institution_id, canonical_name, ror_id, country, ror_status "
        "FROM institution"
    )
    result: dict[str, Institution] = {}
    for row in rows:
        name = row["canonical_name"] or ""
        result[row["institution_id"]] = Institution(
            institution_id=row["institution_id"],
            canonical_name=name,
            ror_id=row["ror_id"],
            country=row["country"],
            ror_status=row["ror_status"] or "unmatched",
            is_policy=is_policy_institution(name),
        )
    return result


_POLICY_MARKERS = (
    "central bank",
    "banco central",
    "banque de",
    "bundesbank",
    "bank of england",
    "federal reserve",
    "european central",
    "monetary fund",
    "bank for international settlements",
    "bis)",
    "international monetary",
    "world bank",
    "oecd",
    "ecb",
    "bank of canada",
    "reserve bank",
    "riksbank",
    "norges bank",
    "de nederlandsche bank",
    "banco de españa",
    "banco de portugal",
    "banca d'italia",
    "european investment bank",
    "european stability",
    "bank of japan",
    "swiss national bank",
)


def is_policy_institution(name: str) -> bool:
    lowered = name.casefold()
    return any(marker in lowered for marker in _POLICY_MARKERS)


def load_papers(connection: sqlite3.Connection) -> list[Paper]:
    paper_sql = (
        "SELECT p.paper_id, e.edition_id, e.series_id, e.year, s.name AS session_name, "
        "p.title "
        "FROM paper p JOIN session s ON s.session_id = p.session_id "
        "JOIN edition e ON e.edition_id = s.edition_id "
        "ORDER BY p.paper_id"
    )
    papers: dict[str, Paper] = {}
    for row in connection.execute(paper_sql):
        papers[row["paper_id"]] = Paper(
            paper_id=row["paper_id"],
            edition_id=row["edition_id"],
            series_id=row["series_id"],
            year=row["year"],
            session_name=row["session_name"] or "",
            title=row["title"] or "",
        )
    for row in connection.execute(
        "SELECT paper_id, letter, code, code_description FROM v_current_paper_jel"
    ):
        paper = papers.get(row["paper_id"])
        if paper is not None:
            paper.jel_letter = row["letter"]
            paper.jel_code = row["code"]
            paper.jel_description = row["code_description"]
    for row in connection.execute(
        "SELECT pa.paper_id, pa.author_name_raw FROM paper_author pa "
        "WHERE pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer') "
        "ORDER BY pa.paper_id, pa.position"
    ):
        paper = papers.get(row["paper_id"])
        if paper is not None and row["author_name_raw"]:
            paper.authors.append(row["author_name_raw"].strip())
    for row in connection.execute(
        "SELECT DISTINCT pa.paper_id, am.institution_id FROM v_approved_match am "
        "JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id "
        "WHERE am.institution_id IS NOT NULL "
        "  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))"
    ):
        paper = papers.get(row["paper_id"])
        if paper is not None:
            paper.institutions.add(row["institution_id"])
    return [papers[key] for key in sorted(papers)]


def load_editions(connection: sqlite3.Connection) -> list[dict]:
    return [
        dict(row)
        for row in connection.execute(
            "SELECT e.edition_id, e.series_id, e.year, e.status, e.city, e.country, "
            "e.start_date, e.end_date, e.program_url, e.website_url, "
            "e.host_institution, s.name AS series_name, s.short_name AS series_short "
            "FROM edition e JOIN series s ON s.series_id = e.series_id "
            "ORDER BY e.edition_id"
        )
    ]


def author_norm(name: str) -> str:
    import re
    import unicodedata

    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"[^a-z0-9]+", " ", text.casefold())
    return " ".join(text.split())

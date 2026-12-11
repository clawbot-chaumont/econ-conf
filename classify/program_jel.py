"""Optional program-supplied JEL hints.

Only the AEA 2026 program publishes JEL classifications on its paper pages. The
harvester reads the archived HTML, pairs each ``JEL Classifications`` block with
the nearest preceding paper title, and matches it to the database by title.
"""

from __future__ import annotations

import csv
import re
import unicodedata
from pathlib import Path

from classify.models import Paper

#: AEA editions whose archived pages carry a program JEL hint.
_AEA_EDITIONS = frozenset(
    {"aea-2023", "aea-2024", "aea-2025", "aea-2026", "aea-2027"}
)


def normalize_title(text: str | None) -> str:
    normalized = unicodedata.normalize("NFKD", text or "")
    normalized = "".join(ch for ch in normalized if unicodedata.category(ch) != "Mn")
    normalized = re.sub(r"[^a-z0-9]+", " ", normalized.lower())
    return re.sub(r"\s+", " ", normalized).strip()


def load_csv(path: Path | str) -> dict[str, tuple[str, str]]:
    """Read ``paper_id,jel`` rows into ``paper_id -> (jel, source)``."""
    hints: dict[str, tuple[str, str]] = {}
    with open(path, encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            paper_id = (row.get("paper_id") or "").strip()
            jel = (row.get("jel") or row.get("program_jel") or "").strip()
            if paper_id and jel:
                hints[paper_id] = (jel, str(path))
    return hints


def harvest_aea(raw_root: Path | str, papers: list[Paper]) -> dict[str, tuple[str, str]]:
    """Extract JEL hints from archived AEA paper pages and match them by title."""
    try:
        from bs4 import BeautifulSoup
    except ImportError as error:  # pragma: no cover - depends on optional extra
        raise RuntimeError(
            "BeautifulSoup is required for --harvest-aea (install the 'extract' extra)."
        ) from error

    root = Path(raw_root)
    by_title: dict[str, str] = {}
    editions: set[str] = set()
    for paper in papers:
        if paper.edition_id in _AEA_EDITIONS:
            by_title.setdefault(normalize_title(paper.title), paper.paper_id)
            editions.add(paper.edition_id)

    hints: dict[str, tuple[str, str]] = {}
    for edition_id in sorted(editions):
        for path in sorted((root / edition_id).glob("*.html")):
            soup = BeautifulSoup(path.read_bytes(), "html.parser")
            for block in soup.find_all("div", class_="jel-codes"):
                heading = block.find_previous("h3")
                title = heading.get_text(" ", strip=True) if heading else ""
                code = normalize_title(title)
                if not code or code not in by_title:
                    continue
                codes = re.findall(r"\b[A-Z]\d{1,2}\b", block.get_text(" ", strip=True))
                if codes:
                    hints[by_title[code]] = (", ".join(dict.fromkeys(codes)), "aea-web")
    return hints

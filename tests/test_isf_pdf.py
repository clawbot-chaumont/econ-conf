"""International Symposium on Forecasting (ISF) Book of Abstracts extractor."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import isf_pdf

ROOT = Path(__file__).resolve().parents[1]
RAW_2025 = ROOT / "data" / "raw" / "isf-2025"
RAW_2026 = ROOT / "data" / "raw" / "isf-2026"


@pytest.mark.parametrize(
    ("edition", "raw", "papers"),
    [("isf-2025", RAW_2025, 346), ("isf-2026", RAW_2026, 258)],
)
def test_isf_papers_and_presenter_only(edition, raw, papers, tmp_path):
    if not any(raw.glob("*.pdf")):
        pytest.skip(f"{edition} Book-of-Abstracts PDF not archived")
    published = tmp_path / "published" / "data.json"
    summary = isf_pdf.run(raw, tmp_path / "out", published, isf_pdf.CONFERENCES[edition])
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 1
    assert summary["papers"] == papers
    # Only presenters are recorded (co-authors are dropped); a talk given by two
    # people keeps both presenters on its single paper.
    assert summary["participants"] >= summary["papers"]

    assert summary["affiliation_coverage"] >= 0.98

    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "ISF"
    pipeline = data["scrape_metadata"]["pipeline"]
    assert pipeline["extractor"] == "extract.isf_pdf"
    for paper in data["sessions"][0]["papers"]:
        assert paper["title"].strip()
        assert paper["authors"]
        assert paper["presenter"] in paper["authors"]


def test_split_person_keeps_nested_institution():
    assert isf_pdf._split_person(
        "Thithuy Bui (University of Chinese Academy of Sciences (UCAS))"
    ) == ("Thithuy Bui", "University of Chinese Academy of Sciences (UCAS)")
    # A nickname parenthetical before the institution is removed from the name.
    assert isf_pdf._split_person(
        "Chenyu(Sev) Hou (Simon Fraser University)"
    ) == ("Chenyu Hou", "Simon Fraser University")
    assert isf_pdf._split_person("Aryan Manafi Neyazi") == ("Aryan Manafi Neyazi", None)
    assert isf_pdf._split_person("None") == ("", None)


@pytest.mark.skipif(not any(RAW_2026.glob("*.pdf")), reason="ISF 2026 PDF not archived")
def test_isf_2026_title_presenter_pairing_on_page():
    # The 2026 book detaches titles from abstracts but pairs by reading order within a
    # page; page 2 prints 3 abstracts whose titles are, in order, these three.
    import pymupdf

    path = isf_pdf._archived_pdf(RAW_2026, isf_pdf.CONFERENCES["isf-2026"]["source_url"])
    page = pymupdf.open(path)[1]
    presenters, titles = isf_pdf._page_groups(page)
    assert len(presenters) == 3
    assert titles == isf_pdf._collapse_overflow(titles, 3)
    assert titles[0].startswith("MoiraiAgent")
    assert "Gerald Woo" in presenters[1]
    assert titles[1].startswith("Deploying Time Series Foundation Models")

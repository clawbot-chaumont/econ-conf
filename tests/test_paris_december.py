"""Paris December Finance Meeting (PDFM) 2026 extractor from the archived programme."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import paris_december

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "pdfm2026"


@pytest.mark.skipif(not any(RAW.glob("*.htm*")), reason="PDFM page not archived")
def test_pdfm_sessions_papers_and_presenters(tmp_path):
    published = tmp_path / "published" / "data.json"
    summary = paris_december.run(RAW, tmp_path / "out", published)
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 24
    assert summary["papers"] == 78
    assert summary["affiliation_coverage"] >= 0.9

    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "PDFM"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.paris_december"
    assert all(s["date"] == "2026-12-17" for s in data["sessions"])

    papers = [p for s in data["sessions"] for p in s["papers"]]
    for paper in papers:
        assert paper["presenter"]
        assert paper["presenter"] in paper["authors"]


@pytest.mark.skipif(not any(RAW.glob("*.htm*")), reason="PDFM page not archived")
def test_pdfm_presenter_order_insensitive_match():
    document = paris_december._archived_html(RAW).read_text(encoding="utf-8")
    sessions = paris_december.parse_html(document, paris_december.CONFERENCE)
    first = sessions[0].papers[0]
    # "Ma Hao" listed, presenter given as "Hao Ma" — deduped, single presenter.
    presenters = [a.name for a in first.authors if a.is_presenter]
    assert len(presenters) == 1
    assert len(first.authors) == 3

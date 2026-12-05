"""ACMRF (FRBSF Conference on Macro-Finance Research) 2026 extractor."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import frbsf

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "ac-mfr"


@pytest.mark.skipif(not any(RAW.glob("*.html")), reason="ACMRF source not archived")
def test_acmfr_sessions_papers_and_presenters(tmp_path):
    published = tmp_path / "published" / "data.json"
    summary = frbsf.run(RAW, tmp_path / "out", published)
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 3
    assert summary["papers"] == 7
    assert summary["affiliation_coverage"] == pytest.approx(1.0)

    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "ACMFR"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.frbsf"
    papers = [p for s in data["sessions"] for p in s["papers"]]
    for paper in papers:
        assert paper["presenter"]
        assert paper["presenter"] in paper["authors"]

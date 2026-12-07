"""German Finance Association (DGF) annual-meeting programme PDF extractor (GFA 2026)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import dgf_pdf

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "gfa2026"


@pytest.mark.skipif(not any(RAW.glob("*.pdf")), reason="GFA programme PDF not archived")
def test_gfa_sessions_papers_and_coverage(tmp_path):
    published = tmp_path / "published" / "data.json"
    summary = dgf_pdf.run(RAW, tmp_path / "out", published)
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 31
    assert summary["papers"] == 96
    # Every author carries an institution from the numbered legend or bare line.
    assert summary["affiliation_coverage"] >= 0.97

    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "GFA"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.dgf_pdf"
    assert {s["date"] for s in data["sessions"]} <= {"2026-09-24", "2026-09-25", "2026-09-26"}

    paper = data["sessions"][0]["papers"][0]
    assert paper["authors"]
    assert paper["presenter"] == paper["authors"][0]


@pytest.mark.skipif(not any(RAW.glob("*.pdf")), reason="GFA programme PDF not archived")
def test_gfa_discussants_are_parsed():
    sessions = dgf_pdf.parse_pdf(dgf_pdf._archived_pdf(RAW), dgf_pdf.CONFERENCE)
    discussants = [p.discussant for s in sessions for p in s.papers if p.discussant]
    assert len(discussants) >= 80
    assert all(d.name for d in discussants)

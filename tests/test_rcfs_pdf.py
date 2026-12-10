"""RCFS Winter Conference 2026 programme PDF extractor."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import rcfs_pdf

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "rcfs-2026"


@pytest.mark.skipif(not any(RAW.glob("*.pdf")), reason="RCFS programme PDF not archived")
def test_rcfs_sessions_papers_and_days(tmp_path):
    published = tmp_path / "published" / "data.json"
    summary = rcfs_pdf.run(RAW, tmp_path / "out", published)
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 5
    assert summary["papers"] == 14

    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "RCFS"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.rcfs_pdf"
    assert {s["room"] for s in data["sessions"]} == {"Azucenas Ballroom"}

    first = data["sessions"][0]
    assert first["session_title"] == "Financial Intermediation"
    paper = first["papers"][0]
    assert paper["title"] == "The Lending Technology of Direct Lenders in Private Credit"
    assert paper["presenter"] == "Amir Sufi"
    assert paper["author_institutions"]["Amir Sufi"] == ["University of Chicago"]
    assert paper["discussant"] == "Tetiana Davydiuk"


@pytest.mark.skipif(not any(RAW.glob("*.pdf")), reason="RCFS programme PDF not archived")
def test_rcfs_joint_authors_are_split():
    sessions = rcfs_pdf.parse_pdf(rcfs_pdf._archived_pdf(RAW), rcfs_pdf.CONFERENCE)
    papers = {paper.title: paper for session in sessions for paper in session.papers}
    lending = papers["The Lending Technology of Direct Lenders in Private Credit"]
    assert [a.name for a in lending.authors] == [
        "Amir Sufi",
        "Young Soo Jang",
        "Dasol Kim",
    ]
    assert [a.is_presenter for a in lending.authors] == [True, False, False]

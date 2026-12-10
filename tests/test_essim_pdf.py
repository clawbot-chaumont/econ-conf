"""CEPR ESSIM 2025/2026 programme PDF extractor."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import essim_pdf

ROOT = Path(__file__).resolve().parents[1]
RAW_2026 = ROOT / "data" / "raw" / "essim-2026"
RAW_2025 = ROOT / "data" / "raw" / "essim-2025"


def _pdf(raw: Path) -> Path | None:
    return next(iter(sorted(raw.glob("*.pdf"))), None)


@pytest.mark.skipif(_pdf(RAW_2026) is None, reason="ESSIM 2026 programme PDF not archived")
def test_essim_2026_sessions_papers_and_plenaries(tmp_path):
    published = tmp_path / "published" / "data.json"
    summary = essim_pdf.run(RAW_2026, tmp_path / "out", published, essim_pdf.CONFERENCES["essim-2026"])
    assert summary["validation_errors"] == 0
    assert summary["papers"] == 33  # 30 parallel + 3 plenary

    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "ESSIM"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.essim_pdf"

    rooms = {s["room"] for s in data["sessions"]}
    assert {"IMF", "MG", "MEF", "Plenary"} <= rooms

    papers = [p for s in data["sessions"] for p in s["papers"]]
    titles = {p["title"] for p in papers}
    assert "Monetary Policy, the Yield Curve, and the Repo Market" in titles
    assert "The Tariff Tax Cut: Tariffs as Revenue" in titles

    plenary = next(p for p in papers if p["title"] == "Monetary Policy, the Yield Curve, and the Repo Market")
    assert plenary["presenter"] == "Loriana Pelizzon"


@pytest.mark.skipif(_pdf(RAW_2026) is None, reason="ESSIM 2026 programme PDF not archived")
def test_essim_2026_presenter_and_discussant():
    sessions = essim_pdf.parse_pdf(_pdf(RAW_2026), essim_pdf.CONFERENCES["essim-2026"])
    papers = {p.title: p for s in sessions for p in s.papers}
    paper = papers["The Macroeconomic Effects of Tariffs: Evidence From 180 Years of U.S. Trade Policy"]
    presenter = next(a for a in paper.authors if a.is_presenter)
    assert presenter.name == "Tamar den Besten"
    assert paper.discussant is not None
    assert paper.discussant.name == "Morten Ravn"


@pytest.mark.skipif(_pdf(RAW_2025) is None, reason="ESSIM 2025 programme PDF not archived")
def test_essim_2025_counts_and_every_paper_has_a_discussant():
    summary = essim_pdf.run(
        RAW_2025, Path("/tmp/unused-essim-2025"), Path("/tmp/essim-2025-test.json"),
        essim_pdf.CONFERENCES["essim-2025"],
    )
    assert summary["validation_errors"] == 0
    assert summary["papers"] == 31  # 29 parallel + 2 plenary

    sessions = essim_pdf.parse_pdf(_pdf(RAW_2025), essim_pdf.CONFERENCES["essim-2025"])
    parallel = [p for s in sessions if s.room != "Plenary" for p in s.papers]
    assert len(parallel) == 29
    assert all(p.discussant is not None for p in parallel)


@pytest.mark.skipif(_pdf(RAW_2025) is None, reason="ESSIM 2025 programme PDF not archived")
def test_essim_split_authors_across_page_break_rejoin():
    sessions = essim_pdf.parse_pdf(_pdf(RAW_2025), essim_pdf.CONFERENCES["essim-2025"])
    papers = {p.title: p for s in sessions for p in s.papers}
    # "Inflation and Capital Flows" has its author list split across a page break.
    paper = papers["Inflation and Capital Flows"]
    names = [a.name for a in paper.authors]
    assert "Louphou Coulibaly" in names
    assert any("Wisconsin" in " ".join(a.institutions) for a in paper.authors)
    assert next(a for a in paper.authors if a.is_presenter).name == "Julien Bengui"

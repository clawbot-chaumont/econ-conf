"""EEA-ESEM session-page extractor: papers are titles, never presenter names."""
from __future__ import annotations

import json
from pathlib import Path

from extract import eea_html

SESSION_PAGE = """
<html><body>
<h1>Credit</h1>
<table><tbody><tr>
  <td class="speakers-content">
    <a href="/speakers/aurelien-espic">Aurélien Espic</a>
    <a href="/speakers/paul-vertier">Paul Vertier</a>
  </td>
</tr></tbody></table>
<table class="mob-table"><tr><td class="speakers-content">
  <a href="/speakers/aurelien-espic">Aurélien Espic</a>
  <a href="/speakers/paul-vertier">Paul Vertier</a>
</td></tr></table>
<div class="views-element-container">
  <div class="view-header">
    <h2 class="papers-heading">Papers</h2>
    <p>(Listed in order of presenters above)</p>
  </div>
  <div class="views-row"><p class="papers-syllabus">Capital Pledgeability and Credit Misallocation</p></div>
  <div class="views-row"><p class="papers-syllabus">The Impact of Floods on Firm Performance and Relocation</p></div>
</div>
<div class="views-element-container">
  <div class="view-header"><h2 class="papers-heading">Presentations</h2></div>
  <div class="views-row"><p class="papers-syllabus">Capital Pledgeability and Credit Misallocation</p></div>
  <div class="views-row"><p class="papers-syllabus">Slides</p></div>
</div>
</body></html>
"""

PANEL_PAGE = """
<html><body><h1>Welcome Remarks</h1>
<table><tbody><tr><td class="speakers-content"><a href="#">A Speaker</a></td></tr></tbody></table>
</body></html>
"""


def _write_page(raw_dir: Path, slug: str, html: str) -> None:
    (raw_dir / f"{slug}.html").write_text(html, encoding="utf-8")
    (raw_dir / f"{slug}.meta.json").write_text(
        json.dumps({"source_url": f"https://eea-esem-congresses.org/sessions/{slug}"}),
        encoding="utf-8",
    )


def test_papers_come_from_papers_block_not_presenter_names(tmp_path: Path):
    raw_dir = tmp_path / "eea-2026"
    raw_dir.mkdir()
    _write_page(raw_dir, "credit", SESSION_PAGE)
    affiliations = {"Aurélien Espic": "Banque de France", "Paul Vertier": None}

    sessions = eea_html.parse_edition(raw_dir, affiliations)

    assert len(sessions) == 1
    session = sessions[0]
    assert session.name == "Credit"
    titles = [paper.title for paper in session.papers]
    assert titles == [
        "Capital Pledgeability and Credit Misallocation",
        "The Impact of Floods on Firm Performance and Relocation",
    ]
    assert all(title not in ("Aurélien Espic", "Paul Vertier") for title in titles)
    presenter = session.papers[0].authors[0]
    assert presenter.name == "Aurélien Espic"
    assert presenter.affiliation_raw == "Banque de France"


def test_sessions_without_papers_are_dropped(tmp_path: Path):
    raw_dir = tmp_path / "eea-2026"
    raw_dir.mkdir()
    _write_page(raw_dir, "welcome", PANEL_PAGE)

    sessions = eea_html.parse_edition(raw_dir, {})

    assert sessions == []

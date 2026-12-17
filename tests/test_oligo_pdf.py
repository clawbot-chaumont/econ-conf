"""Oligo Workshop 2026 programme extraction (offline, archived PDF).

Runs against the archived programme PDF in ``data/raw/oligo-2026`` (local-only, like
all raw archives). Skipped on a fresh clone where that archive is absent.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from extract.oligo_pdf import CONFERENCES, _archived_pdf, parse_pdf, validate_sessions

RAW_DIR = Path("data/raw/oligo-2026")
CONF = CONFERENCES["oligo-2026"]


@pytest.fixture(scope="module")
def sessions():
    if not RAW_DIR.is_dir() or not any(RAW_DIR.glob("*.pdf")):
        pytest.skip("archived Oligo 2026 programme PDF not present")
    return parse_pdf(_archived_pdf(RAW_DIR, CONF["source_url"]), CONF)


def test_every_grid_paper_is_extracted(sessions):
    papers = [paper for session in sessions for paper in session.papers]
    assert len(sessions) == 24
    assert len(papers) == 75  # matches the 75 presenter lines in the abstract book
    assert validate_sessions(sessions) == []


def test_each_paper_has_one_presenter_with_an_institution(sessions):
    for session in sessions:
        for paper in session.papers:
            assert len(paper.authors) == 1
            presenter = paper.authors[0]
            assert presenter.is_presenter
            assert presenter.institutions, paper.title


def test_session_1a_keeps_all_three_papers_in_its_column(sessions):
    session = next(s for s in sessions if s.title.startswith("Session 1A"))
    assert session.room == "Conference Room"
    assert session.chair is not None and session.chair.name == "Roberto Rozzi"
    assert [paper.authors[0].name for paper in session.papers] == [
        "Antoni Cunyat",
        "Gonzalo Olcina",
        "Daniel Habermacher",
    ]


def test_last_paper_of_a_column_is_kept(sessions):
    # Session 8C ends the programme in the Pia P2 column; its last paper once dropped.
    session = next(s for s in sessions if s.title.startswith("Session 8C"))
    assert session.room == "Pia P2"
    assert len(session.papers) == 3
    assert session.papers[-1].authors[0].name == "Madhuri Shastry"


def test_wrapped_presenter_lines_are_joined(sessions):
    names = {paper.authors[0].name: paper for session in sessions for paper in session.papers}
    drugov = names["Mikhail Drugov"]
    assert drugov.authors[0].institutions == ["Universitat Autònoma de Barcelona / New Economic School"]
    assert drugov.title == "Robust Tournaments"

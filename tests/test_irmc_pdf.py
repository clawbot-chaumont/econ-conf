"""IRMC 2026 PDF programme extractor: plenary, parallel, poster and discussant parsing."""
from __future__ import annotations

from pathlib import Path

import pytest

from extract.cepr import validate_sessions
from extract.irmc_pdf import (
    CONFERENCES,
    _archived_pdf,
    _clean_name,
    _split_poster,
    parse_pdf,
)


def test_clean_name_strips_role_and_title_prefixes():
    assert _clean_name("Keynote Speaker: Vasant Dhar") == "Vasant Dhar"
    assert _clean_name("- Founder’s Talk – Prof. Edward Altman") == "Edward Altman"
    assert _clean_name("Opening Speech – Jacek Jastrzębski") == "Jacek Jastrzębski"


def test_split_poster_keeps_title_colons_and_finds_authors():
    split = _split_poster(
        "Financial geoeconomics: a framework - Meng Wee Andrew Koh (Ecole des Sorbon)"
    )
    assert split is not None
    title, authors = split
    assert title == "Financial geoeconomics: a framework"
    assert authors[0].name == "Meng Wee Andrew Koh"
    assert authors[0].institutions == ["Ecole des Sorbon"]


def test_irmc_pdf_reads_plenary_parallel_posters_and_discussants():
    conf = CONFERENCES["irmc-2026"]
    path = _archived_pdf(Path("data/raw/irmc-2026"), conf.get("source_url"))
    sessions = parse_pdf(path, conf)
    by_title = {session.title: session for session in sessions}

    plenary = [s for s in sessions if s.title.startswith("Plenary")]
    assert plenary
    papers = {paper.title: paper for session in sessions for paper in session.papers}
    dhar = papers["Artificial Intelligence for Prediction and Risk Management"]
    assert dhar.authors[0].name == "Vasant Dhar"
    assert dhar.discussant is not None and dhar.discussant.name == "Celso Brunetti"

    posters = by_title["Poster Session"]
    assert len(posters.papers) >= 10
    assert all(paper.authors for paper in posters.papers)

    total = sum(len(session.papers) for session in sessions)
    assert total >= 89

    assert validate_sessions(sessions) == []


@pytest.mark.parametrize("edition", ["irmc-2026"])
def test_irmc_pdf_has_no_duplicate_paper_titles(edition):
    conf = CONFERENCES[edition]
    path = _archived_pdf(Path("data/raw") / edition, conf.get("source_url"))
    sessions = parse_pdf(path, conf)
    titles = [
        paper.title for session in sessions for paper in session.papers
    ]
    assert len(titles) == len(set(titles))

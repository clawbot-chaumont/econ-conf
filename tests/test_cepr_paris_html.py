"""CEPR Paris Symposium extractor from archived event-page HTML (real captures)."""
from __future__ import annotations

import json
from pathlib import Path

from extract import cepr_paris_html as ph

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "cepr"
SERIES = (FIXTURES / "ceprps2026_event_series.html").read_text(encoding="utf-8")
RPN = (FIXTURES / "ceprps2026_rpn_sessions.html").read_text(encoding="utf-8")


def rpn_sessions():
    return ph.parse_rpn_sessions(RPN)


def series_sessions():
    return ph.parse_event_series(SERIES)


def test_rpn_2026_sessions_are_scoped_and_complete():
    sessions = rpn_sessions()
    titles = [s.title for s in sessions]
    assert len(sessions) == 8
    assert len(titles) == len(set(titles))
    assert "Political Economy of Migration RPN Session" in titles
    assert all(s.day and s.day.startswith("2026-12") for s in sessions)
    # No 2025 recap (College de France, December 5/6) leaked in.
    assert not any(s.venue and "Collège de France" in s.venue for s in sessions)


def test_rpn_paper_parses_presenter_and_coauthors():
    sessions = rpn_sessions()
    migration = next(s for s in sessions if s.title == "Political Economy of Migration RPN Session")
    paper = migration.papers[0]
    assert paper.title.startswith("Do anti-immigration attitudes")
    assert [a.name for a in paper.authors] == [
        "Michel Beine",
        "Etienne Bacher",
        "Hillel Rapoport",
    ]
    assert paper.authors[0].institutions == ["University of Luxembourg"]
    assert paper.authors[0].is_presenter
    assert not any(a.is_presenter for a in paper.authors[1:])


def test_rpn_keeps_compound_institution_on_one_author():
    sessions = rpn_sessions()
    migration = next(s for s in sessions if s.title == "Political Economy of Migration RPN Session")
    tiburcio = next(
        p for p in migration.papers if p.title.startswith("Immigration and the political")
    )
    assert tiburcio.authors[0].name == "Ernesto Tiburcio"
    assert tiburcio.authors[0].institutions == ["University of California, Berkeley"]


def test_rpn_paper_keeps_authors_without_institutions():
    sessions = rpn_sessions()
    ai = next(
        p
        for s in sessions
        for p in s.papers
        if p.title.startswith("AI and Jobs")
    )
    assert [a.name for a in ai.authors] == [
        "Maria del Rio-Chanona",
        "Johanna Einsiedler",
        "Ole Teutloff",
    ]
    assert ai.authors[0].is_presenter


def test_rpn_crep_dropped_from_institutions():
    sessions = rpn_sessions()
    for session in sessions:
        for paper in session.papers:
            for author in paper.authors:
                assert "CEPR" not in author.institutions


def test_rpn_session_times_and_venue():
    sessions = rpn_sessions()
    fintech = next(s for s in sessions if s.title == "Fintech and Digital Currencies RPN Session")
    assert (fintech.day, fintech.papers[0].start, fintech.papers[0].end) == (
        "2026-12-04",
        "16:15",
        "17:15",
    )
    assert fintech.venue and "Banque de France" in fintech.venue


def test_event_series_panels_have_moderator_as_chair():
    sessions = series_sessions()
    panel = next(s for s in sessions if s.title == "Global Imbalances")
    assert panel.chair is not None
    assert panel.chair.name == "Jeromin Zettelmeyer"
    authors = panel.papers[0].authors
    names = [a.name for a in authors]
    assert "Pierre-Olivier Gourinchas" in names
    assert "Signe Krogstrup" in names


def test_event_series_keynotes_named():
    sessions = series_sessions()
    keynotes = {s.title for s in sessions if s.title.startswith("Keynote:")}
    assert "Keynote: Esther Duflo" in keynotes
    assert "Keynote: Ufuk Akcigit" in keynotes


def test_event_series_posters_have_presenter():
    sessions = series_sessions()
    posters = [s for s in sessions if s.title.startswith("Poster:")]
    assert len(posters) == 28
    for poster in posters:
        assert poster.papers[0].authors[0].name


def test_parse_archive_merges_both_pages(tmp_path):
    raw = tmp_path / "ceprps-2026"
    runs = raw / "fetch-runs"
    runs.mkdir(parents=True)
    (raw / "series.html").write_text(SERIES, encoding="utf-8")
    (raw / "rpn.html").write_text(RPN, encoding="utf-8")
    report = {
        "pages": [
            {"url": ph.EVENT_SERIES_URL, "final_url": ph.EVENT_SERIES_URL,
             "sha256": "series", "storage_path": str(raw / "series.html")},
            {"url": ph.RPN_URL, "final_url": ph.RPN_URL,
             "sha256": "rpn", "storage_path": str(raw / "rpn.html")},
        ]
    }
    (runs / "run.json").write_text(json.dumps(report), encoding="utf-8")
    sessions = ph.parse_archive(raw)
    titles = [s.title for s in sessions]
    assert any("RPN Session" in t for t in titles)
    assert "Global Imbalances" in titles
    assert "Keynote: Esther Duflo" in titles
    assert sum(1 for t in titles if t.startswith("Poster:")) == 28


def test_validate_is_clean():
    sessions = ph.parse_archive(Path("data/raw/ceprps-2026")) if Path(
        "data/raw/ceprps-2026/fetch-runs"
    ).exists() else rpn_sessions() + series_sessions()
    assert ph.validate(sessions) == []


def test_build_envelope_shape():
    sessions = rpn_sessions() + series_sessions()
    data = ph.build(ph.CONFERENCE, sessions)
    assert data["conference"]["short_name"] == "CEPRPS"
    assert data["scrape_metadata"]["program_available"] is True
    names = {p["name"] for p in data["participants"]}
    assert "Michel Beine" in names
    assert "Esther Duflo" in names
    beine = next(p for p in data["participants"] if p["name"] == "Michel Beine")
    assert beine["is_presenter"] is True
    assert beine["institution"] == "University of Luxembourg"

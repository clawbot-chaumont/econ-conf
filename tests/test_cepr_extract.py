"""CEPR PDF extractor: staged fixtures for single- and multi-room agendas."""
from __future__ import annotations

import json
from pathlib import Path

from extract import cepr

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "cepr"
ESSFM_PDF = FIXTURES / "essfm2026_programme.pdf"
PARIS_PDF = FIXTURES / "ceprps2026_agenda.pdf"


def parse_essfm():
    return cepr.parse_pdf(ESSFM_PDF, cepr.CONFERENCES["essfm-2026"])


def parse_paris():
    return cepr.parse_pdf(PARIS_PDF, cepr.CONFERENCES["ceprps-2026"])


def test_normalize_time_formats():
    assert cepr.normalize_time("8h45") == "08:45"
    assert cepr.normalize_time("9:45") == "09:45"
    assert cepr.normalize_time("08h45") == "08:45"
    assert cepr.normalize_time("coffee") is None


def test_day_iso_both_orders():
    assert cepr.day_iso("Thursday, 3 December", 2026) == "2026-12-03"
    assert cepr.day_iso("Monday, July 27th – New Issues", 2026) == "2026-07-27"


def test_parse_people_star_marks_presenter_and_cepr_is_dropped():
    authors = cepr.parse_people(
        "Michael Axenrod, Carsten Bienz *, Francesca Cornelli", False
    )
    assert [a.name for a in authors] == ["Michael Axenrod", "Carsten Bienz", "Francesca Cornelli"]
    presenters = [a.name for a in authors if a.is_presenter]
    assert presenters == ["Carsten Bienz"]

    single = cepr.parse_people("Olivier Darmouni (HEC Paris and CEPR), with Pari Sastry", True)
    assert single[0].institutions == ["HEC Paris"]
    assert [a.name for a in single] == ["Olivier Darmouni", "Pari Sastry"]
    assert single[0].is_presenter is True


def test_parse_people_splits_coauthors_joined_by_and():
    authors = cepr.parse_people(
        "Olivier Darmouni (HEC Paris and CEPR), with Pari Sastry and Clemens Lehner", True
    )
    assert [a.name for a in authors] == ["Olivier Darmouni", "Pari Sastry", "Clemens Lehner"]


def test_essfm_single_column_sessions_and_papers():
    sessions = parse_essfm()
    days = [s.day for s in sessions]
    assert days == ["2026-07-27", "2026-07-28"]
    monday = sessions[0]
    assert [p.start for p in monday.papers] == ["08:30", "09:15", "10:30", "11:15"]
    assert monday.papers[0].title == "Cornerstone Investors"
    assert [a.name for a in monday.papers[0].authors] == [
        "Michael Axenrod",
        "Carsten Bienz",
        "Francesca Cornelli",
    ]
    assert [a.name for a in monday.papers[0].authors if a.is_presenter] == ["Carsten Bienz"]


def test_essfm_coauthor_and_discussant_parsed():
    sessions = parse_essfm()
    hedging = next(
        p for p in sessions[0].papers if p.title.startswith("Corporate Hedging")
    )
    assert [a.name for a in hedging.authors] == ["Llona Babenko", "Yuri Tserlukevich"]
    assert hedging.discussant is not None
    assert hedging.discussant.name == "Nina Boyarchenko"
    assert hedging.discussant.institutions == ["Federal Reserve Bank of New York"]


def test_essfm_logistics_lines_are_not_papers():
    sessions = parse_essfm()
    titles = [paper.title for session in sessions for paper in session.papers]
    assert not any(title.casefold().startswith("break") for title in titles)


def test_paris_multiroom_routes_papers_to_session_columns():
    sessions = parse_paris()
    by_title = {session.title: session for session in sessions}
    climate = by_title["Climate and Environment"]
    assert [p.title for p in climate.papers] == [
        "Financing Investment in Electricity",
        "Temperature Distributional Shocks",
    ]
    financing = climate.papers[0]
    assert [a.name for a in financing.authors] == [
        "Olivier Darmouni",
        "Pari Sastry",
        "Clemens Lehner",
    ]
    assert financing.authors[0].institutions == ["HEC Paris"]
    assert [a.name for a in financing.authors if a.is_presenter] == ["Olivier Darmouni"]


def test_paris_chair_per_room_column():
    sessions = parse_paris()
    by_title = {session.title: session for session in sessions}
    assert by_title["Climate and Environment"].chair is not None
    assert by_title["Climate and Environment"].chair.name == "Patrick Bolton"
    assert by_title["Monetary Economics"].chair.name == "Giovanni Ricco"
    assert by_title["International Trade"].chair.name == "Isabelle Mejean"


def test_paris_discussant_attaches_to_own_column_paper():
    sessions = parse_paris()
    climate = next(s for s in sessions if s.title == "Climate and Environment")
    first = climate.papers[0]
    assert first.discussant is not None
    assert first.discussant.name == "Jane Doe"
    monetary = next(s for s in sessions if s.title == "Monetary Economics")
    assert monetary.papers[0].discussant.name == "John Roe"


def test_validation_is_clean_for_both_fixtures():
    assert cepr.validate_sessions(parse_essfm()) == []
    assert cepr.validate_sessions(parse_paris()) == []


def test_build_output_shape():
    conf = cepr.CONFERENCES["ceprps-2026"]
    data = cepr.build(conf, parse_paris())
    assert data["conference"]["short_name"] == "CEPRPS"
    pipeline = data["scrape_metadata"]["pipeline"]
    assert pipeline["sessions"] == 3
    assert pipeline["papers"] == 6
    names = {participant["name"] for participant in data["participants"]}
    assert {"Olivier Darmouni", "Patrick Bolton", "Jane Doe"} <= names
    chair = next(p for p in data["participants"] if p["name"] == "Patrick Bolton")
    assert "chair" in chair["roles"]


def test_run_reads_archived_pdf_via_fetch_run(tmp_path):
    raw = tmp_path / "ceprps-2026"
    runs = raw / "fetch-runs"
    runs.mkdir(parents=True)
    (raw / "agenda.pdf").write_bytes(PARIS_PDF.read_bytes())
    report = {
        "pages": [
            {
                "url": "https://cepr.org/agenda.pdf",
                "final_url": "https://cepr.org/agenda.pdf",
                "sha256": "agenda",
                "storage_path": str(raw / "agenda.pdf"),
                "kind": "program",
            }
        ]
    }
    (runs / "run.json").write_text(json.dumps(report), encoding="utf-8")
    published = tmp_path / "out" / "data.json"
    summary = cepr.run(
        "ceprps-2026", raw, tmp_path / "output", published
    )
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 3
    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "CEPRPS"

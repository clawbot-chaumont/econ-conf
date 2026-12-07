"""Sciencesconf (GDRE) extractor: real archived pages, speakers, chairs, output shape."""
from __future__ import annotations

import json
from pathlib import Path

from extract import sciencesconf as sc

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "sciencesconf"
DETAILS = (FIXTURES / "gdre-2026_details.html").read_text(encoding="utf-8")
GRAPHIC_25 = (FIXTURES / "gdre-2026_graphic_2026-06-25.html").read_text(encoding="utf-8")
GRAPHIC_26 = (FIXTURES / "gdre-2026_graphic_2026-06-26.html").read_text(encoding="utf-8")


def test_details_sessions_and_papers():
    sessions = sc.parse_details(DETAILS)
    assert len(sessions) == 23  # 22 paper sessions + 1 panel with panelists only
    assert sum(len(session.papers) for session in sessions) == 65
    first = sessions[0]
    assert (first.day, first.start, first.room, first.title) == (
        "2026-06-25",
        "11:00",
        "Amphi 1",
        "Monetary policy",
    )
    assert first.chair == "Virginie Gautier"


def test_details_each_paper_keeps_its_own_speaker_and_institutions():
    sessions = sc.parse_details(DETAILS)
    paper = sessions[0].papers[0]
    assert paper.title == "The Trafalgar Squeeze of Global Liquidity"
    assert [(a.name, a.institutions, a.is_presenter) for a in paper.authors] == [
        ("Vincent Bignon", ["Banque de France"], True)
    ]


def test_details_multi_institution_speaker_is_preserved():
    sessions = sc.parse_details(DETAILS)
    paper = sessions[0].papers[1]
    assert paper.authors[0].name == "Natasha Abou Rjaily"
    assert paper.authors[0].institutions == [
        "Centre for Economics at Paris-Saclay",
        "AMUNDI Asset Management",
    ]


def test_details_panel_keeps_panelists_without_inventing_paper():
    sessions = sc.parse_details(DETAILS)
    panel = next(session for session in sessions if session.title == "Panel Discussion")
    assert panel.papers == []
    assert len(panel.panelists) == 4
    assert panel.panelists[0].name == "Claudine Hurman"


def test_graphic_matches_details_papers():
    graphic_sessions = sc.parse_graphic(GRAPHIC_25, "2026-06-25") + sc.parse_graphic(
        GRAPHIC_26, "2026-06-26"
    )
    detail_sessions = sc.parse_details(DETAILS)
    graphic_titles = {
        paper.title for session in graphic_sessions for paper in session.papers
    }
    detail_titles = {
        paper.title for session in detail_sessions for paper in session.papers
    }
    assert graphic_titles == detail_titles
    assert len(graphic_titles) == 65


def test_graphic_strips_leading_dash_and_parses_institutions():
    session = next(
        s for s in sc.parse_graphic(GRAPHIC_26, "2026-06-26") if s.title == "Monetary policy"
    )
    author = session.papers[0].authors[0]
    assert author.name == "Roland Bouillot"
    assert author.institutions == ["Maastricht University", "UCLouvain"]
    assert author.is_presenter


def test_parse_chair_drops_session_notes():
    chair = sc.parse_chair("Virginie Gautier - Session BMC (Arkéa - TAC Economics)")
    assert chair is not None
    assert chair.name == "Virginie Gautier"


def test_parse_speaker_single_person_keeps_only_their_institutions():
    author = sc.parse_speaker("Guizani Asma")
    assert author is not None
    assert author.name == "Guizani Asma"
    assert author.institutions == []


def test_parse_speaker_titlecases_all_caps_name():
    author = sc.parse_speaker("GROSHENNY Nicolas, BANQUE DE FRANCE")
    assert author is not None
    assert author.name == "Groshenny Nicolas"
    assert author.institutions == ["BANQUE DE FRANCE"]


def test_build_output_shape_and_invariants():
    sessions = sc.parse_details(DETAILS)
    data = sc.build(sc.DEFAULT_CONFERENCE, sessions)
    assert data["conference"]["short_name"] == "GDRE"
    assert data["scrape_metadata"]["program_available"] is True
    pipeline = data["scrape_metadata"]["pipeline"]
    assert pipeline["sessions"] == 23
    assert pipeline["papers"] == 65
    assert pipeline["paper_institution_coverage"] > 0.85
    first_paper = data["sessions"][0]["papers"][0]
    assert first_paper["presenter"] == "Vincent Bignon"
    names = {participant["name"] for participant in data["participants"]}
    assert "Virginie Gautier" in names
    chair = next(p for p in data["participants"] if p["name"] == "Virginie Gautier")
    assert "chair" in chair["roles"]
    assert "presenter" in chair["roles"]


def test_validate_is_clean():
    assert sc.validate_sessions(sc.parse_details(DETAILS)) == []


def test_validate_flags_a_paper_without_speaker():
    sessions = sc.parse_details(DETAILS)
    sessions[0].papers[0].authors = []
    errors = sc.validate_sessions(sessions)
    assert any("has no speaker" in error for error in errors)


def test_no_html_artefacts_in_institutions():
    sessions = sc.parse_details(DETAILS)
    for session in sessions:
        for paper in session.papers:
            for author in paper.authors:
                for institution in author.institutions:
                    assert "&nbsp;" not in institution
                    assert not institution.startswith(":")


def test_parse_archive_reads_latest_fetch_run(tmp_path):
    raw = tmp_path / "gdre-2026"
    runs = raw / "fetch-runs"
    runs.mkdir(parents=True)
    (raw / "details.html").write_text(DETAILS, encoding="utf-8")
    (raw / "g25.html").write_text(GRAPHIC_25, encoding="utf-8")
    report = {
        "pages": [
            {
                "url": "https://gdre-2026.sciencesconf.org/program/details",
                "final_url": "https://gdre-2026.sciencesconf.org/program/details",
                "sha256": "details",
                "storage_path": str(raw / "details.html"),
                "kind": "program",
            },
            {
                "url": "https://gdre-2026.sciencesconf.org/program/graphic/date/2026-06-25",
                "final_url": "https://gdre-2026.sciencesconf.org/program/graphic/date/2026-06-25",
                "sha256": "g25",
                "storage_path": str(raw / "g25.html"),
                "kind": "page",
            },
        ]
    }
    (runs / "2026-12-05T00-00-00Z.json").write_text(json.dumps(report), encoding="utf-8")
    sessions = sc.parse_archive(raw)
    assert len(sessions) >= 22
    assert sum(len(session.papers) for session in sessions) == 65


def test_run_writes_published_json(tmp_path):
    raw = tmp_path / "gdre-2026"
    runs = raw / "fetch-runs"
    runs.mkdir(parents=True)
    (raw / "details.html").write_text(DETAILS, encoding="utf-8")
    report = {
        "pages": [
            {
                "url": "https://gdre-2026.sciencesconf.org/program/details",
                "final_url": "https://gdre-2026.sciencesconf.org/program/details",
                "sha256": "details",
                "storage_path": str(raw / "details.html"),
            }
        ]
    }
    (runs / "run.json").write_text(json.dumps(report), encoding="utf-8")
    published = tmp_path / "out" / "data.json"
    summary = sc.run(raw, tmp_path / "output", published, sc.DEFAULT_CONFERENCE)
    assert summary["validation_errors"] == 0
    data = json.loads(published.read_text(encoding="utf-8"))
    assert data["conference"]["short_name"] == "GDRE"
    assert len(data["sessions"]) == 23

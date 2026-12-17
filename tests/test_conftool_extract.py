"""ConfTool extractor: real session fixture, per-author institutions, validation."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from extract.conftool import parse_archive, parse_papers, parse_session, validate_session

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "conftool"
HTML = (FIXTURES / "efa2026_session570.html").read_text(encoding="utf-8")
EXPECTED = json.loads(
    (FIXTURES / "efa2026_session570.expected.json").read_text(encoding="utf-8")
)
SOURCE_URL = EXPECTED["source"]["url"]


def parsed() -> dict:
    return parse_session(HTML, SOURCE_URL, "fixture")


def test_matches_expected_document():
    assert parsed() == EXPECTED


def test_session_metadata():
    session = parsed()["session"]
    assert session["title"] == "HF 01: Household Debt"
    assert session["chair"] == {
        "name": "Francisco Gomes",
        "institution": "London Business School",
    }
    assert session["date"] == "Thursday, 20/Aug/2026"
    assert session["time"] == "9:00am - 10:30am"
    assert session["room"] == "LR N0.5 (Floor 0)"


def test_three_papers_found():
    papers = parsed()["papers"]
    assert [paper["external_id"] for paper in papers] == [272, 469, 1486]
    assert [paper["title"] for paper in papers] == [
        "Unlocking Mortgage Lock-In: Equilibrium Effects in a Spatial Housing Ladder Model",
        "A Danish Fix for U.S. Mortgage Lock-in?",
        "The costs of financial fraud victimization",
    ]


def test_each_author_gets_their_own_institution():
    mapping = {
        author["name"]: author["institutions"]
        for paper in parsed()["papers"]
        for author in paper["authors"]
    }
    assert mapping == {
        "Julia Fonseca": ["UIUC Gies"],
        "Lu Liu": ["Wharton"],
        "Pierre Mabille": ["INSEAD"],
        "David Berger": ["Duke University"],
        "Jaehun Jeong": ["Duke University"],
        "Julie Marx": ["Copenhagen Business School"],
        "Maria Victoria Olesen": ["Copenhagen Business School"],
        "Fabrice Tourre": ["Baruch College, City University of New York"],
        "Naser Hamdi": ["Equifax Inc"],
        "Ankit Kalda": ["Indiana University"],
        "David Sovich": ["University of Kentucky"],
    }


def test_presenter_flags():
    presenters = {
        author["name"]
        for paper in parsed()["papers"]
        for author in paper["authors"]
        if author["is_presenter"]
    }
    assert presenters == {"Pierre Mabille", "Julie Marx", "Ankit Kalda"}


def test_discussants():
    discussants = {
        paper["external_id"]: paper["discussants"] for paper in parsed()["papers"]
    }
    assert discussants[272] == [
        {
            "name": "Marta Cota",
            "institution": "Nova School of Business and Economics",
        }
    ]
    assert discussants[469] == [
        {"name": "Purnoor Tak", "institution": "London Business School"}
    ]
    assert discussants[1486] == [
        {"name": "Bo Bian", "institution": "University of British Columbia"}
    ]


def test_abstracts_are_joined_by_paragraphs():
    papers = {paper["external_id"]: paper for paper in parsed()["papers"]}
    assert papers[469]["abstract"].count("\n\n") == 2
    assert papers[272]["abstract"].startswith("Mortgage borrowers")
    assert papers[1486]["abstract"].startswith("This paper documents")


def test_no_legacy_html_artefacts():
    for paper in parsed()["papers"]:
        for author in paper["authors"]:
            for institution in author["institutions"]:
                assert "&nbsp;" not in institution
                assert not institution.startswith(":")


def test_validation_is_clean():
    assert validate_session(parsed(), expected_papers=3) == []


def test_empty_session_can_be_allowed_when_required_is_off():
    document = {"session": {"title": "Get Together"}, "papers": []}
    assert validate_session(document) == ["session has no papers"]


def test_unnumbered_single_institution_applies_to_every_author():
    """Real IFABS 2026 session 129 mixes numbered and plain organisation blocks.

    Paper 412 publishes ``<p class="paper_organisation">Bank of Italy, Italy</p>``
    with no numbering and no author ``<sup>`` markers; every author keeps it.
    """
    fixture = FIXTURES / "ifabs2026_session129.html"
    document = parse_session(fixture.read_text(encoding="utf-8"))
    papers = {paper["external_id"]: paper for paper in document["papers"]}
    assert len(papers) == 4
    assert papers[412]["organisation_count"] == 1
    assert [
        (author["name"], author["institutions"]) for author in papers[412]["authors"]
    ] == [
        ("Marco Gallo", ["Bank of Italy"]),
        ("Antonio Accetturo", ["Bank of Italy"]),
        ("Audinga Baltrunaite", ["Bank of Italy"]),
        ("Gianmarco Cariola", ["Bank of Italy"]),
        ("Annalisa Frigo", ["Bank of Italy"]),
    ]
    # Numbered papers in the same session still map per-author via <sup>.
    assert [
        (author["name"], author["institutions"]) for author in papers[308]["authors"]
    ] == [
        ("Isabelle Michalski-Roland", ["Bank of England"]),
        ("Vladimir Pazitka", ["University of Leeds Business School"]),
        ("Alex Prior", ["Bank of England"]),
    ]
    assert validate_session(document, expected_papers=4) == []
    assert validate_session(document, require_papers=False) == []


def test_unresolved_superscript_is_reported():
    broken = HTML.replace("Lu Liu<sup>2</sup>", "Lu Liu<sup>9</sup>")
    document = parse_session(broken, SOURCE_URL)
    errors = validate_session(document)
    assert any("unresolved superscripts [9]" in error for error in errors)
    lu = next(
        author
        for paper in document["papers"]
        for author in paper["authors"]
        if author["name"] == "Lu Liu"
    )
    assert lu["institutions"] == []


def test_missing_affiliation_is_flagged_when_the_paper_has_organisations():
    broken = HTML.replace("Naser Hamdi<sup>1</sup>", "Naser Hamdi")
    document = parse_session(broken, SOURCE_URL)
    errors = validate_session(document)
    assert any("Naser Hamdi has no institution mapped" in error for error in errors)


def test_compound_institution_is_not_split():
    html = (
        "<div id='paperID1'><p class=\"paper_title\">T</p>"
        "<p class=\"paper_author\">A<sup>1</sup></p>"
        "<p class=\"paper_organisation\">1: Shanghai University of Finance and Economics</p>"
        "</div>"
    )
    papers = parse_papers(html)
    assert papers[0]["authors"][0]["institutions"] == [
        "Shanghai University of Finance and Economics"
    ]


@pytest.mark.parametrize(
    "sup, organisations, expected",
    [
        ("1, 2", "1: Yale University; 2: NBER", ["Yale University", "NBER"]),
        ("1", "1: UIUC Gies, USA", ["UIUC Gies"]),
        ("1", "1: Copenhagen Business School, Denmark", ["Copenhagen Business School"]),
        (
            "1",
            "1: Baruch College, City University of New York",
            ["Baruch College, City University of New York"],
        ),
    ],
)
def test_multiple_and_country_cleaned_institutions(sup, organisations, expected):
    html = (
        "<div id='paperID1'><p class=\"paper_title\">T</p>"
        f"<p class=\"paper_author\">A<sup>{sup}</sup></p>"
        f"<p class=\"paper_organisation\">{organisations}</p></div>"
    )
    papers = parse_papers(html)
    assert papers[0]["authors"][0]["institutions"] == expected


def test_html_entities_in_author_names():
    html = (
        "<div id='paperID1'><p class=\"paper_title\">T</p>"
        "<p class=\"paper_author\">Ana O&#39;Connor<sup>1</sup></p>"
        "<p class=\"paper_organisation\">1: Trinity College Dublin</p></div>"
    )
    papers = parse_papers(html)
    assert papers[0]["authors"][0]["name"] == "Ana O'Connor"


def test_parse_archive_names_captures_and_deduplicates(tmp_path):
    raw = tmp_path / "raw" / "efa-2026"
    raw.mkdir(parents=True)
    bodies = [HTML.encode(), HTML.encode() + b"\n<!-- changed -->\n"]
    shas = []
    for index, body in enumerate(bodies):
        sha = hashlib.sha256(body).hexdigest()
        shas.append(sha)
        payload = raw / f"{sha}.html"
        payload.write_bytes(body)
        metadata = {
            "kind": "session",
            "source_url": (
                "https://www.conftool.com/efa2026/index.php?page=browseSessions"
                "&form_date=2026-08-20&form_session=570&mode=table"
            ),
            "sha256": sha,
            "storage_path": str(payload),
            "captured_at": f"2026-12-04T1{index}:00:00+00:00",
            "http_status": 200,
            "content_type": "text/html",
        }
        (raw / f"{sha}.meta.json").write_text(json.dumps(metadata), encoding="utf-8")

    summary = parse_archive(raw, tmp_path / "out")

    assert summary["captures"] == 2
    assert summary["sessions"] == 1
    assert summary["duplicate_captures"] == 1
    assert summary["papers"] == 3
    assert summary["authors"] == 11
    assert summary["unique_authors"] == 11
    assert summary["institutions"] >= 9
    assert summary["validation_errors"] == 0
    for sha in shas:
        assert (tmp_path / "out" / f"session-2026-08-20-570-{sha[:8]}.json").is_file()



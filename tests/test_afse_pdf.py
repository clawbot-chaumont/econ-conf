"""AFSE PDF extractor: styled-span parsing of the archived programme grid."""
from __future__ import annotations

from extract import afse_pdf as afse
from extract.afse_pdf import Block, Span


def block(x: float, y: float, *spans: tuple[str, bool, bool], width: float = 90) -> Block:
    return Block(
        x0=x,
        y0=y,
        x1=x + width,
        y1=y + 24,
        spans=tuple(Span(text=text, bold=bold, italic=italic) for text, bold, italic in spans),
    )


def paper_block(x: float, y: float, name: str, institution: str, title: str) -> Block:
    return block(x, y, (name, True, False), (institution, False, True), (title, False, False))


def test_parse_page_maps_each_paper_to_its_own_institution():
    blocks = [
        block(25, 90, ("Thursday June 18th", False, False)),
        block(25, 100, ("Inaugural Lecture — Kenza Benhima", True, False)),
        block(25, 104, ("HEC Lausanne, CEPR Research Fellow", False, True)),
        block(25, 200, ("Parallel Sessions I 11h00 – 12h30", False, False)),
        block(25, 210, ("AFC – Histoire de la pensée économique", True, False)),
        block(25, 220, ("Room 207", False, False)),
        block(25, 228, ("Chair : Magali Jaoul-Grammare", False, False)),
        paper_block(
            25, 300, "Vinas Frederic", "Banque de France", "Oil Shocks and Corporate Profitability"
        ),
        block(250, 210, ("Carbon Markets and Climate Finance", True, False)),
        block(250, 220, ("Room 105", False, False)),
        block(250, 228, ("Chair : De Villeneuve Bargemon Mahaut", False, False)),
        paper_block(250, 300, "L'horty Tara", "INRAE", "Navigating frictions in carbon markets"),
    ]

    sessions = afse._parse_page(blocks)

    assert [session.name for session in sessions] == [
        "AFC – Histoire de la pensée économique",
        "Carbon Markets and Climate Finance",
    ]
    assert [session.room for session in sessions] == ["207", "105"]
    assert [session.starts_at for session in sessions] == ["11:00", "11:00"]
    first = sessions[0].papers[0]
    assert first.authors[0].name == "Vinas Frederic"
    assert first.authors[0].affiliation_raw == "Banque de France"
    assert first.authors[0].is_presenter is True
    assert sessions[1].papers[0].authors[0].affiliation_raw == "INRAE"


def test_band_heading_and_plenary_do_not_leak_into_session_titles():
    blocks = [
        block(25, 90, ("Inaugural Lecture — Kenza Benhima", True, False)),
        block(25, 200, ("Parallel Sessions I 11h00 – 12h30", False, False)),
        block(25, 210, ("AFC – Histoire de la pensée économique", True, False)),
        block(25, 220, ("Room 207", False, False)),
        paper_block(25, 300, "Diebolt Claude", "Université de Strasbourg", "Werner Sombart"),
    ]

    sessions = afse._parse_page(blocks)

    assert len(sessions) == 1
    assert sessions[0].name == "AFC – Histoire de la pensée économique"
    assert "Inaugural" not in sessions[0].name
    assert "Parallel" not in sessions[0].name


def test_hyphenated_and_multi_line_fragments_are_repaired():
    institution = block(
        25,
        300,
        ("Université Paris Dauphine-", False, True),
        ("PSL", False, True),
        ("Climate Black-Litterman:", False, False),
        ("physical risk integration", False, False),
    )
    session = afse._parse_page(
        [
            block(25, 200, ("Parallel Sessions I 11h00 – 12h30", False, False)),
            block(25, 210, ("Carbon Markets and Climate Finance", True, False)),
            block(25, 220, ("Room 105", False, False)),
            Block(25, 300, 115, 330, (Span("Bhaugeerutty Meghna", bold=True), *institution.spans)),
        ]
    )[0]

    author = session.papers[0].authors[0]
    assert author.affiliation_raw == "Université Paris Dauphine-PSL"
    assert session.papers[0].title == "Climate Black-Litterman: physical risk integration"


def test_agora_is_recorded_as_the_room():
    session = afse._parse_page(
        [
            block(25, 200, ("Parallel Sessions IV 16h00 – 17h30", False, False)),
            block(25, 210, ("Political Economy and Electoral Politics", True, False)),
            block(25, 220, ("Agora Chair : Jardine Vincent", False, False)),
            paper_block(25, 300, "Arnout Alexandre", "Aix-Marseille Université", "Turnout"),
        ]
    )[0]

    assert session.name == "Political Economy and Electoral Politics"
    assert session.room == "Agora"


def test_join_keeps_compound_hyphens():
    assert afse._join(["Université Paris Dauphine-", "PSL"]) == "Université Paris Dauphine-PSL"
    assert afse._join(["self-", "consumers"]) == "self-consumers"
    assert afse._join(["One", "Two"]) == "One Two"


def test_afse_edition_is_wired_as_a_router_adapter():
    from extract.router import EDITION_ADAPTERS

    assert "afse-2026" in EDITION_ADAPTERS
    assert EDITION_ADAPTERS["afse-2026"] is afse.build_document

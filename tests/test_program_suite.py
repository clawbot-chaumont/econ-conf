"""Unit checks for the 2026 programme-suite line helpers and one HTML parser."""
from __future__ import annotations

from pathlib import Path

import pytest

from extract.program_suite import (
    CONFERENCES,
    _archived_pdf,
    _author_line,
    _authors,
    _merge_wrapped,
    _pdf_lines,
    _person_line,
    _range,
    parse_cmrc,
    parse_ec2,
    parse_edition,
    parse_eep,
    parse_iwhw,
    parse_scficf,
    parse_snbgruv,
    parse_swcfi,
    validate_sessions,
)


def test_range_supports_colon_and_dot_separators():
    assert _range("9:30 – 10:15")[:2] == ("09:30", "10:15")
    assert _range("8.15-9.00 Registration")[:2] == ("08:15", "09:00")
    start, end, remainder = _range("Coffee break 11:00–11:30")
    assert (start, end, remainder) == ("11:00", "11:30", "Coffee break")


def test_authors_split_top_level_conjunctions_and_keep_affiliations():
    authors = _authors(
        "Jonathan Payne (Princeton) and Balint Szoke (Federal Reserve Board)"
    )
    assert [(a.name, a.institutions) for a in authors] == [
        ("Jonathan Payne", ["Princeton"]),
        ("Balint Szoke", ["Federal Reserve Board"]),
    ]
    assert authors[0].is_presenter is True


def test_role_lines_are_people_but_titles_are_not():
    assert _person_line("Andrew Bailey, Governor, Bank of England")
    assert not _author_line("European Defense Rally")
    assert not _author_line("Arming the Portfolio and the European Defense Rally")


def test_ec2_minimal_plenary_and_poster():
    lines = [
        "Plenary sessions I-IV (Friday)",
        "9:00–10:30",
        "Plenary I",
        "CHAIR Mikkel Sølvsten",
        "Xiaoxia Shi,",
        "“Generative Learning of Partially Identified Treatment Effects”",
        "Poster presenters (Friday)",
        "Friday, December 11 · 12:40–14:10 · During lunch",
        "Gevorg Khandamiryan,",
        "“Adaptive Estimation of Aggregated Values”",
        "Plenary sessions V-VIII (Saturday)",
        "9:00–10:30",
        "Plenary V",
        "Michael Jansson,",
        "“Average Treatment Effects for Exchangeable Random Arrays”, Keynote speaker",
    ]
    sessions = parse_ec2(CONFERENCES["ec2-2026"], lines)
    assert [session.title for session in sessions] == [
        "Plenary I",
        "Poster Session (Friday)",
        "Plenary V",
    ]
    assert [session.day for session in sessions] == [
        "2026-12-11",
        "2026-12-11",
        "2026-12-12",
    ]
    assert sessions[0].chair is not None
    assert sessions[0].papers[0].title.startswith("Generative Learning")
    assert [a.name for a in sessions[0].papers[0].authors] == ["Xiaoxia Shi"]
    poster = sessions[1].papers[0]
    assert poster.authors[0].name == "Gevorg Khandamiryan"
    # Poster slot comes from the session line, not the later keynote time.
    assert (poster.start, poster.end) == ("12:40", "14:10")
    assert sessions[2].papers[0].title.startswith("Average Treatment Effects")


def test_ec2_2025_timed_paper_poster_and_lecture():
    from extract.program_suite import parse_ec2_2025

    lines = [
        "Day 1: December 5, Friday",
        "Session 1: 9:00 - 10:30 - Chair: Pat Chair (USI and SFI)",
        "9:00 - 9:30 - A Timed Paper, joint with",
        "Co Author (University of Bristol)",
        "Presenter: Ada Presenter (University of Zurich)",
        "10:30 - 11:00 - Coffee Break",
        "12:40 - 14:10 - Lunch + Poster Session 1 (Format: A1 vertical)",
        "A Poster Paper",
        "Presenter: Poster Person (Bank of Canada)",
        "16:50 - 17:30 Invited Lecture: Yoosoon Chang (Indiana University)",
        "A Lecture Title, joint with Sangmyung Ha (Indiana University)",
        "Day 2: December 6, Saturday",
        "Session 2: 9:00 - 10:30 - Chair: Martina Pons (University of Zurich)",
        "9:40 - 10:05 - Second Paper",
        "Presenter: Martina Pons (University of Zurich)",
    ]
    sessions = parse_ec2_2025(CONFERENCES["ec2-2025"], lines)
    assert [session.title for session in sessions] == [
        "Session 1",
        "Poster Session 1",
        "Invited Lecture",
        "Session 2",
    ]
    assert [paper.title for paper in sessions[0].papers] == ["A Timed Paper"]
    assert [a.name for a in sessions[0].papers[0].authors] == [
        "Ada Presenter",
        "Co Author",
    ]
    assert sessions[0].papers[0].authors[0].institutions == ["University of Zurich"]
    assert sessions[1].papers[0].authors[0].name == "Poster Person"
    assert sessions[2].papers[0].title == "A Lecture Title"
    assert sessions[3].papers[0].title == "Second Paper"


def test_eep_detailed_sessions_keep_chairs_presenters_and_discussants():
    lines = [
        "Session 1:",
        "PUBLIC ECONOMICS",
        "May 21, 2026 11:30 to 13:30",
        "Location: Room A",
        "Session Chair:",
        "Ada Chair",
        ", Universidad de Valladolid",
        "Session type: contributed",
        "A Paper Title",
        "Presented by:",
        "Grace Presenter",
        ", University of Sevilla",
        "Discussant:",
        "Alan Discussant",
        ", AQR, University of Barcelona",
        "Session 2:",
        "SECOND SESSION",
        "May 22, 2026 09:00 to 11:00",
        "Location: Room B",
        "Session Chair:",
        "Ada Chair",
        ", Universidad de Valladolid",
        "Session type: contributed",
        "Another Paper",
        "Presented by:",
        "Grace Presenter",
        ", University of Sevilla",
    ]
    sessions = parse_eep(CONFERENCES["eep-2026"], lines)
    assert [session.title for session in sessions] == [
        "PUBLIC ECONOMICS",
        "SECOND SESSION",
    ]
    assert sessions[0].day == "2026-05-21"
    assert sessions[0].chair.name == "Ada Chair"
    paper = sessions[0].papers[0]
    assert paper.title == "A Paper Title"
    assert paper.authors[0].name == "Grace Presenter"
    assert paper.authors[0].is_presenter is True
    assert paper.authors[0].institutions == ["University of Sevilla"]
    assert paper.discussant.name == "Alan Discussant"
    assert paper.discussant.institutions == ["AQR, University of Barcelona"]
    assert sessions[1].papers[0].discussant is None
    assert validate_sessions(sessions) == []


def test_scficf_pdf_keeps_split_names_papers_and_discussants():
    lines = [
        "Monday, June 29",
        "13:20 Session 1",
        "Chair & Organizer",
        "Sotirios",
        "Kokas",
        "Essex Business School",
        "20 minutes",
        "Presenter",
        "Emanuel",
        "Mönch",
        "Frankfurt School of Finance & Management",
        "Reaching for Beta",
        "10+10 minutes",
        "Discussant + Q&A",
        "Melina",
        "Papoutsi",
        "European Central Bank",
    ]
    sessions = parse_scficf(CONFERENCES["scficf-2026"], lines)
    assert len(sessions) == 1
    session = sessions[0]
    assert session.title == "Session 1"
    assert session.day == "2026-06-29"
    assert session.chair.name == "Sotirios Kokas"
    paper = session.papers[0]
    assert paper.title == "Reaching for Beta"
    assert paper.start == "13:20"
    assert paper.authors[0].name == "Emanuel Mönch"
    assert paper.authors[0].institutions == [
        "Frankfurt School of Finance & Management"
    ]
    assert paper.discussant.name == "Melina Papoutsi"
    assert validate_sessions(sessions) == []


def test_swcfi_dom_parses_sessions_posters_and_keynote(tmp_path: Path):
    html = """
    <h2>Monday,May11, 2026</h2>
    <h3>Session 1:Monetary policy(BIS Session)</h3>
    <p>Chair:Ryan Banerjee (Bank for International Settlements)</p>
    <p>09:15–10:00</p>
    <h3>Ample Reserves for Whom?</h3>
    <p>Junko Oguri(Northwestern University),Cristoforo Pizzimenti (Northwestern University)</p>
    <p>Discussant:Francesca Barbiero(European Central Bank)</p>
    <h3>Poster Session 1</h3>
    <p>15:30–16:45</p>
    <p>Global Banks' Expectations, byXiang Li (Halle Institute),Steven Ongena (University of Zurich)</p>
    <h3>Keynote Speech</h3>
    <h3>Tracing the Sources of Fragility</h3>
    <p>Itay Goldstein(Wharton School)</p>
    """
    path = tmp_path / "program.html"
    path.write_text(html, encoding="utf-8")
    sessions = parse_swcfi(CONFERENCES["swcfi-2026"], path)
    assert [session.title for session in sessions] == [
        "Session 1: Monetary policy(BIS Session)",
        "Poster Session 1",
        "Keynote Speech",
    ]
    assert sessions[0].day == "2026-05-11"
    assert sessions[0].chair.name == "Ryan Banerjee"
    assert sessions[0].papers[0].authors[0].name == "Junko Oguri"
    assert sessions[0].papers[0].discussant.name == "Francesca Barbiero"
    assert sessions[1].papers[0].title == "Global Banks' Expectations"
    assert sessions[1].papers[0].authors[1].name == "Steven Ongena"
    assert sessions[2].papers[0].authors[0].name == "Itay Goldstein"
    assert validate_sessions(sessions) == []


def test_cmrc_timeline_keeps_research_papers_and_posters(tmp_path: Path):
    html = """
    <section id="conf-section-agenda"><ul>
      <li class="date-title"><span>Tuesday, October 6</span></li>
      <li class="left"><div class="timeline-inner">
        <time class="time">11:00 a.m.</time>
        <h6 class="title">Research Paper Session 1<br/><strong><em>Theme</em></strong></h6>
        <div>
          <div class="agenda-subitem">
            <a href="/paper.pdf">First Paper</a>
            <div><a class="author-link" href="/contact">Ada Author</a>, University of X</div>
            <a href="/slides.pdf">Presentation Slides (PDF)</a>
          </div>
          <div class="agenda-subitem">Research Session Audience Q&amp;A</div>
        </div>
      </div></li>
      <li class="left"><div class="timeline-inner">
        <h6 class="title">Poster Papers</h6>
        <div class="agenda-subitem">
          <a href="/poster.pdf">Poster Title</a>
          <div><a class="author-link" href="/contact">Grace Poster</a>, Bank Y</div>
        </div>
      </div></li>
    </ul></section>
    """
    path = tmp_path / "agenda.html"
    path.write_text(html, encoding="utf-8")
    sessions = parse_cmrc(CONFERENCES["cmrc-2026"], path)
    assert [session.title for session in sessions] == [
        "Research Paper Session 1: Theme",
        "Poster Papers",
    ]
    assert sessions[0].day == "2026-10-06"
    assert sessions[0].papers[0].title == "First Paper"
    assert sessions[0].papers[0].authors[0].name == "Ada Author"
    assert sessions[0].papers[0].authors[0].institutions == ["University of X"]
    assert sessions[1].papers[0].authors[0].name == "Grace Poster"
    assert validate_sessions(sessions) == []


def test_snbgruv_reads_panels_sessions_and_keynotes():
    conf = CONFERENCES["snbgruv-2025"]
    path = _archived_pdf(Path("data/raw/snbgruv-2025"), conf["source_url"])
    sessions = parse_snbgruv(conf, [], path)
    assert [session.title for session in sessions] == [
        "Policy Keynote: Monetary Policy in a Context of Extreme Uncertainty",
        (
            "Governors' Panel 1: Assessing the Financial and Economic Implications of "
            "New Sources of Uncertainty"
        ),
        "Governors' Panel 2: Challenges for Monetary Policy and Communication",
        "Session 1: Monetary Policy",
        "Academic Keynote: Geoeconomics",
        "Session 2: Labor",
        "Session 3: Geoeconomics",
    ]
    assert sum(len(session.papers) for session in sessions) == 11
    papers = {paper.title: paper for session in sessions for paper in session.papers}
    news = papers["Monetary Policy in the News: Communication Pass-Through and Inflation"]
    assert news.authors[0].name == "Fiorella De Fiore"
    assert news.authors[0].institutions == ["Bank for International Settlements"]
    assert news.discussant.name == "Michael Ehrmann"
    assert (news.start, news.end) == ("13:45", "14:30")
    panel = sessions[1]
    assert panel.chair.name == "Andréa M. Maechler"
    assert len(panel.papers[0].authors) == 4
    assert sessions[3].chair.name == "Frank Smets"
    assert validate_sessions(sessions) == []


def test_iwhw_reads_sessions_keynotes_posters_and_discussants():
    conf = CONFERENCES["iwhw-2026"]
    path = _archived_pdf(Path("data/raw/iwhw-2026"), conf["source_url"])
    lines = _merge_wrapped(_pdf_lines(path))
    sessions = parse_iwhw(conf, lines)
    titles = [session.title for session in sessions]
    assert titles == [
        "Session A1: Production Networks and Sectoral Dynamics in the Euro Area",
        "Keynote Lecture",
        "Session A2: Monetary Policy Shocks: External Instruments and Macroeconomic Effects",
        "Keynote Lecture",
        "Session B1: Inflation Drivers: Sectoral Shocks and Expectations",
        "Session B2: Global Risks: Climate and Geopolitics",
        (
            "Session B3: Advances in Structural VARs: Identification Restrictions and "
            "Transmission Channels"
        ),
        "Poster Session I",
        "Poster Session II",
    ]
    assert sum(len(session.papers) for session in sessions) == 35
    papers = [paper for session in sessions for paper in session.papers]
    assert all(p.title != "Concluding Remarks" for p in papers)
    news = next(p for p in papers if p.title.startswith("Between Weak and Contaminated"))
    assert news.title.endswith("Imperfect Instruments")
    assert news.authors[0].name == "Étienne Latulippe"
    assert news.authors[0].institutions == ["University of British Columbia"]
    assert news.discussant.name == "Kenneth M. Rich"
    assert (news.start, news.end) == ("17:00", "18:45")
    assert sessions[0].chair.name == "Katja Heinisch"
    poster_two = sessions[8].papers[7]
    assert [author.name for author in poster_two.authors] == [
        "Julius Ferenczffy",
        "Katja Heinisch",
    ]
    assert validate_sessions(sessions) == []


@pytest.mark.parametrize("edition", sorted(CONFERENCES))
def test_archived_programme_parses_without_validation_errors(edition):
    _conf, sessions = parse_edition(edition, Path("data/raw") / edition)
    assert sessions, edition
    assert sum(len(session.papers) for session in sessions) > 0
    assert validate_sessions(sessions) == []

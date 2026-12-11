"""AEA/ASSA preliminary-program extractor: offline session parsing and JEL tags."""
from __future__ import annotations

import json
from pathlib import Path

from collect import aea as aea_collect
from extract import aea

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "aea"
SESSION_HTML = (FIXTURES / "session.html").read_bytes()

META = {
    "session_id": "1773",
    "ordinal": 9,
    "title": "Exploring Innovative Pedagogy in Economics Education",
    "room": "Grand Hyatt Washington",
    "date": "2027-01-04",
    "start_minutes": 615,
}


def test_split_title_jel_extracts_and_strips_tag():
    title, jel = aea.split_title_jel(
        "A Heckscher-Ohlin Hypothesis of Multinational Production    (F1)"
    )
    assert title == "A Heckscher-Ohlin Hypothesis of Multinational Production"
    assert jel == "F1"


def test_split_title_jel_handles_multiple_codes():
    title, jel = aea.split_title_jel("Trend Inflation (E3, C3)")
    assert title == "Trend Inflation"
    assert jel == "E3, C3"


def test_split_title_jel_ignores_non_jel_parentheses():
    title, jel = aea.split_title_jel("Evidence from Household Surveys (2010-2024)")
    assert title == "Evidence from Household Surveys (2010-2024)"
    assert jel is None


def test_split_title_jel_strips_programme_number_only_without_tag():
    title, jel = aea.split_title_jel("(A12) Trade and Growth")
    assert title == "Trade and Growth"
    assert jel is None


def test_parse_session_page_reads_papers_authors_and_abstracts():
    session = aea.parse_session_page(SESSION_HTML, META)
    assert session is not None
    assert session.name == "Exploring Innovative Pedagogy in Economics Education"
    assert session.room == "Grand Hyatt Washington"
    assert session.starts_at == "2027-01-04T10:15"
    assert session.ordinal == 9
    assert len(session.papers) == 4
    first = session.papers[0]
    assert first.title.startswith("Teaching Economics Through Metaphor")
    assert first.abstract and len(first.abstract) > 100
    authors = [(a.name, a.affiliation_raw) for a in first.authors]
    assert authors == [
        ("Scott Wolla", "Federal Reserve Bank of St. Louis"),
        ("Peter Coy", "Freelance Journalist"),
    ]
    assert first.authors[0].is_presenter is True


def test_presenter_marker_is_tri_state():
    session = aea.parse_session_page(SESSION_HTML, META)
    paper = next(p for p in session.papers if p.title.startswith("Page One Economics"))
    presenters = [a.name for a in paper.authors if a.is_presenter]
    assert presenters == ["Siny Joseph"]
    non_presenter = paper.authors[1]
    assert non_presenter.is_presenter is None


def test_listing_order_is_ordered_and_deduplicated(tmp_path):
    payload = {
        "searchResultsHtml": """
        <section class="session-results-group">
          <h2 class="session-date">Saturday, January 2</h2>
          <article class="session-item">
            <h3 class="title"><a href="preliminary/1935?q=x">AEA Poster Session</a></h3>
            <section class="event-info"><span class="location">Poster Session</span></section>
            <section class="event-info">
              <h4 class="date-time"><span class="date">Saturday, Jan. 2, 2027
                <span class="time">1:30 PM - 9:00 PM (EST)</span></span></h4>
              <div class="location">Walter E. Washington Convention Center</div>
              <span class="association-name label">Hosted By:</span>
              <span class="association-name">American Economic Association</span>
            </section>
          </article>
          <article class="session-item">
            <h3 class="title"><a href="preliminary/1935?q=y">AEA Poster Session</a></h3>
          </article>
        </section>
        """
    }
    order = aea._listing_order(payload)
    assert [item["session_id"] for item in order] == ["1935"]
    entry = order[0]
    assert entry["ordinal"] == 1
    assert entry["date"] == "2027-01-02"
    assert entry["start_minutes"] == 13 * 60 + 30
    assert entry["room"] == "Walter E. Washington Convention Center"
    assert entry["host"] == "American Economic Association"


def test_parse_search_payload_finds_unique_sessions():
    payload = json.dumps(
        {
            "searchResultsHtml": (
                '<article class="session-item"><h3 class="title">'
                '<a href="preliminary/12?q=a">One</a></h3></article>'
                '<article class="session-item"><h3 class="title">'
                '<a href="preliminary/12?q=b">One again</a></h3></article>'
                '<article class="session-item"><h3 class="title">'
                '<a href="preliminary/13?q=c">Two</a></h3></article>'
            )
        }
    ).encode()
    # The collector only locates links; titles are parsed by extract.aea.
    base = "https://www.aeaweb.org/conference/2027/preliminary"
    refs = aea_collect.parse_search_payload(payload, base)
    assert [ref.session_id for ref in refs] == ["12", "13"]
    assert refs[0].url == "https://www.aeaweb.org/conference/2027/preliminary/12"


def test_parse_search_payload_handles_program_links_for_past_years():
    payload = json.dumps(
        {
            "searchResultsHtml": (
                '<article class="session-item"><h3 class="title">'
                '<a href="program/1043?q=a">Past one</a></h3></article>'
                '<article class="session-item"><h3 class="title">'
                '<a href="program/1044?q=b">Past two</a></h3></article>'
            )
        }
    ).encode()
    base = "https://www.aeaweb.org/conference/2025/program"
    refs = aea_collect.parse_search_payload(payload, base)
    assert [ref.session_id for ref in refs] == ["1043", "1044"]
    assert refs[0].url == "https://www.aeaweb.org/conference/2025/program/1043"


def test_extract_csrf_reads_meta_token():
    html = b'<meta name="csrf-token" content="abc123">'
    assert aea_collect.extract_csrf(html) == "abc123"
    assert aea_collect.extract_csrf(b"<html></html>") is None

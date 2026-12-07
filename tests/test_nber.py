from __future__ import annotations

import sqlite3

from collect.nber import agenda_url, discover_conf_id, discover_program_pages
from extract.nber import parse_agenda

INDEX = """
<a href="/conferences/si-2026-labor-studies">SI 2026 Labor Studies</a>
<a href="/conferences/si-2026-asset-pricing">SI 2026 Asset Pricing</a>
<a href="/conferences/entrepreneurship-research-boot-camp-summer-2026">Boot Camp</a>
<a href="/conferences/reimbursements">Reimbursements</a>
<a href="https://example.org/conferences/si-2026-nope">Elsewhere</a>
"""

PAGE = """
<a href="https://conference.nber.org/agenda/simple_printable?conf_id=SI26LAB">Print</a>
"""

AGENDA = """
<table>
  <tr class="agenda-entry">
    <td><strong>SI 2026 Labor Studies</strong></td>
    <td><span class="room">Room: Skyline ABC</span></td>
  </tr>
  <tr class="agenda-entry">
    <td class="agenda-entry__time">9:00 am</td>
    <td class="agenda-entry__info">
      <p><em>Work and Wages</em></p>
      <div class="paper-authors"><div>
        <span class="author-name ">Ada Lovelace</span>,
        <span class="affiliation">University of London and NBER</span>
        <br>
        <span class="author-name ">Grace Hopper</span>,
        <span class="affiliation">Yale University</span>
      </div></div>
      <div class="paper-discussants">
        Discussant:<br>
        <span class="discussant-name">Jean Bartik</span>,
        <span class="affiliation">NBER</span>
      </div>
    </td>
  </tr>
  <tr class="agenda-entry">
    <td class="agenda-entry__time">10:00 am</td>
    <td><div class="schedule-item-text schedule-item-break">Break</div></td>
  </tr>
  <tr class="agenda-entry">
    <td class="agenda-entry__time">10:15 am</td>
    <td class="agenda-entry__info">
      <p><em>Second Paper</em></p>
      <div class="paper-authors"><div>
        <span class="author-name ">TBA</span>
        <br>
        <span class="author-name ">Katherine Johnson</span>,
        <span class="affiliation">NASA</span>
      </div></div>
    </td>
  </tr>
</table>
"""


def test_discover_program_pages_keeps_nber_subconferences_and_boot_camps():
    pages = discover_program_pages(INDEX, "https://www.nber.org/conferences/summer-institute-2026")
    assert pages == [
        "https://www.nber.org/conferences/entrepreneurship-research-boot-camp-summer-2026",
        "https://www.nber.org/conferences/si-2026-asset-pricing",
        "https://www.nber.org/conferences/si-2026-labor-studies",
    ]


def test_discover_conf_id_and_agenda_url():
    assert discover_conf_id(PAGE) == "SI26LAB"
    assert agenda_url("SI26LAB") == (
        "https://conference.nber.org/agenda/simple_printable?conf_id=SI26LAB"
    )


def test_parse_agenda_makes_one_session_with_authors_and_discussants():
    session = parse_agenda(AGENDA, raw_file_id="raw_test", ordinal=1)
    assert session.name == "SI 2026 Labor Studies"
    assert session.room == "Skyline ABC"
    assert [paper.title for paper in session.papers] == ["Work and Wages", "Second Paper"]

    first = session.papers[0]
    assert [(author.name, author.role) for author in first.authors] == [
        ("Ada Lovelace", "author"),
        ("Grace Hopper", "author"),
        ("Jean Bartik", "discussant"),
    ]
    assert first.authors[0].affiliation_raw == "University of London and NBER"
    assert first.authors[2].is_presenter is False

    second = session.papers[1]
    assert [author.name for author in second.authors] == ["Katherine Johnson"]


def test_parse_agenda_ignores_break_rows():
    session = parse_agenda(AGENDA, raw_file_id="raw_test", ordinal=1)
    assert all("Break" not in paper.title for paper in session.papers)


def test_archived_agenda_query_requires_registered_raw_files():
    from extract.nber import archived_agendas

    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.execute(
        "CREATE TABLE raw_file (raw_file_id TEXT, edition_id TEXT, source_url TEXT, "
        "storage_path TEXT)"
    )
    try:
        archived_agendas(connection, "sic-2026")
    except ValueError as exc:
        assert "no archived NBER agendas" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("expected ValueError")

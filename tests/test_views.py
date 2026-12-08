"""Stage 4 views expose only current approved matches."""
from __future__ import annotations

from pathlib import Path

import pytest

from schema import migrate as migrate_mod
from schema.db import connect

NOW = "2026-12-05T00:00:00+00:00"
SHA = "f" * 64


@pytest.fixture
def db(tmp_path: Path):
    path = tmp_path / "views.sqlite"
    migrate_mod.migrate(path)
    connection = connect(path)
    seed(connection)
    yield connection
    connection.close()


def add_non_authors(connection):
    """Attach a discussant and a session chair to the seeded paper (not authors)."""
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, affiliation_raw, position, is_presenter, role, extractor_name, "
        "extractor_version, extracted_at) VALUES ('pa3', 'paper', 'raw', 'Jean', "
        "'NBER', 3, 0, 'discussant', 'x', '1', ?)",
        (NOW,),
    )
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, affiliation_raw, position, role, extractor_name, "
        "extractor_version, extracted_at) VALUES ('pa4', 'paper', 'raw', 'Chair One', "
        "'MIT', 4, 'chair', 'x', '1', ?)",
        (NOW,),
    )
    connection.commit()


def seed(connection):
    connection.execute(
        "INSERT INTO series (series_id, name, short_name, created_at) VALUES (?, ?, ?, ?)",
        ("series", "Series", "SER", NOW),
    )
    connection.execute(
        "INSERT INTO edition (edition_id, series_id, year, status, created_at) "
        "VALUES ('ed-2026', 'series', 2026, 'extracted', ?)",
        (NOW,),
    )
    for name, status in (("MIT", "matched"), ("NBER", "matched"), ("Local Place", "unmatched")):
        connection.execute(
            "INSERT INTO institution (institution_id, canonical_name, source, ror_status, "
            "created_at) VALUES (?, ?, ?, ?, ?)",
            (name.lower(), name, "ror" if status == "matched" else "local", status, NOW),
        )
    connection.execute(
        "INSERT INTO raw_file (raw_file_id, edition_id, source_url, captured_at, sha256, "
        "storage_path, byte_size, fetch_method) VALUES ('raw', 'ed-2026', 'u', ?, ?, "
        "'p', 4000, 'static')",
        (NOW, SHA),
    )
    connection.execute(
        "INSERT INTO session (session_id, edition_id, raw_file_id, name, extractor_name, "
        "extractor_version, extracted_at) VALUES ('sess', 'ed-2026', 'raw', 'Session', "
        "'x', '1', ?)",
        (NOW,),
    )
    connection.execute(
        "INSERT INTO paper (paper_id, session_id, raw_file_id, title, extractor_name, "
        "extractor_version, extracted_at) VALUES ('paper', 'sess', 'raw', 'Paper', "
        "'x', '1', ?)",
        (NOW,),
    )
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, affiliation_raw, position, extractor_name, extractor_version, "
        "extracted_at) VALUES ('pa1', 'paper', 'raw', 'Ada', 'MIT and NBER', 1, 'x', '1', ?)",
        (NOW,),
    )
    connection.execute(
        "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
        "author_name_raw, affiliation_raw, position, extractor_name, extractor_version, "
        "extracted_at) VALUES ('pa2', 'paper', 'raw', 'Grace', 'Local Place', 2, 'x', '1', ?)",
        (NOW,),
    )

    def match(match_id, author, raw, institution, status, supersedes=None):
        connection.execute(
            "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, "
            "raw_file_id, affiliation_raw, institution_id, method, confidence, status, "
            "evidence_json, supersedes, created_at) VALUES (?, ?, 'raw', ?, ?, "
            "'manual', 1.0, ?, '{}', ?, ?)",
            (match_id, author, raw, institution, status, supersedes, NOW),
        )

    match("m1", "pa1", "MIT and NBER", "mit", "auto")
    match("m2", "pa1", "MIT and NBER", "nber", "confirmed")
    match("m3", "pa2", "Local Place", "local place", "review")
    match("m4", "pa2", "Local Place", None, "rejected")
    match("m5", "pa2", "Local Place", "local place", "auto")
    match("m6", "pa2", "Local Place", "local place", "confirmed", supersedes="m5")
    connection.execute(
        "INSERT INTO institution_alias (alias, institution_id, source, created_at) "
        "VALUES ('MIT', 'mit', 'alias', ?)",
        (NOW,),
    )
    connection.commit()


def test_approved_match_excludes_review_rejected_and_superseded(db):
    rows = db.execute("SELECT affiliation_match_id FROM v_approved_match").fetchall()
    assert {row[0] for row in rows} == {"m1", "m2", "m6"}


def test_paper_authors_aggregates_multi_affiliation(db):
    row = db.execute(
        "SELECT institution_names, institution_ids, pending_review_matches "
        "FROM v_paper_authors WHERE paper_author_id = 'pa1'"
    ).fetchone()
    assert row["institution_names"] == "MIT; NBER"
    assert set(row["institution_ids"].split("; ")) == {"mit", "nber"}
    assert row["pending_review_matches"] == 0


def test_paper_author_institutions_has_one_row_per_approved_match(db):
    rows = db.execute(
        "SELECT institution_id, ror_status FROM v_paper_author_institutions "
        "ORDER BY institution_id"
    ).fetchall()
    assert [(row["institution_id"], row["ror_status"]) for row in rows] == [
        ("local place", "unmatched"),
        ("mit", "matched"),
        ("nber", "matched"),
    ]


def test_no_review_or_rejected_names_leak(db):
    for view in ("v_paper_authors", "v_paper_author_institutions",
                 "v_institution_papers", "v_edition_summaries"):
        text = " ".join(
            str(value) for row in db.execute(f"SELECT * FROM {view}") for value in row
        )
        assert "rejected" not in text


def test_edition_summary_counts_approved_only(db):
    row = db.execute("SELECT * FROM v_edition_summaries").fetchone()
    assert row["sessions"] == 1
    assert row["papers"] == 1
    assert row["authorships"] == 2
    assert row["authors_with_approved_affiliations"] == 2
    assert row["approved_matches"] == 3
    assert row["distinct_institutions"] == 3
    assert row["ror_matched_institutions"] == 2
    assert row["unmatched_institutions"] == 1


def test_institution_papers_and_aliases(db):
    papers = db.execute(
        "SELECT institution_id, paper_title FROM v_institution_papers "
        "ORDER BY institution_id"
    ).fetchall()
    assert [(row["institution_id"], row["paper_title"]) for row in papers] == [
        ("local place", "Paper"),
        ("mit", "Paper"),
        ("nber", "Paper"),
    ]
    alias = db.execute("SELECT * FROM v_institution_aliases").fetchone()
    assert alias["alias"] == "MIT"
    assert alias["canonical_name"] == "MIT"


def test_non_author_roles_excluded_from_author_views(db):
    add_non_authors(db)
    names = {
        row["author_name_raw"]
        for row in db.execute("SELECT author_name_raw FROM v_paper_authors")
    }
    assert names == {"Ada", "Grace"}
    inst_authors = {
        row["paper_author_id"]
        for row in db.execute("SELECT paper_author_id FROM v_paper_author_institutions")
    }
    assert inst_authors == {"pa1", "pa2"}
    uploaders = {
        row["paper_author_id"]
        for row in db.execute("SELECT paper_author_id FROM v_institution_papers")
    }
    assert uploaders == {"pa1", "pa2"}


def test_non_author_roles_not_counted_as_authorships(db):
    add_non_authors(db)
    row = db.execute(
        "SELECT authorships, approved_matches FROM v_edition_summaries"
    ).fetchone()
    assert row["authorships"] == 2  # Ada and Grace only, not the discussant/chair
    assert row["approved_matches"] == 3


def test_non_author_roles_excluded_from_jel_author_list(db):
    add_non_authors(db)
    db.execute(
        "INSERT INTO paper_jel (paper_jel_id, paper_id, letter, code, "
        "code_description, confidence, letter_confidence, model, classified_at) "
        "VALUES ('pj1', 'paper', 'G', 'G10', 'General', 0.9, 0.9, 'm', ?)",
        (NOW,),
    )
    db.commit()
    authors = db.execute("SELECT authors FROM v_paper_jel WHERE paper_id = 'paper'").fetchone()
    assert authors["authors"] == "Ada; Grace"


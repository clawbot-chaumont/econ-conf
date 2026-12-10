"""Offline tests for the three-stage JEL classifier."""

from __future__ import annotations

import csv
import sqlite3
from pathlib import Path

from classify.client import Decision
from classify.models import Paper
from classify.persist import current_paper_ids, save_rows
from classify.pipeline import apply_program_jel, classify_papers, load_papers, write_csv
from classify.program_jel import normalize_title
from classify.prompts import (
    build_state,
    stage1_questions,
    stage2_questions,
    stage3_questions,
)
from classify.taxonomy import Taxonomy
from schema.db import connect
from schema.migrate import migrate


class FakeClient:
    def __init__(self) -> None:
        self.calls = 0
        self.requests: list[tuple[dict, list[dict]]] = []

    def decide(self, state: dict, questions: list[dict]) -> Decision:
        self.calls += 1
        self.requests.append((state, questions))
        answers: dict[str, dict] = {}
        for question in questions:
            name = question["name"]
            if name.endswith("_letter"):
                choice = "G"
            else:
                choice = next(
                    option["value"]
                    for option in question["choices"]
                    if option["value"].startswith("G")
                )
            answers[name] = {
                "type": "choice",
                "name": name,
                "choice": choice,
                "confidence": 0.9,
            }
        return Decision(answers=answers, usage={}, model="fake", raw={})


def make_taxonomy() -> Taxonomy:
    return Taxonomy.load()


def make_papers(count: int = 3) -> list[Paper]:
    return [
        Paper(
            paper_id=f"paper-{index}",
            edition_id="test-2026",
            title=f"Bank lending and monetary policy {index}",
            session="Monetary policy",
        )
        for index in range(count)
    ]


def test_taxonomy_is_complete_and_three_characters() -> None:
    taxonomy = make_taxonomy()
    assert len(taxonomy.letters) == 20
    codes = [code for letter in taxonomy.letters for code in taxonomy.codes_under(letter)]
    assert len(codes) == 856
    for code in codes:
        assert len(code) == 3
        assert code[0] in taxonomy.letters
        assert taxonomy.has_code(code)
        assert taxonomy.code(code).choice_description


def test_letter_group_and_code_choices() -> None:
    taxonomy = make_taxonomy()
    section_choices = taxonomy.letter_choices()
    assert [choice["value"] for choice in section_choices] == taxonomy.letters
    assert [choice["value"] for choice in taxonomy.group_choices("G")] == [
        "G0",
        "G1",
        "G2",
        "G3",
        "G4",
        "G5",
    ]
    g_codes = taxonomy.codes_under("G")
    assert "G21" in g_codes
    assert all(code.startswith("G") for code in g_codes)
    assert all(code in g_codes for code in [c["value"] for c in taxonomy.code_choices("G")])
    assert taxonomy.codes_in_group("G", "G2") == [
        c["value"] for c in taxonomy.code_choices_in_group("G", "G2")
    ]


def test_questions_are_unique_and_use_selected_letter_and_group() -> None:
    taxonomy = make_taxonomy()
    papers = make_papers(2)
    first = stage1_questions(papers, taxonomy)
    second = stage2_questions(papers, ["G", "H"], taxonomy)
    third = stage3_questions(papers, ["G", "H"], ["G1", "H2"], taxonomy)
    assert [q["name"] for q in first] == ["p1_letter", "p2_letter"]
    assert [q["name"] for q in second] == ["p1_group", "p2_group"]
    assert [q["name"] for q in third] == ["p1_code", "p2_code"]
    assert all(option["value"].startswith("G") for option in second[0]["choices"])
    assert all(option["value"].startswith("H") for option in second[1]["choices"])
    assert all(option["value"].startswith("G1") for option in third[0]["choices"])
    assert all(option["value"].startswith("H2") for option in third[1]["choices"])
    assert "Financial Economics" in third[0]["instructions"]
    assert "General Financial Markets" in third[0]["instructions"]


def test_state_carries_papers_and_earlier_stages() -> None:
    papers = make_papers(2)
    state = build_state(papers, ["G", "H"])
    assert state["papers"][0]["id"] == "paper-0"
    assert state["stage1"] == [{"index": 1, "letter": "G"}, {"index": 2, "letter": "H"}]
    state = build_state(papers, ["G", "H"], ["G1", "H2"])
    assert state["stage2"] == [
        {"index": 1, "letter": "G", "group": "G1"},
        {"index": 2, "letter": "H", "group": "H2"},
    ]


def test_load_papers_reads_database(tmp_path: Path) -> None:
    database = tmp_path / "test.sqlite"
    connection = sqlite3.connect(database)
    connection.executescript(
        """
        CREATE TABLE session (session_id TEXT PRIMARY KEY, edition_id TEXT, name TEXT);
        CREATE TABLE paper (paper_id TEXT PRIMARY KEY, session_id TEXT, title TEXT);
        INSERT INTO session VALUES ('s1', 'ed-2026', 'Session A');
        INSERT INTO paper VALUES ('p1', 's1', 'A paper title');
        INSERT INTO paper VALUES ('p2', 's1', '');
        """
    )
    connection.commit()
    connection.close()

    papers = load_papers(database)
    assert [paper.paper_id for paper in papers] == ["p1"]
    assert papers[0].session == "Session A"


def test_apply_program_jel_attaches_hint() -> None:
    papers = make_papers(1)
    enriched = apply_program_jel(papers, {"paper-0": ("G21", "aea-web")})
    assert enriched[0].program_jel == "G21"
    assert enriched[0].program_jel_source == "aea-web"


def test_classify_papers_writes_one_code_and_resumes(tmp_path: Path) -> None:
    taxonomy = make_taxonomy()
    papers = make_papers(3)
    client = FakeClient()
    rows = classify_papers(
        papers,
        taxonomy,
        client=client,
        batch_size=2,
        out_dir=tmp_path,
        log=lambda *_: None,
    )
    assert len(rows) == 3
    assert all(row["code"].startswith("G") for row in rows)
    assert all(row["letter"] == "G" for row in rows)
    assert client.calls == 6  # two requests for each of the three stages
    with open(tmp_path / "classifications.csv", encoding="utf-8") as handle:
        csv_rows = list(csv.DictReader(handle))
    assert len(csv_rows) == 3
    assert {row["paper_id"] for row in csv_rows} == {"paper-0", "paper-1", "paper-2"}

    again = classify_papers(
        papers,
        taxonomy,
        client=client,
        batch_size=2,
        out_dir=tmp_path,
        log=lambda *_: None,
    )
    assert again == []
    assert client.calls == 6


def test_write_csv_keeps_latest_row_per_paper(tmp_path: Path) -> None:
    old = classification_row(
        code="G21", classified_at="2026-12-06T00:00:00+00:00"
    )
    new = classification_row(
        code="G12", classified_at="2026-12-07T00:00:00+00:00"
    )
    path = tmp_path / "classifications.csv"
    write_csv([old, new], path)
    with open(path, encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 1
    assert rows[0]["code"] == "G12"


def test_dry_run_does_not_call_model(tmp_path: Path) -> None:
    taxonomy = make_taxonomy()
    client = FakeClient()
    rows = classify_papers(
        make_papers(2),
        taxonomy,
        client=client,
        out_dir=tmp_path,
        dry_run=True,
        log=lambda *_: None,
    )
    assert rows == []
    assert client.calls == 0
    assert not (tmp_path / "classifications.csv").exists()


def test_normalize_title() -> None:
    assert normalize_title("Banks, Firms & Households!") == "banks firms households"


def seed_classification_db(database: Path) -> None:
    migrate(database)
    connection = connect(database)
    try:
        now = "2026-12-06T00:00:00+00:00"
        connection.execute(
            "INSERT INTO series (series_id, name, short_name, created_at) "
            "VALUES ('series-1', 'Test Conference', 'TEST', ?)",
            (now,),
        )
        connection.execute(
            "INSERT INTO edition (edition_id, series_id, year, status, created_at) "
            "VALUES ('ed-2026', 'series-1', 2026, 'extracted', ?)",
            (now,),
        )
        connection.execute(
            "INSERT INTO raw_file (raw_file_id, edition_id, source_url, captured_at, "
            "sha256, storage_path, byte_size) VALUES ('raw-1', 'ed-2026', "
            "'https://example.test', ?, 'abc', 'data/raw/raw-1', 1)",
            (now,),
        )
        connection.execute(
            "INSERT INTO session (session_id, edition_id, raw_file_id, name, "
            "extractor_name, extractor_version, extracted_at) "
            "VALUES ('s1', 'ed-2026', 'raw-1', 'Session A', 'test', '1', ?)",
            (now,),
        )
        connection.execute(
            "INSERT INTO paper (paper_id, session_id, raw_file_id, title, "
            "extractor_name, extractor_version, extracted_at) "
            "VALUES ('p1', 's1', 'raw-1', 'A Paper', 'test', '1', ?)",
            (now,),
        )
        connection.execute(
            "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
            "author_name_raw, position, extractor_name, extractor_version, extracted_at) "
            "VALUES ('a1', 'p1', 'raw-1', 'Ada Lovelace', 1, 'test', '1', ?)",
            (now,),
        )
        connection.commit()
    finally:
        connection.close()


def classification_row(**overrides: str) -> dict:
    row = {
        "paper_id": "p1",
        "edition_id": "ed-2026",
        "title": "A Paper",
        "session": "Session A",
        "program_jel": "",
        "program_jel_source": "",
        "letter": "G",
        "code": "G21",
        "code_description": "G. Financial Economics, G2. Financial Institutions and Services, "
        "G21. Banks",
        "letter_confidence": "0.9",
        "code_confidence": "0.8",
        "model": "perplexity/pplx-decider-v1.3",
        "classified_at": "2026-12-06T00:00:00+00:00",
    }
    row.update(overrides)
    return row


def test_persist_writes_view_and_is_idempotent(tmp_path: Path) -> None:
    database = tmp_path / "db.sqlite"
    seed_classification_db(database)
    row = classification_row()

    assert save_rows([row], database) == 1
    assert save_rows([row], database) == 0
    assert current_paper_ids(database) == {"p1"}
    assert current_paper_ids(database, model="other") == set()

    connection = connect(database)
    try:
        result = connection.execute(
            "SELECT paper_title, authors, score, code, code_description FROM v_paper_jel"
        ).fetchone()
        assert result["paper_title"] == "A Paper"
        assert result["authors"] == "Ada Lovelace"
        assert result["score"] == 0.8
        assert result["code"] == "G21"
        assert "Banks" in result["code_description"]
    finally:
        connection.close()


def test_persist_supersedes_previous_row(tmp_path: Path) -> None:
    database = tmp_path / "db.sqlite"
    seed_classification_db(database)
    assert save_rows([classification_row()], database) == 1
    newer = classification_row(
        code="G12",
        code_description="G. Financial Economics, G1. General Financial Markets, G12.",
        classified_at="2026-12-07T00:00:00+00:00",
    )
    assert save_rows([newer], database) == 1

    connection = connect(database)
    try:
        current = connection.execute(
            "SELECT code, supersedes FROM v_current_paper_jel"
        ).fetchall()
        assert [row["code"] for row in current] == ["G12"]
        assert current[0]["supersedes"] is not None
        total = connection.execute("SELECT COUNT(*) FROM paper_jel").fetchone()[0]
        assert total == 2
    finally:
        connection.close()


def test_inferred_codes_are_in_taxonomy_and_cover_gaps(tmp_path: Path) -> None:
    from classify import inferred

    taxonomy = make_taxonomy()
    for code, reason in inferred.INFERRED_CODES.values():
        assert taxonomy.has_code(code), code
        assert reason

    database = tmp_path / "db.sqlite"
    seed_classification_db(database)
    connection = connect(database)
    try:
        for paper_id in inferred.INFERRED_CODES:
            connection.execute(
                "INSERT INTO paper (paper_id, session_id, raw_file_id, title, "
                "extractor_name, extractor_version, extracted_at) "
                "VALUES (?, 's1', 'raw-1', 'Gap', 'test', '1', "
                "'2026-12-06T00:00:00+00:00')",
                (paper_id,),
            )
        connection.commit()
    finally:
        connection.close()
    paper_id = next(iter(inferred.INFERRED_CODES))

    rows = inferred._rows(database, taxonomy)
    targets = {row["paper_id"] for row in rows}
    assert paper_id in targets
    for row in rows:
        assert row["model"] == inferred.INFERRED_MODEL
        assert taxonomy.has_code(row["code"])


def test_inferred_skips_already_classified_paper(tmp_path: Path) -> None:
    from classify import inferred

    database = tmp_path / "db.sqlite"
    seed_classification_db(database)
    paper_id = next(iter(inferred.INFERRED_CODES))
    connection = connect(database)
    try:
        connection.execute(
            "INSERT INTO paper (paper_id, session_id, raw_file_id, title, "
            "extractor_name, extractor_version, extracted_at) "
            "VALUES (?, 's1', 'raw-1', 'Gap', 'test', '1', '2026-12-06T00:00:00+00:00')",
            (paper_id,),
        )
        connection.commit()
    finally:
        connection.close()
    assert save_rows([classification_row(paper_id=paper_id)], database) == 1

    rows = inferred._rows(database, make_taxonomy())
    assert all(row["paper_id"] != paper_id for row in rows)

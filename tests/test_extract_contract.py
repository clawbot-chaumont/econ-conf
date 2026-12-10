"""Stage 2 shared Document contract, adapters, routing and persistence."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml

from extract import cli as cli_mod
from extract.adapters import document_from_conftool, document_from_published
from extract.document import (
    Author,
    Document,
    DocumentError,
    Paper,
    Session,
    is_non_paper_title,
    paper_identity,
    stable_id,
)
from extract.persist import persist_document
from extract.router import build_document
from schema.db import connect

NOW = "2026-12-05T00:00:00+00:00"
SHA = "d" * 64


def published_document() -> dict:
    return {
        "conference": {"conference_id": "test-2026"},
        "scrape_metadata": {
            "source_url": "https://example.test/program",
            "pipeline": {"extractor": "extract.test", "extractor_version": "0.2.0"},
        },
        "participants": [
            {"name": "Ada Lovelace", "institutions": ["Analytical Engine Lab"]},
            {"name": "Grace Hopper", "institutions": []},
        ],
        "sessions": [
            {
                "session_title": "Session One",
                "papers": [
                    {
                        "title": "A Paper",
                        "authors": ["Ada Lovelace", "Grace Hopper"],
                        "institutions": ["MIT", "NBER"],
                        "presenter": "Ada Lovelace",
                        "external_id": 42,
                        "pdf_url": "https://example.test/paper.pdf",
                    }
                ],
                "room": "Room 1",
            }
        ],
    }


def seed(connection, edition_id="test-2026", source_url="https://example.test/program"):
    connection.execute(
        "INSERT INTO series (series_id, name, short_name, created_at) VALUES (?, ?, ?, ?)",
        ("series-test", "Test Conference", "TEST", NOW),
    )
    connection.execute(
        "INSERT INTO edition (edition_id, series_id, year, status, created_at) "
        "VALUES (?, 'series-test', 2026, 'collected', ?)",
        (edition_id, NOW),
    )
    connection.execute(
        "INSERT INTO raw_file (raw_file_id, edition_id, source_url, captured_at, sha256, "
        "storage_path, byte_size, fetch_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ("raw-1", edition_id, source_url, NOW, SHA, f"data/raw/{edition_id}/{SHA}.html",
         4000, "static"),
    )
    connection.commit()


def document(**overrides) -> Document:
    values = {
        "edition_id": "test-2026",
        "sessions": [
            Session(
                name="Session One",
                papers=[
                    Paper(
                        title="A Paper",
                        authors=[
                            Author("Ada Lovelace", 1, "Analytical Engine Lab",
                                   is_presenter=True),
                            Author("Grace Hopper", 2, None, is_presenter=False),
                        ],
                    )
                ],
            )
        ],
        "extractor_name": "extract.test",
        "extractor_version": "0.1.0",
        "raw_file_id": "raw-1",
        "source_family": "static_html",
    }
    values.update(overrides)
    return Document(**values)


@pytest.fixture
def db_conn(tmp_path):
    from schema import migrate as migrate_mod

    path = tmp_path / "db.sqlite"
    migrate_mod.migrate(path)
    connection = connect(path)
    seed(connection)
    yield connection
    connection.close()


def test_stable_id_is_content_derived():
    assert stable_id("paper", "a", "b") == stable_id("paper", "a", "b")
    assert stable_id("paper", "a", "b") != stable_id("paper", "a", "c")
    assert len(stable_id("paper", "a")) == len("paper_") + 20


@pytest.mark.parametrize(
    "title",
    [
        "Concluding Remarks",
        "Opening remarks",
        "Welcome address / opening remarks",
        "Closing remarks and end of conference",
        "Panel Discussion",
        "Policy panel",
        "Keynote Address",
        "KEYNOTE ADDRESS: TBA",
        "Best Paper Award Celebration",
        "Poster Session II",
    ],
)
def test_ceremony_titles_are_not_papers(title):
    assert is_non_paper_title(title, author_count=1, has_abstract=False)


def test_name_only_keynote_slot_is_not_a_paper():
    assert is_non_paper_title(
        "Keynote: Esther Duflo", author_count=1, has_abstract=False
    )
    assert is_non_paper_title(
        "Keynote Lecture by Jean Tirole", author_count=1, has_abstract=False
    )


@pytest.mark.parametrize(
    "title",
    [
        "Keynote Speech: Banking Supervision for Slow-Burning Risks",
        "Keynote speech: Features of Good Monetary Policy",
        "Academic Keynote: Geoeconomics",
        "Lunch and the labour supply of mothers",
        "Breaking the Data Chain: The Ripple Effect",
        "Panel Data Evidence on Climate Risk",
        "Addressing Anticipation Effects in Finance",
    ],
)
def test_real_paper_titles_are_kept(title):
    assert not is_non_paper_title(title, author_count=1, has_abstract=False)
    assert not is_non_paper_title(title, author_count=3, has_abstract=True)


def test_keynote_with_abstract_is_kept_even_if_name_like():
    assert not is_non_paper_title(
        "Keynote: Esther Duflo", author_count=1, has_abstract=True
    )


def test_paper_identity_ignores_position_and_whitespace():
    assert paper_identity("session-1", "A Paper") == paper_identity(
        "session-1", "  A   Paper "
    )
    assert paper_identity("session-1", "A Paper") != paper_identity(
        "session-2", "A Paper"
    )
    assert paper_identity("session-1", "A Paper") != paper_identity(
        "session-1", "Another Paper"
    )


def test_document_validation_reports_defects():
    bad = Document(
        edition_id="test-2026",
        sessions=[
            Session(
                name="",
                papers=[
                    Paper(
                        title="",
                        authors=[
                            Author("Author 1", 1, role="keynote"),
                            Author("{'name': 'x'}", 1),
                        ],
                    )
                ],
            )
        ],
        extractor_name="x",
        extractor_version="0",
        raw_file_id="raw-1",
    )
    errors = bad.validate()
    assert any("empty name" in error for error in errors)
    assert any("empty title" in error for error in errors)
    assert any("placeholder/dict author" in error for error in errors)
    assert any("duplicate author position" in error for error in errors)
    assert any("invalid role" in error for error in errors)
    with pytest.raises(DocumentError):
        bad.raise_if_invalid()


def test_document_hash_is_replayable():
    first = document()
    second = document()
    assert first.canonical_hash() == second.canonical_hash()
    second.sessions[0].papers[0].title = "Changed"
    assert first.canonical_hash() != second.canonical_hash()


def test_published_adapter_keeps_per_author_affiliations():
    lookup = {"by_url": {"https://example.test/program": "raw-1"}, "seed": "raw-1"}
    doc = document_from_published(
        published_document(),
        edition_id="test-2026",
        extractor_name="extract.test",
        extractor_version="0.2.0",
        raw_lookup=lookup,
        source_family="static_html",
    )
    authors = doc.sessions[0].papers[0].authors
    assert [(a.name, a.affiliation_raw, a.is_presenter) for a in authors] == [
        ("Ada Lovelace", "Analytical Engine Lab", True),
        ("Grace Hopper", None, False),
    ]
    paper = doc.sessions[0].papers[0]
    assert paper.external_paper_id == "42"
    assert paper.paper_url == "https://example.test/paper.pdf"


def test_conftool_adapter_maps_authors_discussants_and_ids(db_conn):
    record = {
        "raw_file": {"artifact_id": "raw-1"},
        "document": {
            "source": {"url": "https://example.test/program"},
            "session": {"title": "Session One", "room": "A"},
            "papers": [
                {
                    "title": "A Paper",
                    "external_id": 7,
                    "pdf_url": "https://example.test/p.pdf",
                    "authors": [
                        {"name": "Ada", "institutions": ["MIT"], "is_presenter": True},
                        {"name": "Grace", "institutions": [], "is_presenter": False},
                    ],
                    "discussants": [{"name": "Alan", "institution": "NBER"}],
                }
            ],
        },
    }
    lookup = {"by_url": {"https://example.test/program": "raw-1"}, "seed": "raw-1"}
    doc = document_from_conftool([record], edition_id="test-2026", raw_lookup=lookup)
    authors = doc.sessions[0].papers[0].authors
    assert [(a.name, a.position, a.role) for a in authors] == [
        ("Ada", 1, None),
        ("Grace", 2, None),
        ("Alan", 3, "discussant"),
    ]
    assert doc.sessions[0].papers[0].external_paper_id == "7"
    assert doc.validate() == []


def test_persist_document_inserts_rows_and_is_idempotent(db_conn):
    result = persist_document(db_conn, document())
    assert result["status"] == "succeeded"
    assert result["inserted"] is True
    assert db_conn.execute("SELECT COUNT(*) FROM session").fetchone()[0] == 1
    assert db_conn.execute("SELECT COUNT(*) FROM paper").fetchone()[0] == 1
    assert db_conn.execute("SELECT COUNT(*) FROM paper_author").fetchone()[0] == 2
    run = db_conn.execute("SELECT * FROM extraction_run").fetchone()
    assert run["status"] == "succeeded"
    metrics = json.loads(run["metrics_json"])
    assert metrics["papers"] == 1 and metrics["authors"] == 2
    author = db_conn.execute(
        "SELECT is_presenter, role, raw_file_id FROM paper_author "
        "WHERE author_name_raw = 'Grace Hopper'"
    ).fetchone()
    assert tuple(author) == (0, None, "raw-1")

    replay = persist_document(db_conn, document())
    assert replay["replayed"] is True
    assert db_conn.execute("SELECT COUNT(*) FROM paper").fetchone()[0] == 1
    assert db_conn.execute("SELECT COUNT(*) FROM extraction_run").fetchone()[0] == 1


def test_persist_deduplicates_repeated_paper_title_in_session(db_conn):
    source = document()
    source.sessions[0].papers.append(
        Paper(
            title="  a   PAPER ",
            authors=[
                Author("Ada Lovelace", 1, "Analytical Engine Lab", is_presenter=True),
                Author("Grace Hopper", 2, None, is_presenter=False),
            ],
        )
    )
    assert persist_document(db_conn, source)["status"] == "succeeded"
    assert db_conn.execute("SELECT COUNT(*) FROM paper").fetchone()[0] == 1
    assert db_conn.execute("SELECT COUNT(*) FROM paper_author").fetchone()[0] == 2
    session_id = db_conn.execute("SELECT session_id FROM session").fetchone()[0]
    paper_id = db_conn.execute("SELECT paper_id FROM paper").fetchone()[0]
    assert paper_id == paper_identity(session_id, "A Paper")


def test_persist_paper_ids_do_not_shift_when_an_earlier_paper_is_added(db_conn):
    first = document()
    assert persist_document(db_conn, first)["status"] == "succeeded"
    original_id = db_conn.execute("SELECT paper_id FROM paper").fetchone()[0]

    expanded = document()
    expanded.sessions[0].papers.insert(
        0,
        Paper(
            title="Earlier Paper",
            authors=[Author("Alan Turing", 1, "Bletchley Park")],
        ),
    )
    assert persist_document(db_conn, expanded)["status"] == "succeeded"
    ids = {
        row["title"]: row["paper_id"]
        for row in db_conn.execute("SELECT title, paper_id FROM paper")
    }
    assert ids["A Paper"] == original_id
    assert ids["Earlier Paper"] != original_id
    assert len(ids) == 2


def test_persist_validation_failure_writes_failed_run_only(db_conn):
    bad = document()
    bad.sessions[0].papers[0].title = ""
    result = persist_document(db_conn, bad)
    assert result["status"] == "failed"
    assert db_conn.execute("SELECT COUNT(*) FROM session").fetchone()[0] == 0
    run = db_conn.execute("SELECT status, error FROM extraction_run").fetchone()
    assert run["status"] == "failed"
    assert "validation failed" in run["error"]


def test_persist_unknown_raw_file_writes_failed_run(db_conn):
    bad = document(raw_file_id="missing-raw")
    result = persist_document(db_conn, bad)
    assert result["status"] == "failed"
    assert "unknown seed raw_file_id" in result["errors"][0]
    assert db_conn.execute("SELECT COUNT(*) FROM paper").fetchone()[0] == 0
    assert db_conn.execute("SELECT status FROM extraction_run").fetchone()["status"] == "failed"


def test_router_builds_from_published_and_conftool(db_conn, tmp_path: Path):
    published = tmp_path / "data.json"
    published.write_text(json.dumps(published_document()), encoding="utf-8")
    doc = build_document(
        db_conn, edition_id="test-2026", family="static_html", published_path=published
    )
    assert doc.counts()["papers"] == 1

    conftool_dir = tmp_path / "conftool"
    conftool_dir.mkdir()
    record = {
        "raw_file": {"artifact_id": "raw-1"},
        "document": {
            "source": {"url": "https://example.test/program"},
            "session": {"title": "Session One"},
            "papers": [{"title": "A Paper",
                        "authors": [{"name": "Ada", "institutions": []}]}],
        },
    }
    (conftool_dir / "s.json").write_text(json.dumps(record), encoding="utf-8")
    doc = build_document(
        db_conn, edition_id="test-2026", family="conftool",
        conftool_dir=conftool_dir,
    )
    assert doc.counts()["papers"] == 1


def test_cli_dry_run_and_persist_sets_extracted(db_conn, tmp_path: Path):
    registry = {
        "series": [
            {
                "id": "test",
                "name": "Test",
                "short_name": "TEST",
                "editions": [
                    {
                        "id": "test-2026",
                        "year": 2026,
                        "status": "collected",
                        "source_family": "static_html",
                        "legacy": {"published_json": str(tmp_path / "data.json")},
                    }
                ],
            }
        ]
    }
    registry_path = tmp_path / "registry.yaml"
    registry_path.write_text(yaml.safe_dump(registry, sort_keys=False), encoding="utf-8")
    published = tmp_path / "data.json"
    published.write_text(json.dumps(published_document()), encoding="utf-8")
    minimums = tmp_path / "minimums.yaml"
    minimums.write_text("minimums:\n  test-2026: 1\n", encoding="utf-8")

    db_path = Path(db_conn.execute("PRAGMA database_list").fetchone()[2])
    args = [
        "--edition", "test-2026", "--db", str(db_path),
        "--registry", str(registry_path), "--published", str(published),
        "--minimums", str(minimums), "--json",
    ]
    assert cli_mod.main(args + ["--dry-run"]) == 0
    assert db_conn.execute("SELECT COUNT(*) FROM paper").fetchone()[0] == 0
    assert cli_mod.main(args) == 0
    assert db_conn.execute("SELECT COUNT(*) FROM paper").fetchone()[0] == 1
    assert db_conn.execute("SELECT status FROM edition").fetchone()["status"] == "extracted"


def test_cli_reports_unknown_edition(tmp_path: Path):
    registry = tmp_path / "registry.yaml"
    registry.write_text("series: []\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="unknown edition"):
        cli_mod.main([
            "--edition", "missing-2026", "--registry", str(registry),
            "--db", str(tmp_path / "x.sqlite"),
        ])



def test_published_adapter_parses_legacy_dict_authors():
    data = published_document()
    data["sessions"][0]["papers"] = [
        {
            "title": "Legacy Paper",
            "authors": [
                "{'name': 'Ada Lovelace', 'institution': 'Analytical Engine Lab'}",
                {"name": "Grace Hopper", "institution": "Navy"},
            ],
        }
    ]
    lookup = {"by_url": {"https://example.test/program": "raw-1"}, "seed": "raw-1"}
    doc = document_from_published(
        data,
        edition_id="test-2026",
        extractor_name="extract.test",
        extractor_version="0.2.0",
        raw_lookup=lookup,
    )
    authors = doc.sessions[0].papers[0].authors
    assert [(a.name, a.affiliation_raw) for a in authors] == [
        ("Ada Lovelace", "Analytical Engine Lab"),
        ("Grace Hopper", "Navy"),
    ]
    assert doc.validate() == []


def test_published_adapter_skips_authorless_legacy_rows():
    data = published_document()
    data["sessions"][0]["papers"].append({"title": "9:00-11:00 (Lecture Room E)"})
    lookup = {"by_url": {"https://example.test/program": "raw-1"}, "seed": "raw-1"}
    doc = document_from_published(
        data,
        edition_id="test-2026",
        extractor_name="extract.test",
        extractor_version="0.2.0",
        raw_lookup=lookup,
    )
    assert [paper.title for paper in doc.sessions[0].papers] == ["A Paper"]
    assert doc.validate() == []


def test_conftool_router_falls_back_to_published(db_conn, tmp_path):
    from extract.router import build_document

    published = tmp_path / "data.json"
    published.write_text(json.dumps(published_document()), encoding="utf-8")
    doc = build_document(
        db_conn,
        edition_id="test-2026",
        family="conftool",
        published_path=published,
        conftool_dir=tmp_path / "empty",
    )
    assert doc.counts()["papers"] == 1
    assert doc.validate() == []


def test_published_adapter_skips_placeholder_titles_and_authors():
    data = published_document()
    data["sessions"][0]["papers"] = [
        {"title": "TBA", "authors": ["Ada Lovelace"]},
        {"title": "A Paper", "authors": ["Author 3", "Ada Lovelace"]},
    ]
    lookup = {"by_url": {"https://example.test/program": "raw-1"}, "seed": "raw-1"}
    doc = document_from_published(
        data,
        edition_id="test-2026",
        extractor_name="extract.test",
        extractor_version="0.2.0",
        raw_lookup=lookup,
    )
    assert [paper.title for paper in doc.sessions[0].papers] == ["A Paper"]
    assert [author.name for author in doc.sessions[0].papers[0].authors] == [
        "Ada Lovelace"
    ]
    assert doc.validate() == []

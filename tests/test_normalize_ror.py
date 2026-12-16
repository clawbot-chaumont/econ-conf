"""Stage 3 ROR matching, multi-affiliation resolution, flags and review."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from normalize import review as review_mod
from normalize import run as run_mod
from normalize.matcher import resolve
from normalize.ror import (
    DEFAULT_ROR_CSV,
    DEFAULT_ROR_JSON,
    RorIndex,
    normalize_name,
    normalize_variants,
    ror_institution_id,
)
from schema import migrate as migrate_mod
from schema.db import connect

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "ror_sample.csv"
NOW = "2026-12-05T00:00:00+00:00"
SHA = "e" * 64


@pytest.fixture(scope="module")
def index() -> RorIndex:
    return RorIndex.build(FIXTURE, aliases_path=None)


def test_normalize_name_is_match_only():
    assert normalize_name("École  des  Hautes-Études") == "ecole des hautes etudes"
    assert normalize_name("A & B, Inc.") == "a and b inc"


def test_exact_canonical_alias_and_acronym(index: RorIndex):
    assert index.match("European Central Bank").institution.name == "European Central Bank"
    assert index.match("ECB").institution.name == "European Central Bank"
    assert index.match("MIT").institution.name == "Massachusetts Institute of Technology"
    assert index.match("London School of Economics").institution.name == (
        "London School of Economics and Political Science"
    )
    assert index.match("Sciences Po Paris").institution.name == (
        "Institut d'Etudes Politiques de Paris"
    )


def test_ambiguous_and_typo_fuzzy(index: RorIndex):
    shared = index.match("Shared Name")
    assert shared.status == "review"
    assert len(shared.candidates) == 2

    assert index.match("Princeton").institution.name == "Princeton University"

    typo = index.match("Massachusets Institute of Technology")
    assert typo.status == "auto"
    assert typo.method == "fuzzy"
    assert typo.institution.name == "Massachusetts Institute of Technology"

    assert index.match("Unknown Policy Centre").status == "review"


def test_inactive_records_are_not_loaded(index: RorIndex):
    assert index.match("Withdrawn University").institution is None


def test_whole_first_and_safe_multi_affiliation(index: RorIndex):
    whole = resolve("London School of Economics and Political Science", index)
    assert whole.ror_status == "matched"
    assert [item.name for item in whole.institutions] == [
        "London School of Economics and Political Science"
    ]

    multi = resolve("MIT and NBER", index)
    assert multi.ror_status == "matched"
    assert [item.name for item in multi.institutions] == [
        "Massachusetts Institute of Technology",
        "National Bureau of Economic Research",
    ]

    semicolon = resolve("Yale University; NBER", index)
    assert len(semicolon.institutions) == 2

    single = resolve("University of Michigan", index)
    assert [item.name for item in single.institutions] == ["University of Michigan"]

    parent = resolve("Department of Economics, University of Michigan", index)
    assert parent.ror_status == "matched"
    assert [item.name for item in parent.institutions] == ["University of Michigan"]

    compound = resolve("Faculty of Business, Economics, University of Basel", index)
    assert len(compound.institutions) == 1
    assert compound.institutions[0].name == "University of Basel"


def test_comma_location_suffix_is_not_a_second_institution(index: RorIndex):
    miami = resolve("Miami University, Ohio", index)
    assert [item.name for item in miami.institutions] == ["Miami University"]

    queens = resolve("Queen's University, Kingston", index)
    assert [item.name for item in queens.institutions] == ["Queen's University"]

    city_suffix = resolve("MIT, Cambridge", index)
    assert [item.name for item in city_suffix.institutions] == [
        "Massachusetts Institute of Technology"
    ]

    # A real comma-separated co-affiliation is still split.
    two = resolve("Yale, Harvard", index)
    assert sorted(item.name for item in two.institutions) == [
        "Harvard University",
        "Yale University",
    ]


def test_unknown_is_kept_as_unmatched_local(index: RorIndex):
    resolution = resolve("Unknown Policy Centre", index)
    assert resolution.ror_status == "unmatched"
    assert resolution.status == "auto"
    assert resolution.institutions == []


@pytest.mark.skipif(
    not DEFAULT_ROR_JSON.is_file(),
    reason=f"local ROR JSON snapshot missing at {DEFAULT_ROR_JSON}",
)
def test_structured_names_transliteration_and_unit_parent():
    index = RorIndex.build(aliases_path=None)

    fau = index.match("FAU Erlangen -Nurnberg")
    assert fau.status == "auto"
    assert fau.institution is not None
    assert fau.institution.ror_id == "https://ror.org/00f7hpc57"

    oenb = index.match("Oesterreichische Nationalbank")
    assert oenb.status == "auto"
    assert oenb.institution is not None
    assert oenb.institution.ror_id == "https://ror.org/00nkcmy90"
    assert "oesterreichische nationalbank" in normalize_variants(
        "Österreichische Nationalbank"
    )

    unit = resolve("Institute for International Economic Studies; Stockholm University", index)
    assert [item.name for item in unit.institutions] == ["Stockholm University"]

    candidates = index.search("Central Bank of Hungary", limit=5)
    assert "https://ror.org/02awmn551" in [
        item.ror_id for _score, item, _name in candidates
    ]


def seed_authors(connection, rows):
    connection.execute(
        "INSERT INTO series (series_id, name, short_name, created_at) VALUES (?, ?, ?, ?)",
        ("series-test", "Test", "TEST", NOW),
    )
    connection.execute(
        "INSERT INTO edition (edition_id, series_id, year, status, created_at) "
        "VALUES ('test-2026', 'series-test', 2026, 'extracted', ?)",
        (NOW,),
    )
    connection.execute(
        "INSERT INTO raw_file (raw_file_id, edition_id, source_url, captured_at, sha256, "
        "storage_path, byte_size, fetch_method) VALUES ('raw-1', 'test-2026', ?, ?, ?, ?, ?, ?)",
        ("https://example.test/program", NOW, SHA, f"data/raw/test/{SHA}.html", 4000, "static"),
    )
    connection.execute(
        "INSERT INTO session (session_id, edition_id, raw_file_id, name, extractor_name, "
        "extractor_version, extracted_at) VALUES ('session-1', 'test-2026', 'raw-1', "
        "'S', 'x', '1', ?)",
        (NOW,),
    )
    connection.execute(
        "INSERT INTO paper (paper_id, session_id, raw_file_id, title, extractor_name, "
        "extractor_version, extracted_at) VALUES ('paper-1', 'session-1', 'raw-1', "
        "'P', 'x', '1', ?)",
        (NOW,),
    )
    for position, (name, affiliation) in enumerate(rows, start=1):
        connection.execute(
            "INSERT INTO paper_author (paper_author_id, paper_id, raw_file_id, "
            "author_name_raw, affiliation_raw, position, extractor_name, "
            "extractor_version, extracted_at) VALUES (?, 'paper-1', 'raw-1', ?, ?, ?, "
            "'x', '1', ?)",
            (f"author-{position}", name, affiliation, position, NOW),
        )
    connection.commit()


@pytest.fixture
def db(tmp_path: Path):
    path = tmp_path / "db.sqlite"
    migrate_mod.migrate(path)
    connection = connect(path)
    seed_authors(
        connection,
        [
            ("A", "MIT and NBER"),
            ("B", "European Central Bank"),
            ("C", "Unknown Policy Centre"),
            ("D", "Shared Name"),
            ("E", "University of Michigan"),
        ],
    )
    yield connection
    connection.close()


def test_run_persists_matches_and_flags(db, index: RorIndex):
    result = run_mod.resolve_affiliations(db, index)
    assert result["stats"]["author_occurrences"] == 5
    assert result["stats"]["multi_institution_strings"] == 1

    institutions = {
        row["canonical_name"]: row for row in db.execute("SELECT * FROM institution")
    }
    assert institutions["Massachusetts Institute of Technology"]["ror_status"] == "matched"
    assert institutions["Massachusetts Institute of Technology"]["source"] == "ror"
    assert institutions["Unknown Policy Centre"]["ror_status"] == "unmatched"
    assert institutions["Unknown Policy Centre"]["source"] == "local"
    assert institutions["Unknown Policy Centre"]["ror_id"] is None

    matches = db.execute(
        "SELECT affiliation_raw, status, institution_id FROM affiliation_match "
        "ORDER BY affiliation_raw, institution_id"
    ).fetchall()
    assert len(matches) == 6  # MIT+NBER (2), ECB, unknown, review Shared, Michigan
    assert len(
        [row for row in matches if row["affiliation_raw"] == "MIT and NBER"]
    ) == 2
    assert any(row["status"] == "review" for row in matches)

    michigan = db.execute(
        "SELECT COUNT(*) FROM affiliation_match WHERE affiliation_raw = 'University of Michigan'"
    ).fetchone()[0]
    assert michigan == 1

    replay = run_mod.resolve_affiliations(db, index)
    assert replay["stats"]["inserted_matches"] == 0
    assert replay["stats"]["skipped_existing"] == 5
    assert db.execute("SELECT COUNT(*) FROM affiliation_match").fetchone()[0] == 6


def test_review_confirm_and_reject_are_append_only(db, index: RorIndex):
    run_mod.resolve_affiliations(db, index)
    queue = review_mod.list_review(db)
    assert len(queue) == 1
    review_id = queue[0]["affiliation_match_id"]
    mit_id = ror_institution_id("https://ror.org/042nb2s44")

    confirmed = review_mod.confirm(db, review_id, institution_id=mit_id)
    assert confirmed != review_id
    assert review_mod.list_review(db) == []
    row = db.execute(
        "SELECT status, supersedes, institution_id FROM affiliation_match "
        "WHERE affiliation_match_id = ?",
        (confirmed,),
    ).fetchone()
    assert row["status"] == "confirmed"
    assert row["supersedes"] == review_id
    assert row["institution_id"] == mit_id
    alias = db.execute(
        "SELECT institution_id FROM institution_alias WHERE alias = 'Shared Name'"
    ).fetchone()
    assert alias["institution_id"] == mit_id

    # A second review row can be rejected.
    db.execute(
        "INSERT INTO affiliation_match (affiliation_match_id, paper_author_id, raw_file_id, "
        "affiliation_raw, institution_id, method, confidence, status, evidence_json, "
        "supersedes, created_at) VALUES ('review-2', 'author-1', 'raw-1', 'Ambiguous', "
        "NULL, 'fuzzy', 0.5, 'review', '{}', NULL, ?)",
        (NOW,),
    )
    db.commit()
    rejected = review_mod.reject(db, "review-2", note="not real")
    rejected_row = db.execute(
        "SELECT status, supersedes, institution_id FROM affiliation_match "
        "WHERE affiliation_match_id = ?",
        (rejected,),
    ).fetchone()
    assert tuple(rejected_row) == ("rejected", "review-2", None)


def test_run_reports_json_cli(db, capsys, tmp_path: Path):
    db_path = Path(db.execute("PRAGMA database_list").fetchone()[2])
    code = run_mod.main([
        "--db", str(db_path), "--ror-csv", str(FIXTURE), "--json",
    ])
    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["stats"]["inserted_matches"] == 6

    assert review_mod.main(["--db", str(db_path), "list"]) == 0
    out = capsys.readouterr().out
    assert "Shared Name" in out


def test_refresh_unmatched_upgrades_a_curated_alias(db, index: RorIndex, tmp_path: Path):
    import yaml

    run_mod.resolve_affiliations(db, index)
    local = db.execute(
        "SELECT institution_id FROM affiliation_match WHERE affiliation_raw = "
        "'Unknown Policy Centre' AND status = 'auto'"
    ).fetchone()
    assert local is not None

    aliases = tmp_path / "aliases.yaml"
    aliases.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "aliases": {"Unknown Policy Centre": "https://ror.org/042nb2s44"},
            }
        )
    )
    upgraded = RorIndex.build(FIXTURE, aliases_path=aliases)
    result = run_mod.resolve_affiliations(db, upgraded, refresh_unmatched=True)
    assert result["stats"]["inserted_matches"] == 1
    current = db.execute(
        "SELECT i.ror_id FROM affiliation_match am JOIN institution i "
        "ON i.institution_id = am.institution_id "
        "WHERE am.affiliation_raw = 'Unknown Policy Centre' AND am.status = 'auto' "
        "AND NOT EXISTS (SELECT 1 FROM affiliation_match newer "
        "                WHERE newer.supersedes = am.affiliation_match_id)"
    ).fetchone()
    assert current["ror_id"] == "https://ror.org/042nb2s44"
    alias = db.execute(
        "SELECT institution_id FROM institution_alias WHERE alias = 'Unknown Policy Centre'"
    ).fetchone()
    assert alias["institution_id"] == ror_institution_id("https://ror.org/042nb2s44")


def test_comma_separated_multi_affiliation(index: RorIndex):
    resolution = resolve("MIT, NBER", index)
    assert resolution.ror_status == "matched"
    assert [item.name for item in resolution.institutions] == [
        "Massachusetts Institute of Technology",
        "National Bureau of Economic Research",
    ]


def test_review_override_beats_an_exact_ror_alias(tmp_path: Path):
    import yaml

    aliases = tmp_path / "review.yaml"
    aliases.write_text(
        yaml.safe_dump({"version": 1, "review_overrides": ["Shared Name"]})
    )
    index = RorIndex.build(FIXTURE, aliases_path=aliases)
    resolution = resolve("Shared Name", index)
    assert resolution.status == "review"
    assert resolution.method == "manual"
    assert resolution.institutions == []


def test_forced_refresh_tombstones_extra_institutions(db, index: RorIndex, tmp_path: Path):
    import yaml

    run_mod.resolve_affiliations(db, index)
    aliases = tmp_path / "one.yaml"
    aliases.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "aliases": {"NBER": "https://ror.org/042nb2s44"},
            }
        )
    )
    one = RorIndex.build(FIXTURE, aliases_path=aliases)
    run_mod.resolve_affiliations(
        db, one, refresh_raw={"MIT and NBER"}
    )
    current = db.execute(
        "SELECT i.canonical_name FROM affiliation_match am "
        "JOIN institution i ON i.institution_id = am.institution_id "
        "WHERE am.affiliation_raw = 'MIT and NBER' AND am.status = 'auto' "
        "AND NOT EXISTS (SELECT 1 FROM affiliation_match newer "
        "                WHERE newer.supersedes = am.affiliation_match_id) "
        "GROUP BY i.canonical_name"
    ).fetchall()
    assert [row["canonical_name"] for row in current] == [
        "Massachusetts Institute of Technology"
    ]
    tombstones = db.execute(
        "SELECT COUNT(*) FROM affiliation_match am WHERE am.status = 'rejected' "
        "AND am.affiliation_raw = 'MIT and NBER'"
    ).fetchone()[0]
    assert tombstones >= 1


@pytest.mark.skipif(
    not DEFAULT_ROR_CSV.is_file(),
    reason=f"local ROR snapshot missing at {DEFAULT_ROR_CSV}",
)
def test_semicolon_slash_and_conjunction_decomposition():
    index = RorIndex.build()

    slash = resolve("USI Lugano/Swiss Finance Institute", index)
    assert [item.name for item in slash.institutions] == [
        "Università della Svizzera italiana",
        "Swiss Finance Institute",
    ]

    partial = resolve(
        "AQR Capital Management; Yale School of Management; and NBER", index
    )
    assert [item.name for item in partial.institutions] == [
        "Yale University",
        "National Bureau of Economic Research",
    ]
    assert partial.local_names == ["AQR Capital Management"]

    catolica = resolve("ECB and Católica Lisbon", index)
    assert [item.name for item in catolica.institutions] == [
        "European Central Bank",
        "Unidade de Investigação em Gestão e Economia",
    ]

    imperial = resolve("Imperial College London; CEPR; ABFER", index)
    assert [item.name for item in imperial.institutions] == [
        "Imperial College London",
        "Centre for Economic Policy Research",
    ]
    assert imperial.local_names == ["ABFER"]

    nova = resolve("Nova School of Business and Economics, ECGI and CEPR", index)
    assert [item.name for item in nova.institutions] == [
        "NOVA School of Business and Economics",
        "European Corporate Governance Institute",
        "Centre for Economic Policy Research",
    ]

    miami = resolve("Miami University, Ohio", index)
    assert [item.name for item in miami.institutions] == ["Miami University"]

    # "and", ",", ";" and "/" are all separators between two affiliations.
    for raw in (
        "Banque de France/Paris Dauphine University",
        "Banque de France; Université Paris-Dauphine",
        "Banque de France and Université Paris-Dauphine",
        "Banque de France, Université Paris-Dauphine",
    ):
        split = resolve(raw, index)
        assert sorted(item.name for item in split.institutions) == [
            "Banque de France",
            "Université Paris Dauphine-PSL",
        ]

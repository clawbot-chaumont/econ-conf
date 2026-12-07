"""Frozen statistics and structural invariants for the three pilot editions.

These tests describe the legacy published output that the new pipeline must
reproduce or deliberately improve (docs/decisions.md ADR-012).
"""
from __future__ import annotations

import pytest

from tests.support.dataset import (
    affiliations,
    cross_pilot_overlap,
    edition_stats,
    iter_papers,
    iter_participants,
    iter_sessions,
)

PILOT_KEYS = ["afse", "aea", "eea"]
STAT_KEYS = set(edition_stats({}))
METADATA_KEYS = {"folder", "pilot", "known_gap"}


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_publication_shape(key, pilot_documents):
    document = pilot_documents[key]
    assert isinstance(document, dict)
    assert isinstance(document["conference"], dict)
    assert document["conference"]["year"] == 2026
    assert str(document["conference"].get("conference_id", "")).startswith("conf_")
    assert isinstance(document["sessions"], list)
    assert isinstance(document["participants"], list)


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_fixture_covers_every_metric(key, pilot_stats):
    assert STAT_KEYS <= set(pilot_stats[key])
    assert set(pilot_stats[key]) <= STAT_KEYS | METADATA_KEYS


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_stats_match_frozen_baseline(key, pilot_documents, pilot_stats):
    expected = {k: v for k, v in pilot_stats[key].items() if k in STAT_KEYS}
    assert edition_stats(pilot_documents[key]) == expected


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_folder_matches_registry(key, pilot_documents, pilots, pilot_stats):
    edition = next(e for e in pilots if e["series_id"] == key)
    assert pilot_stats[key]["folder"] == edition["legacy"]["folder"]


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_every_paper_has_a_title_and_an_author(key, pilot_documents):
    papers = iter_papers(pilot_documents[key])
    assert papers
    for paper in papers:
        assert str(paper["title"]).strip()
        assert paper["authors"]
        assert all(isinstance(author, str) and author.strip() for author in paper["authors"])


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_paper_count_equals_sum_over_sessions(key, pilot_documents):
    document = pilot_documents[key]
    per_session = sum(len(s.get("papers") or []) for s in iter_sessions(document))
    assert per_session == len(iter_papers(document))


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_stable_ids_are_unique(key, pilot_documents, pilot_stats):
    stats = edition_stats(pilot_documents[key])
    assert stats["duplicate_session_ids"] == 0
    assert stats["duplicate_paper_ids"] == 0
    # AEA is the only pilot with duplicated person ids, and the count is frozen.
    assert stats["duplicate_person_ids"] == pilot_stats[key]["duplicate_person_ids"]


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_every_author_name_is_a_participant(key, pilot_documents):
    stats = edition_stats(pilot_documents[key])
    assert stats["author_names_missing_from_participants"] == 0
    assert stats["participants_missing_name"] == 0


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_authors_with_two_affiliations(key, pilot_documents, pilot_stats):
    """Owner-requested metric: authors listing exactly two institutions.

    These are raw legacy counts and include false splits from the legacy
    `split_affiliations`; see tests/test_affiliation_quality.py (ADR-014).
    """
    stats = edition_stats(pilot_documents[key])
    expected = pilot_stats[key]
    assert stats["participants_two_affiliations"] == expected["participants_two_affiliations"]
    assert stats["participants_multi_affiliation"] == expected["participants_multi_affiliation"]
    assert stats["participants_multi_affiliation"] >= stats["participants_two_affiliations"]
    assert (
        stats["participants_single_affiliation"]
        + stats["participants_multi_affiliation"]
        + stats["participants_without_institution"]
    ) == stats["participants"]
    if stats["participants_multi_affiliation"]:
        assert stats["max_affiliations"] >= 2


@pytest.mark.parametrize("key", PILOT_KEYS)
def test_multi_affiliation_lists_have_no_duplicate_entries(key, pilot_documents):
    for participant in iter_participants(pilot_documents[key]):
        values = affiliations(participant)
        if len(values) >= 2:
            assert len(set(values)) == len(values), participant.get("name")


def test_afse_affiliation_gap_is_documented(pilot_documents, pilot_stats):
    stats = edition_stats(pilot_documents["afse"])
    assert stats["participants_without_institution"] == stats["participants"] == 128
    assert stats["participants_multi_affiliation"] == 0
    assert "does not publish affiliations" in pilot_stats["afse"]["known_gap"]


def test_eea_affiliation_gap_is_documented(pilot_documents, pilot_stats):
    stats = edition_stats(pilot_documents["eea"])
    assert stats["participants_without_institution"] == 137
    assert stats["participants_two_affiliations"] == 63
    assert stats["participants_multi_affiliation"] == 69
    assert "137 participants have no institution" in pilot_stats["eea"]["known_gap"]


def test_aea_empty_sessions_are_documented(pilot_documents, pilot_stats):
    stats = edition_stats(pilot_documents["aea"])
    assert stats["sessions_without_papers"] == 62
    assert stats["duplicate_paper_titles"] == 4
    assert "62 sessions have no paper rows" in pilot_stats["aea"]["known_gap"]


def test_afse_has_one_repeat_presenter(pilot_documents):
    stats = edition_stats(pilot_documents["afse"])
    assert stats["author_slots"] - stats["unique_author_names"] == 1


def test_aea_coauthor_appearances(pilot_documents):
    stats = edition_stats(pilot_documents["aea"])
    assert stats["author_slots"] - stats["participants"] == 736


def test_pilots_cover_three_source_families(pilots):
    assert {e["source_family"] for e in pilots} == {"sciencesconf", "custom", "static_html"}


def test_cross_pilot_author_overlap(pilot_documents, dataset_baseline):
    overlap = cross_pilot_overlap(pilot_documents)
    assert overlap == dataset_baseline["pilots"]
    assert overlap["authors_in_all_three_conferences"] == 0
    assert overlap["authors_in_at_least_two_conferences"] == 59


"""Dataset-wide frozen snapshot and structural checks across all published editions."""
from __future__ import annotations

import pytest

from tests.support.dataset import (
    dataset_snapshot,
    iter_papers,
    iter_participants,
    iter_sessions,
)

EXPECTED_PUBLISHED = 45
EMPTY_EDITIONS = {
    "ac-mfr",
    "cebra2026",
    "ceprps2026",
    "cmrc2026",
    "ecbarc2026",
    "efa2026",
    "essfm2026",
    "gdre2026",
    "gfa2026",
    "mprc2026",
    "pdfm2026",
    "sea2026",
}


def test_every_published_document_parses(all_published):
    assert len(all_published) == EXPECTED_PUBLISHED
    for folder, document in all_published.items():
        assert isinstance(document, dict), folder
        assert isinstance(document.get("conference"), dict), folder
        assert document["conference"].get("name"), folder
        assert document["conference"].get("year"), folder
        assert isinstance(document.get("sessions"), list), folder
        assert isinstance(document.get("participants"), list), folder


def test_snapshot_matches_frozen_baseline(all_published, dataset_baseline):
    expected = {
        key: dataset_baseline[key]
        for key in ("published_editions", "empty_editions", "totals")
    }
    assert dataset_snapshot(all_published) == expected


def test_known_empty_editions(all_published):
    empty = {
        folder
        for folder, document in all_published.items()
        if not iter_sessions(document)
    }
    assert empty == EMPTY_EDITIONS


def test_no_malformed_records(all_published):
    for folder, document in all_published.items():
        for session in document.get("sessions") or []:
            assert isinstance(session, dict), folder
            for paper in session.get("papers") or []:
                assert isinstance(paper, dict), folder
                assert str(paper.get("title", "")).strip(), folder
                for author in paper.get("authors") or []:
                    assert isinstance(author, str) and author.strip(), folder
        for participant in document.get("participants") or []:
            assert isinstance(participant, dict), folder
            assert str(participant.get("name", "")).strip(), folder


def test_dataset_totals_are_explicit(all_published):
    snapshot = dataset_snapshot(all_published)
    totals = snapshot["totals"]
    assert totals["sessions"] == 2323
    assert totals["papers"] == 8579
    assert totals["participants"] == 16056
    assert totals["participants_multi_affiliation"] == 2790
    assert totals["participants_two_affiliations"] == 1991
    assert totals["participants_without_institution"] == 1267
    assert totals["duplicate_person_ids"] == 5
    assert totals["papers_without_authors"] == 516
    assert totals["papers_without_title"] == 0
    assert totals["participants_without_name"] == 0


def test_affiliation_counts_are_coherent(all_published):
    totals = dataset_snapshot(all_published)["totals"]
    without = totals["participants_without_institution"]
    two = totals["participants_two_affiliations"]
    multi = totals["participants_multi_affiliation"]
    participants = totals["participants"]
    assert 0 <= without <= participants
    assert 0 <= two <= multi <= participants
    assert without + multi <= participants


def test_empty_titles_and_names_never_exist(all_published):
    snapshot = dataset_snapshot(all_published)["totals"]
    assert snapshot["papers_without_title"] == 0
    assert snapshot["participants_without_name"] == 0


@pytest.mark.parametrize("folder", ["afse2026", "aea2026", "eea2026"])
def test_pilots_are_part_of_the_dataset(folder, all_published):
    assert folder in all_published
    document = all_published[folder]
    assert iter_papers(document)
    assert iter_participants(document)

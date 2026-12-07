"""Affiliation quality: real multi-affiliations vs legacy splitter artifacts.

The frozen legacy data contains two kinds of "multi-affiliation" records:
real ones (e.g. "Yale University" + "NBER") and false ones created by
`split_affiliations` splitting a single compound name. These tests separate them,
freeze the inventory, and the strict-xfail tests document the defect that Stage 3
must eliminate (docs/decisions.md ADR-014).
"""
from __future__ import annotations

import pytest

from tests.support.dataset import (
    affiliation_looks_like_split,
    affiliation_quality,
    dataset_affiliation_quality,
    iter_papers,
)

PILOTS = ["afse", "aea", "eea"]
REPORTED_PAPER = "Strategic Disintegration"
REPORTED_SESSION = "Geoeconomics, Trade and Industrial Policy"
REPORTED_AUTHOR = "Daniel O'Connor"
REPORTED_INSTITUTION = "University of Michigan"


@pytest.mark.parametrize("key", PILOTS)
def test_inventory_matches_frozen_baseline(
    key, pilot_documents, affiliation_quality_baseline
):
    assert affiliation_quality(pilot_documents[key]) == affiliation_quality_baseline[key]


def test_dataset_inventory_matches_frozen_baseline(
    all_published, affiliation_quality_baseline
):
    assert (
        dataset_affiliation_quality(all_published)
        == affiliation_quality_baseline["dataset"]
    )


def test_multi_affiliation_is_a_small_minority(pilot_documents):
    # AEA and EEA: >70% of authors have exactly one affiliation and <10% have two+.
    for key in ("aea", "eea"):
        quality = affiliation_quality(pilot_documents[key])
        assert quality["single_affiliation"] / quality["participants"] > 0.70
        assert quality["multi_affiliation_records"] / quality["participants"] < 0.10
    # AFSE publishes no affiliations at all (known PDF gap), so neither metric applies.
    afse = affiliation_quality(pilot_documents["afse"])
    assert afse["single_affiliation"] == 0
    assert afse["multi_affiliation_records"] == 0


@pytest.mark.parametrize("key", ["aea", "eea"])
def test_two_affiliation_count_is_inflated_by_false_splits(
    key, pilot_documents, affiliation_quality_baseline
):
    quality = affiliation_quality(pilot_documents[key])
    frozen = affiliation_quality_baseline[key]
    assert quality["two_affiliation_records"] == frozen["two_affiliation_records"]
    assert (
        quality["clean_two_affiliation_records"]
        == frozen["clean_two_affiliation_records"]
    )
    assert quality["clean_two_affiliation_records"] < quality["two_affiliation_records"]


def test_reported_single_affiliation_case_is_correct(pilot_documents):
    """The owner-reported case: one paper, one author, one affiliation."""
    document = pilot_documents["aea"]
    paper = next(p for p in iter_papers(document) if p["title"] == REPORTED_PAPER)
    session = next(
        s
        for s in document["sessions"]
        if any(p.get("paper_id") == paper["paper_id"] for p in s.get("papers") or [])
    )
    participant = next(
        p for p in document["participants"] if p["name"] == REPORTED_AUTHOR
    )

    assert session["session_title"] == REPORTED_SESSION
    assert paper["presenter"] == REPORTED_AUTHOR
    assert paper["author_ids"] == [participant["person_id"]]
    assert participant["institution"] == REPORTED_INSTITUTION
    assert participant["institutions"] == [REPORTED_INSTITUTION]
    assert participant["institution_ids"] and len(participant["institution_ids"]) == 1


@pytest.mark.parametrize(
    "values, expected",
    [
        (
            [
                "London School of Economics and Political Science (LSE)",
                "Political Science (London School of Economics and Political Science (LSE))",
            ],
            True,
        ),
        (["Shanghai University of Finance", "Economics"], True),
        (["Faculty of Business", "Economics", "University of Basel"], True),
        (["Yale University", "NBER"], False),
        (["Cornell University", "NBER"], False),
        (["Stockholm School of Economics", "J-PAL"], False),
        (["University of Michigan"], False),
    ],
)
def test_split_detector_recognizes_known_patterns(values, expected):
    assert affiliation_looks_like_split(values) is expected


@pytest.mark.parametrize("key", ["aea", "eea"])
@pytest.mark.xfail(
    strict=True,
    reason="legacy split_affiliations splits compound institution names; Stage 3 must fix (ADR-014)",
)
def test_no_false_split_records(key, pilot_documents):
    assert affiliation_quality(pilot_documents[key])["false_split_records"] == 0


@pytest.mark.xfail(
    strict=True,
    reason="legacy split_affiliations splits compound institution names; Stage 3 must fix (ADR-014)",
)
def test_no_false_split_records_dataset(all_published):
    assert dataset_affiliation_quality(all_published)["false_split_records"] == 0

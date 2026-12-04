"""Shared, dependency-free helpers for dataset tests.

These functions intentionally read the frozen legacy JSON directly (stdlib only) so
they can also be used to audit the new pipeline output later.
"""
from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any

# Terms that, alone in an affiliation list, reveal a bad split of a single
# institution ("Shanghai University of Finance" + "Economics").
FIELD_WORDS = {
    "economics",
    "political science",
    "finance",
    "management",
    "business",
    "law",
    "sociology",
    "statistics",
    "econometrics",
    "public policy",
    "accounting",
    "marketing",
    "economic history",
    "international affairs",
    "government",
    "policy",
    "science",
    "social science",
}


def load_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def affiliations(participant: dict) -> list[str]:
    """Return the participant's affiliation list, tolerating both legacy shapes."""
    value = participant.get("institutions")
    if isinstance(value, list):
        return [v for v in value if v]
    raw = participant.get("institution")
    if isinstance(raw, list):
        return [v for v in raw if v]
    return [raw] if raw else []


def iter_sessions(document: dict) -> list[dict]:
    return [s for s in document.get("sessions") or [] if isinstance(s, dict)]


def iter_papers(document: dict) -> list[dict]:
    return [
        p
        for session in iter_sessions(document)
        for p in (session.get("papers") or [])
        if isinstance(p, dict)
    ]


def iter_participants(document: dict) -> list[dict]:
    return [p for p in document.get("participants") or [] if isinstance(p, dict)]


def iter_author_names(document: dict) -> list[str]:
    return [
        str(author).strip()
        for paper in iter_papers(document)
        for author in (paper.get("authors") or [])
        if str(author).strip()
    ]


def edition_stats(document: dict) -> dict[str, Any]:
    """Statistics used as the frozen baseline for one edition."""
    sessions = iter_sessions(document)
    papers = iter_papers(document)
    participants = iter_participants(document)
    author_slots = iter_author_names(document)
    participant_names = {p.get("name", "").strip() for p in participants if p.get("name")}
    affiliation_counts = [len(affiliations(p)) for p in participants]
    title_freq = Counter(str(p.get("title", "")).strip() for p in papers if p.get("title"))
    session_ids = [s.get("session_id") for s in sessions if s.get("session_id")]
    paper_ids = [p.get("paper_id") for p in papers if p.get("paper_id")]
    person_ids = [p.get("person_id") for p in participants if p.get("person_id")]

    return {
        "sessions": len(sessions),
        "papers": len(papers),
        "papers_without_authors": sum(1 for p in papers if not p.get("authors")),
        "author_slots": len(author_slots),
        "unique_author_names": len(set(author_slots)),
        "participants": len(participants),
        "unique_participant_names": len(participant_names),
        "participants_without_institution": sum(1 for c in affiliation_counts if c == 0),
        "participants_single_affiliation": sum(1 for c in affiliation_counts if c == 1),
        "participants_two_affiliations": sum(1 for c in affiliation_counts if c == 2),
        "participants_multi_affiliation": sum(1 for c in affiliation_counts if c >= 2),
        "max_affiliations": max(affiliation_counts) if affiliation_counts else 0,
        "sessions_without_papers": sum(1 for s in sessions if not (s.get("papers") or [])),
        "duplicate_paper_titles": sum(1 for n in title_freq.values() if n > 1),
        "papers_per_session_mean": (
            round(len(papers) / len(sessions), 2) if sessions else 0.0
        ),
        "duplicate_session_ids": len(session_ids) - len(set(session_ids)),
        "duplicate_paper_ids": len(paper_ids) - len(set(paper_ids)),
        "duplicate_person_ids": len(person_ids) - len(set(person_ids)),
        "author_names_missing_from_participants": sum(
            1 for name in author_slots if name not in participant_names
        ),
        "participants_missing_name": sum(1 for name in participant_names if not name),
    }


def published_documents(root: Path) -> dict[str, dict]:
    """Map legacy folder name -> published JSON for every edition with output."""
    documents: dict[str, dict] = {}
    for path in sorted((root / "data" / "conferences").glob("*/published/data.json")):
        documents[path.parent.parent.name] = load_json(path)
    return documents


def dataset_snapshot(documents: dict[str, dict]) -> dict[str, Any]:
    """Aggregate snapshot used to protect the frozen legacy dataset."""
    totals = Counter()
    empty: list[str] = []
    for folder, document in documents.items():
        sessions = iter_sessions(document)
        papers = iter_papers(document)
        participants = iter_participants(document)
        if not sessions:
            empty.append(folder)
        counts = [len(affiliations(p)) for p in participants]
        person_ids = [p.get("person_id") for p in participants if p.get("person_id")]
        totals.update(
            {
                "sessions": len(sessions),
                "papers": len(papers),
                "participants": len(participants),
                "empty_sessions": sum(1 for s in sessions if not (s.get("papers") or [])),
                "papers_without_authors": sum(1 for p in papers if not p.get("authors")),
                "papers_without_title": sum(
                    1 for p in papers if not str(p.get("title", "")).strip()
                ),
                "participants_without_name": sum(
                    1 for p in participants if not str(p.get("name", "")).strip()
                ),
                "participants_without_institution": sum(1 for c in counts if c == 0),
                "participants_two_affiliations": sum(1 for c in counts if c == 2),
                "participants_multi_affiliation": sum(1 for c in counts if c >= 2),
                "duplicate_person_ids": len(person_ids) - len(set(person_ids)),
            }
        )

    return {
        "published_editions": len(documents),
        "empty_editions": sorted(empty),
        "totals": dict(totals),
    }


def cross_pilot_overlap(documents: dict[str, dict]) -> dict[str, int]:
    """How many raw author names appear in two or three of the pilot editions."""
    appearances: Counter[str] = Counter()
    for document in documents.values():
        appearances.update(set(iter_author_names(document)))
    return {
        "authors_in_at_least_two_conferences": sum(
            1 for count in appearances.values() if count >= 2
        ),
        "authors_in_all_three_conferences": sum(
            1 for count in appearances.values() if count == 3
        ),
    }


def flatten_editions(registry: dict) -> list[dict]:
    """One flat record per edition, carrying its series context."""
    flattened = []
    for series in registry.get("series", []):
        for edition in series.get("editions", []):
            flattened.append(
                {
                    "series_id": series["id"],
                    "series_name": series["name"],
                    "short_name": series["short_name"],
                    "aliases": list(series.get("aliases") or []),
                    **edition,
                }
            )
    return flattened


def published_path(root: Path, edition: dict) -> Path | None:
    relative = (edition.get("legacy") or {}).get("published_json")
    return (root / relative) if relative else None


def normalize_affiliation(value: str) -> str:
    text = unicodedata.normalize("NFKD", value)
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9 ]+", " ", text.casefold()).strip()


def affiliation_looks_like_split(values: list[str]) -> bool:
    """Heuristic: does this list look like one institution wrongly split in two?

    Flags generic field words ("Economics") and pairs where one affiliation is a
    substring of the other ("LSE" vs "Political Science (LSE)").
    """
    if len(values) < 2:
        return False
    normed = [normalize_affiliation(value) for value in values]
    for value in normed:
        if value in FIELD_WORDS or len(value) <= 2:
            return True
    for index, left in enumerate(normed):
        for right in normed[index + 1 :]:
            if left != right and (left in right or right in left):
                return True
    return False


def affiliation_quality(document: dict) -> dict[str, int]:
    """Count real vs suspicious multi-affiliation records for one edition."""
    participants = iter_participants(document)
    counts = [len(affiliations(p)) for p in participants]
    multi = [p for p in participants if len(affiliations(p)) >= 2]
    false_splits = [p for p in multi if affiliation_looks_like_split(affiliations(p))]
    return {
        "participants": len(participants),
        "single_affiliation": sum(1 for c in counts if c == 1),
        "two_affiliation_records": sum(1 for c in counts if c == 2),
        "clean_two_affiliation_records": sum(
            1
            for p in participants
            if len(affiliations(p)) == 2
            and not affiliation_looks_like_split(affiliations(p))
        ),
        "multi_affiliation_records": len(multi),
        "false_split_records": len(false_splits),
        "clean_multi_affiliation_records": len(multi) - len(false_splits),
    }


def dataset_affiliation_quality(documents: dict[str, dict]) -> dict[str, int]:
    totals: Counter[str] = Counter()
    for document in documents.values():
        totals.update(affiliation_quality(document))
    return dict(totals)



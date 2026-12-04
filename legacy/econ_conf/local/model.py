"""Canonical local entities.

Names and affiliations remain source data. Canonical identities are separate,
versionable relations rather than inferred mutations of raw text.
"""

import hashlib
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date
from typing import Optional


@dataclass(frozen=True)
class ConferenceSeries:
    series_id: str
    name: str


@dataclass(frozen=True)
class ConferenceEdition:
    edition_id: str
    series_id: str
    year: int
    start_date: Optional[date] = None
    end_date: Optional[date] = None


@dataclass(frozen=True)
class SourceArtifact:
    artifact_id: str
    edition_id: str
    url: str
    retrieved_at: str
    sha256: str
    media_type: str
    size_bytes: int
    local_path: str


@dataclass(frozen=True)
class Session:
    session_id: str
    edition_id: str
    title: str
    date: Optional[str] = None
    time: Optional[str] = None
    room: Optional[str] = None


@dataclass(frozen=True)
class Paper:
    paper_id: str
    session_id: str
    title: str


@dataclass(frozen=True)
class Person:
    person_id: str
    name: str


@dataclass(frozen=True)
class AuthorRole:
    author_role_id: str
    paper_id: str
    person_id: str
    position: int
    is_presenter: bool = False


@dataclass(frozen=True)
class AffiliationRaw:
    affiliation_raw_id: str
    author_role_id: str
    text: str


@dataclass(frozen=True)
class Institution:
    institution_id: str
    canonical_name: str


@dataclass(frozen=True)
class InstitutionAlias:
    alias: str
    institution_id: str
    source: str = "manual"
    confidence: float = 1.0


@dataclass
class AffiliationResolution:
    affiliation_raw_id: str
    institution_id: Optional[str]
    status: str = "unresolved"
    confidence: float = 0.0
    evidence: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class AffiliationPeriod:
    affiliation_period_id: str
    person_id: str
    institution_id: str
    start_year: Optional[int] = None
    end_year: Optional[int] = None
    provenance: str = "source"


def person_id(name: str, external_ids: tuple[str, ...] = ()) -> str:
    """Return a stable person identity independent of conference or affiliation."""
    normalized = unicodedata.normalize("NFKD", name)
    normalized = "".join(c for c in normalized if unicodedata.category(c) != "Mn")
    normalized = re.sub(r"\s+", " ", normalized).strip().casefold()
    payload = "\x1f".join((normalized, *sorted(external_ids)))
    return "person_" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:20]

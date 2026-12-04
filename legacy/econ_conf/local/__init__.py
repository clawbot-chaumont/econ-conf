"""Local-first model and archival primitives for the conference pipeline."""

from .archive import archive_source
from .model import (
    AffiliationRaw,
    AffiliationResolution,
    AffiliationPeriod,
    AuthorRole,
    ConferenceEdition,
    ConferenceSeries,
    Institution,
    InstitutionAlias,
    Paper,
    Person,
    Session,
    SourceArtifact,
    person_id,
)
from .registry import load_registry

__all__ = [
    "AffiliationRaw",
    "AffiliationResolution",
    "AffiliationPeriod",
    "AuthorRole",
    "ConferenceEdition",
    "ConferenceSeries",
    "Institution",
    "InstitutionAlias",
    "Paper",
    "Person",
    "Session",
    "SourceArtifact",
    "archive_source",
    "load_registry",
    "person_id",
]

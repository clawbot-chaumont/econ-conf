"""Shared extraction contract: one Document for every source family (Stage 2).

Extractors read only archived raw files and return a :class:`Document`. The
persistence layer validates it before writing any row, so a failed extraction leaves
no partial session/paper/author data. IDs are content-derived, never positional.

``NULL``/``None`` means "the source did not state it": ``is_presenter`` is a tri-state
and ``role`` is set only when the source labels a role explicitly.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field

ROLES = ("author", "presenter", "discussant", "chair", "organizer", "other")

#: Roles that are not research-paper authors. People carrying one of these roles are
#: attached to a paper as discussants/chairs/organizers, but they must never appear
#: in paper author lists, the author index, authorship counts or institution paper
#: counts. ``NULL`` role means "the source did not state it" and is kept as an author.
NON_AUTHOR_ROLES = ("discussant", "chair", "organizer")


def is_author_role(role: str | None) -> bool:
    """Return True when a paper_author row is a real author (NULL role included)."""
    return role is None or role not in NON_AUTHOR_ROLES

_PLACEHOLDER = re.compile(
    r"^(author\s*\d+|tba|n/?a|unknown|none|todo|paper\s*\d+)$", re.IGNORECASE
)
_HTML_ARTEFACT = re.compile(r"&nbsp;|&amp;|<[^>]+>|\{[^}]*'name'\s*:")
_DICT_STRING = re.compile(r"^\s*\{.*['\"]name['\"]\s*:")


class DocumentError(ValueError):
    """Raised when a Document fails validation."""

    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        super().__init__("; ".join(errors))


@dataclass
class Author:
    name: str
    position: int
    affiliation_raw: str | None = None
    is_presenter: bool | None = None
    role: str | None = None
    raw_file_id: str | None = None


@dataclass
class Paper:
    title: str
    authors: list[Author] = field(default_factory=list)
    abstract: str | None = None
    paper_url: str | None = None
    doi: str | None = None
    external_paper_id: str | None = None
    raw_file_id: str | None = None


@dataclass
class Session:
    name: str
    papers: list[Paper] = field(default_factory=list)
    room: str | None = None
    starts_at: str | None = None
    ordinal: int | None = None
    raw_file_id: str | None = None


@dataclass
class Document:
    edition_id: str
    sessions: list[Session]
    extractor_name: str
    extractor_version: str
    raw_file_id: str
    source_family: str | None = None

    def counts(self) -> dict[str, int]:
        papers = [paper for session in self.sessions for paper in session.papers]
        authors = [author for paper in papers for author in paper.authors]
        return {
            "sessions": len(self.sessions),
            "papers": len(papers),
            "authors": len(authors),
            "authors_with_affiliation": sum(
                1 for author in authors if author.affiliation_raw
            ),
        }

    def canonical_payload(self) -> dict:
        return {
            "edition_id": self.edition_id,
            "extractor_name": self.extractor_name,
            "extractor_version": self.extractor_version,
            "raw_file_id": self.raw_file_id,
            "source_family": self.source_family,
            "sessions": [
                {
                    "name": session.name,
                    "room": session.room,
                    "starts_at": session.starts_at,
                    "ordinal": session.ordinal,
                    "raw_file_id": session.raw_file_id or self.raw_file_id,
                    "papers": [
                        {
                            "title": paper.title,
                            "abstract": paper.abstract,
                            "paper_url": paper.paper_url,
                            "doi": paper.doi,
                            "external_paper_id": paper.external_paper_id,
                            "raw_file_id": paper.raw_file_id or self.raw_file_id,
                            "authors": [
                                {
                                    "name": author.name,
                                    "position": author.position,
                                    "affiliation_raw": author.affiliation_raw,
                                    "is_presenter": author.is_presenter,
                                    "role": author.role,
                                    "raw_file_id": author.raw_file_id or self.raw_file_id,
                                }
                                for author in paper.authors
                            ],
                        }
                        for paper in session.papers
                    ],
                }
                for session in self.sessions
            ],
        }

    def canonical_hash(self) -> str:
        payload = json.dumps(
            self.canonical_payload(),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def validate(self) -> list[str]:
        errors: list[str] = []
        if not self.edition_id:
            errors.append("document has no edition_id")
        if not self.raw_file_id:
            errors.append("document has no seed raw_file_id")
        if not self.sessions:
            errors.append("document has no sessions")
        for session_index, session in enumerate(self.sessions, start=1):
            label = f"session {session_index}"
            if not _clean(session.name):
                errors.append(f"{label}: empty name")
            if not (session.raw_file_id or self.raw_file_id):
                errors.append(f"{label}: no raw_file_id")
            for paper_index, paper in enumerate(session.papers, start=1):
                paper_label = f"{label} paper {paper_index}"
                seen_positions: set[int] = set()
                if not _clean(paper.title):
                    errors.append(f"{paper_label}: empty title")
                elif _is_placeholder(paper.title):
                    errors.append(f"{paper_label}: placeholder title {paper.title!r}")
                real_authors = [
                    author
                    for author in paper.authors
                    if author.role not in {"discussant", "chair", "organizer"}
                ]
                if not real_authors:
                    errors.append(f"{paper_label}: no authors")
                if not (paper.raw_file_id or session.raw_file_id or self.raw_file_id):
                    errors.append(f"{paper_label}: no raw_file_id")
                for author in paper.authors:
                    if not _clean(author.name):
                        errors.append(f"{paper_label}: empty author name")
                    elif _is_placeholder(author.name) or _DICT_STRING.search(author.name):
                        errors.append(
                            f"{paper_label}: placeholder/dict author {author.name!r}"
                        )
                    elif _HTML_ARTEFACT.search(author.name):
                        errors.append(f"{paper_label}: HTML artefact in {author.name!r}")
                    if author.position < 1:
                        errors.append(f"{paper_label}: author position must be >= 1")
                    if author.position in seen_positions:
                        errors.append(
                            f"{paper_label}: duplicate author position {author.position}"
                        )
                    seen_positions.add(author.position)
                    if author.role is not None and author.role not in ROLES:
                        errors.append(f"{paper_label}: invalid role {author.role!r}")
                    if author.is_presenter not in (None, True, False):
                        errors.append(
                            f"{paper_label}: invalid is_presenter {author.is_presenter!r}"
                        )
        return errors

    def raise_if_invalid(self) -> None:
        errors = self.validate()
        if errors:
            raise DocumentError(errors)


def stable_id(prefix: str, *parts: str) -> str:
    """Return the project's content-derived id convention."""
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def paper_identity(session_id: str, title: str) -> str:
    """Return a stable paper id from its session and normalized title.

    The paper's position inside the session is deliberately excluded: inserting or
    removing a paper must not change the ids of the other papers in that session.
    """
    return stable_id("paper", session_id, _clean(title).casefold())


def _clean(value: str | None) -> str:
    return re.sub(r"\s+", " ", (value or "").replace("\xa0", " ")).strip()


def _is_placeholder(value: str) -> bool:
    cleaned = _clean(value)
    return bool(_PLACEHOLDER.fullmatch(cleaned))

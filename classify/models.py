"""Input records for JEL classification."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Paper:
    paper_id: str
    edition_id: str
    title: str
    session: str
    program_jel: str | None = None
    program_jel_source: str | None = None

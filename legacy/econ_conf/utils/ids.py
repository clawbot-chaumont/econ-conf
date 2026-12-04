"""Stable identifiers for conference data.

IDs are deterministic and based on semantic content, never list position or
scrape timestamp.  This lets a paper keep its identity when the source adds
or removes another paper before it.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from typing import Iterable


def identity_text(value: object) -> str:
    text = "" if value is None else str(value)
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", text).strip().casefold()


def stable_id(kind: str, *parts: object) -> str:
    payload = "\x1f".join(identity_text(part) for part in parts)
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:20]
    return f"{kind}_{digest}"


def conference_id(short_name: str, year: object) -> str:
    return stable_id("conf", short_name, year)


def institution_id(name: str) -> str:
    return stable_id("inst", identity_text(name))


def person_id(conf_id: str, name: str, institutions: Iterable[str] = ()) -> str:
    return stable_id("person", conf_id, name, "|".join(sorted(identity_text(x) for x in institutions)))


def session_id(conf_id: str, session: dict) -> str:
    return stable_id(
        "session", conf_id, session.get("session_title", ""),
        session.get("date", ""), session.get("time", ""), session.get("room", ""),
    )


def paper_id(conf_id: str, session: dict, paper: dict) -> str:
    authors = paper.get("authors", [])
    if not isinstance(authors, list):
        authors = [authors]
    return stable_id(
        "paper", conf_id, session.get("session_id", ""), paper.get("title", ""),
        "|".join(sorted(identity_text(x) for x in authors)),
    )

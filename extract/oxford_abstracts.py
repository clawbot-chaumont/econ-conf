"""Offline extractor for Oxford Abstracts virtual-conference programs.

The public virtual-conference app (for example RES 2026) renders a Hasura GraphQL
program. The collector archives two query responses: the ordered session list and the
title list with every author, affiliation and session link. This module turns those
bytes into the shared conference envelope without any network access.
"""
from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

from extract.cepr import Author, Paper, Session, _clean, _stable_id
from extract.cepr import build as _shared_build

EXTRACTOR = "extract.oxford_abstracts"
EXTRACTOR_VERSION = "0.1.0"

RAW_ROOT = Path("data/raw")
OUTPUT_ROOT = Path("data/outputs")
PUBLISHED_ROOT = Path("data/conferences")

CONFERENCES: dict[str, dict] = {
    "res-2026": {
        "conference_id": "res-2026",
        "name": "Royal Economic Society Annual Conference",
        "short_name": "RES",
        "year": 2026,
        "start_date": "2026-07-06",
        "end_date": "2026-07-08",
        "location": "Newcastle, United Kingdom",
        "source_url": "https://graphql.oxfordabstracts.com/v1/graphql#titles_page_search",
        "sessions_url": "https://graphql.oxfordabstracts.com/v1/graphql#fetch_sessions",
        "program_url": "https://virtual.oxfordabstracts.com/event/76093/program",
        "program_type": "oxford_abstracts_api",
        "folder": "res2026",
    },
}


def _archived_json(raw_dir: Path, source_url: str) -> dict:
    candidates: list[Path] = []
    for meta_path in raw_dir.glob("*.meta.json"):
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if meta.get("source_url") != source_url:
            continue
        storage = Path(meta.get("storage_path", ""))
        if storage.suffix.lower() == ".json" and storage.is_file():
            candidates.append(storage)
    if not candidates:
        raise SystemExit(f"no archived JSON for {source_url} in {raw_dir}")
    return json.loads(max(candidates, key=lambda path: path.stat().st_mtime).read_text(encoding="utf-8"))


def _person(first: str | None, middle: str | None, last: str | None) -> str:
    return _clean(" ".join(part for part in (first, middle, last) if part))


def _paper(conf: dict, session: Session, title: str, start: str | None,
           end: str | None) -> Paper:
    return Paper(
        title=title,
        paper_id=_stable_id("paper", conf["conference_id"], session.session_id, title),
        start=start,
        end=end,
    )


def parse_edition(edition: str, raw_dir: Path) -> tuple[dict, list[Session]]:
    conf = CONFERENCES[edition]
    session_payload = _archived_json(raw_dir, conf["sessions_url"])
    title_payload = _archived_json(raw_dir, conf["source_url"])
    session_rows = (session_payload.get("data") or {}).get("program_sessions") or []
    title_rows = (title_payload.get("data") or {}).get("ordered_titles_with_speakers") or []

    sessions: list[Session] = []
    by_program_id: dict[int, Session] = {}
    times: dict[str, tuple[str | None, str | None]] = {}
    for row in session_rows:
        start = (row.get("start_time") or "")[:5] or None
        end = (row.get("end_time") or "")[:5] or None
        name = _clean(row.get("name"))
        if not name:
            continue
        session = Session(
            session_id=_stable_id(
                "session", conf["conference_id"], name, start or "",
                str(row["id"]) if row.get("id") else "",
            ),
            title=name,
            day=(row.get("program_date") or {}).get("program_date"),
            room=((row.get("program_location") or {}).get("name")),
            venue=conf["location"].split(",")[0],
        )
        times[session.session_id] = (start, end)
        chairs = row.get("program_sessions_chairs") or []
        if chairs:
            chair = chairs[0].get("session_chair") or {}
            chair_name = _person(chair.get("first_name"), None, chair.get("last_name"))
            if chair_name:
                session.chair = Author(name=chair_name)
        sessions.append(session)
        by_program_id[row["id"]] = session

    seen: set[tuple[str, str]] = set()
    for row in title_rows:
        title = _clean(row.get("title_no_tags"))
        submission = row.get("submission") or {}
        authors: list[Author] = []
        for author in submission.get("authors") or []:
            name = _person(author.get("first_name"), author.get("middle_initial"), author.get("last_name"))
            if not name:
                continue
            institutions: list[str] = []
            for affiliation in author.get("affiliations") or []:
                institution = _clean(affiliation.get("institution"))
                if institution and institution not in institutions:
                    institutions.append(institution)
            authors.append(
                Author(
                    name=name,
                    institutions=institutions,
                    is_presenter=bool(author.get("presenting")),
                )
            )
        if not title or not authors:
            continue
        for link in submission.get("program_sessions_submissions") or []:
            program_session = link.get("program_session") or {}
            session = by_program_id.get(program_session.get("id"))
            if session is None:
                continue
            key = (session.session_id, title.casefold())
            if key in seen:
                continue
            seen.add(key)
            paper = _paper(conf, session, title, *times[session.session_id])
            paper.authors = list(authors)
            session.papers.append(paper)

    return conf, sessions


def build(conf: dict, sessions: list[Session]) -> dict:
    data = _shared_build(conf, sessions)
    data["scrape_metadata"]["program_url"] = conf["program_url"]
    data["scrape_metadata"]["program_type"] = conf["program_type"]
    data["scrape_metadata"]["scraped_at"] = datetime.now(UTC).isoformat()
    pipeline = data["scrape_metadata"]["pipeline"]
    pipeline["extractor"] = EXTRACTOR
    pipeline["extractor_version"] = EXTRACTOR_VERSION
    data["scrape_metadata"]["validation_errors"] = []
    return data


def run(edition: str, raw_root: Path, published_root: Path,
        output_root: Path | None = None) -> dict:
    conf, sessions = parse_edition(edition, raw_root / edition)
    data = build(conf, sessions)
    rendered = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    published = published_root / conf["folder"] / "published" / "data.json"
    published.parent.mkdir(parents=True, exist_ok=True)
    published.write_text(rendered, encoding="utf-8")
    if output_root is not None:
        output = output_root / edition / "data.json"
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(rendered, encoding="utf-8")
    summary = dict(data["scrape_metadata"]["pipeline"])
    summary["published"] = str(published)
    summary["validation_errors"] = []
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract Oxford Abstracts programs offline")
    parser.add_argument("--edition", action="append", default=None)
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--raw-root", type=Path, default=RAW_ROOT)
    parser.add_argument("--published-root", type=Path, default=PUBLISHED_ROOT)
    parser.add_argument("--output-root", type=Path, default=OUTPUT_ROOT)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    editions = sorted(CONFERENCES) if args.all or not args.edition else args.edition
    failed = 0
    for edition in editions:
        try:
            summary = run(edition, args.raw_root, args.published_root, args.output_root)
        except (OSError, ValueError, KeyError, SystemExit) as error:
            print(json.dumps({"edition": edition, "status": "error", "error": str(error)}))
            failed += 1
            continue
        print(
            f"{edition}: {summary['sessions']} sessions, {summary['papers']} papers, "
            f"{summary['participants']} participants"
        )
    return 1 if args.strict and failed else 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

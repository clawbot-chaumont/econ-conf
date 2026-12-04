"""Canonical parse, normalize, publish, and aggregate stages."""

from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from econ_conf.normalize.institutions import split_affiliations
from econ_conf.utils.ids import (
    conference_id, institution_id, paper_id, person_id, session_id,
)
from econ_conf.utils.paths import CONFERENCES_DIR, OUTPUTS_DIR


def dump(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _conference(raw: dict, registry: dict) -> dict:
    value = raw.get("conference")
    value = dict(value) if isinstance(value, dict) else {"name": value or registry.get("name")}
    value.setdefault("name", registry.get("name"))
    # Registry identity wins over whatever a source page happened to call the
    # conference.  This prevents IDs such as ``3CMFI 2026`` and ``3CMFI`` from
    # becoming two different conferences.
    value["short_name"] = registry.get("short_name", value.get("short_name"))
    value["year"] = registry.get("year", value.get("year", 2026))
    for key in ("start_date", "end_date", "location"):
        value.setdefault(key, registry.get(key, ""))
    value["conference_id"] = conference_id(value["short_name"], value["year"])
    return value


def parse_document(raw: dict, registry: dict) -> dict:
    """Convert known legacy shapes into the single internal v2 shape."""
    conference = _conference(raw, registry)
    sessions = raw.get("sessions", [])
    if not isinstance(sessions, list):
        sessions = []
    parsed_sessions = []
    for index, source in enumerate(sessions):
        if not isinstance(source, dict):
            continue
        title = next((str(source.get(k)).strip() for k in
                      ("session_title", "title", "name", "session_name", "topic")
                      if source.get(k)), f"Session {index + 1}")
        papers = source.get("papers", [])
        if not isinstance(papers, list):
            papers = []
        parsed_papers = []
        for paper in papers:
            if isinstance(paper, str):
                paper = {"title": paper}
            if not isinstance(paper, dict):
                continue
            authors = paper.get("authors", paper.get("author", []))
            if isinstance(authors, str):
                authors = [x.strip() for x in authors.split(";") if x.strip()]
            elif not isinstance(authors, list):
                authors = []
            parsed_papers.append({
                "title": str(paper.get("title", "")).strip(),
                "authors": [str(x).strip() for x in authors if str(x).strip()],
                **({"presenter": str(paper["presenter"]).strip()} if paper.get("presenter") else {}),
            })
        parsed = {"session_title": title, "papers": parsed_papers}
        for key in ("session_type", "chair", "date", "time", "room"):
            if source.get(key):
                parsed[key] = source[key]
        parsed_sessions.append(parsed)

    participants = raw.get("participants", [])
    if not isinstance(participants, list):
        participants = []
    parsed_participants = []
    for source in participants:
        if not isinstance(source, dict) or not str(source.get("name", "")).strip():
            continue
        papers = source.get("papers", source.get("paper_titles", []))
        if isinstance(papers, str):
            papers = [papers]
        if not isinstance(papers, list):
            papers = []
        institution = source.get("institution", source.get("affiliation", source.get("org", "")))
        parsed_participants.append({
            "name": str(source["name"]).strip(),
            "institution": institution,
            "is_presenter": bool(source.get("is_presenter", False)),
            "papers": [str(x.get("title", x) if isinstance(x, dict) else x).strip() for x in papers if str(x).strip()],
            **({"country": source["country"]} if source.get("country") else {}),
        })

    return {
        "conference": conference,
        "scrape_metadata": dict(raw.get("scrape_metadata", {})) if isinstance(raw.get("scrape_metadata"), dict) else {},
        "sessions": parsed_sessions,
        "participants": parsed_participants,
    }


def normalize_document(data: dict, source_url: str = "") -> dict:
    """Normalize affiliations and attach IDs to every entity and relation."""
    result = json.loads(json.dumps(data))
    conf = result["conference"]
    conf_id = conf["conference_id"]
    metadata = result.setdefault("scrape_metadata", {})
    metadata.setdefault("scraped_at", datetime.now(timezone.utc).isoformat())
    if source_url:
        metadata.setdefault("source_url", source_url)
    metadata["pipeline"] = "raw->parsed->normalized->published"

    people_by_name = {}
    for participant in result.get("participants", []):
        raw_inst = participant.get("institution", "")
        raw_values = raw_inst if isinstance(raw_inst, list) else split_affiliations(str(raw_inst))
        institutions = []
        for value in raw_values:
            text = str(value).strip()
            if text and text not in institutions:
                institutions.append(text)
        participant["institution_raw"] = raw_inst
        participant["institutions"] = institutions
        participant["institution"] = institutions[0] if len(institutions) == 1 else institutions
        participant["institution_ids"] = [institution_id(x) for x in institutions]
        participant["person_id"] = person_id(conf_id, participant["name"], institutions)
        people_by_name.setdefault(participant["name"].casefold(), participant["person_id"])

    for session in result.get("sessions", []):
        session["session_id"] = session_id(conf_id, session)
        for paper in session.get("papers", []):
            paper["paper_id"] = paper_id(conf_id, session, paper)
            paper["author_ids"] = [
                people_by_name.get(str(author).casefold(), person_id(conf_id, author))
                for author in paper.get("authors", [])
            ]

    return result


def validate_and_publish(data: dict, published: Path, path: str = "") -> list[str]:
    from econ_conf.utils.schema import validate_v2
    errors = validate_v2(data, path, require_ids=True)
    if not errors:
        dump(published, data)
    return errors


def stage_run(output_path: Path, run_id: str, registry: dict, source_url: str = "") -> dict:
    """Stage the scraper's JSON output and publish only validated normalized data."""
    if not output_path.is_file():
        raise FileNotFoundError(output_path)
    conf_dir = output_path.parent
    raw_dir = conf_dir / "raw" / run_id
    parsed_path = conf_dir / "parsed" / run_id / "data.json"
    normalized_path = conf_dir / "normalized" / "data.json"
    published_path = conf_dir / "published" / "data.json"
    raw_path = raw_dir / "source.json"
    raw_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(output_path, raw_path)
    parsed = parse_document(load(raw_path), registry)
    dump(parsed_path, parsed)
    normalized = normalize_document(parsed, source_url)
    dump(normalized_path, normalized)
    errors = validate_and_publish(normalized, published_path, str(normalized_path))
    if errors:
        return {"status": "rejected", "errors": errors, "raw": str(raw_path), "parsed": str(parsed_path), "normalized": str(normalized_path)}
    # Compatibility for existing consumers: data.json mirrors published data.
    dump(output_path, normalized)
    return {"status": "published", "raw": str(raw_path), "parsed": str(parsed_path), "normalized": str(normalized_path), "published": str(published_path)}


def build_final(registries: dict[str, dict]) -> tuple[Path, dict]:
    """Aggregate, clean once more, and write the final frontend dataset."""
    output = {}
    for key, registry in sorted(registries.items()):
        published = CONFERENCES_DIR / registry["folder"] / "published" / "data.json"
        fallback = CONFERENCES_DIR / registry["folder"] / "data.json"
        path = published if published.exists() else fallback
        if not path.exists():
            continue
        data = load(path)
        # A legacy checkout may not have gone through the staged pipeline yet.
        if not data.get("conference", {}).get("conference_id"):
            data = normalize_document(parse_document(data, registry), registry.get("website", ""))
        conference = data["conference"]
        participants = _clean_entities(data.get("participants", []), "person_id")
        sessions = _clean_entities(data.get("sessions", []), "session_id")
        for session in sessions:
            session["papers"] = _clean_entities(session.get("papers", []), "paper_id")
        output[key] = {
            "conference_id": conference["conference_id"],
            "conference_name": conference["name"],
            "year": conference["year"],
            "participants": participants,
            "sessions": sessions,
        }
    target = OUTPUTS_DIR / "ALL_CONFERENCES_2026.json"
    dump(target, output)
    return target, {"conferences": len(output), "participants": sum(len(x["participants"]) for x in output.values())}


def _clean_entities(items: list[dict], key: str) -> list[dict]:
    """Deduplicate the final aggregate without ever changing stable IDs."""
    result = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        identity = item.get(key)
        if not identity:
            continue
        if identity not in result:
            result[identity] = item
            continue
        existing = result[identity]
        for field in ("papers", "authors", "author_ids", "institutions", "institution_ids"):
            if isinstance(existing.get(field), list) and isinstance(item.get(field), list):
                existing[field] = list(dict.fromkeys(existing[field] + item[field]))
    return sorted(result.values(), key=lambda item: str(item.get(key)))

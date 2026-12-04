"""Quality gate and run manifests for the staged conference pipeline.

Run history lives under ``raw/<run-id>``.  There is intentionally no second
``snapshots`` tree: parsed and normalized data have one clear location, while
the raw run retains the source and its manifest.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _now() -> tuple[str, str]:
    dt = datetime.now(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H%M%S.%fZ"), dt.isoformat()


def _load(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _dump(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def _metrics(data: dict[str, Any] | None) -> dict[str, int]:
    data = data or {}
    sessions = data.get("sessions")
    participants = data.get("participants")
    papers = data.get("papers_flat")
    if not isinstance(papers, list):
        papers = [p for s in sessions or [] for p in (s.get("papers", []) if isinstance(s, dict) else [])]
    return {
        "sessions": len(sessions) if isinstance(sessions, list) else 0,
        "participants": len(participants) if isinstance(participants, list) else 0,
        "papers": len(papers) if isinstance(papers, list) else 0,
    }


def _quality(data: dict[str, Any] | None, previous: dict[str, Any] | None) -> tuple[bool, int, list[str]]:
    errors: list[str] = []
    if not data or not isinstance(data.get("conference"), (dict, str)):
        errors.append("missing conference metadata")
    has_records = False
    if data:
        has_records = any(
            isinstance(data.get(key), list) and bool(data[key])
            for key in ("sessions", "participants", "papers_flat")
        )
    if not has_records:
        errors.append("no program records")

    current = _metrics(data)
    old = _metrics(previous) if previous else None
    if old:
        for key, value in current.items():
            if old[key] >= 5 and value == 0:
                errors.append(f"{key} collapsed from {old[key]} to zero")
            elif old[key] >= 20 and value < old[key] * 0.25:
                errors.append(f"{key} dropped from {old[key]} to {value}")
    return not errors, sum(current.values()), errors


def capture_run(
    output_path: str | Path,
    scraper_succeeded: bool,
    conference: str,
    source_url: str = "",
    previous: dict[str, Any] | None = None,
    export_changed: bool = True,
) -> dict[str, Any]:
    """Capture, validate, stage, and publish a scraper export."""
    output_path = Path(output_path)
    conf_dir = output_path.parent
    run_id, retrieved_at = _now()
    raw_dir = conf_dir / "raw" / run_id
    candidates = conf_dir / "candidates"
    live = previous if previous is not None else _load(output_path)
    candidate = _load(output_path) if scraper_succeeded and export_changed else None
    valid, score, reasons = _quality(candidate, live) if candidate else (
        False, 0, ["scraper failed, produced invalid JSON, or did not update the configured export"]
    )

    # Restore the live file before staging so a rejected scraper cannot leave
    # an unvalidated export in the compatibility location.
    if live is not None:
        _dump(output_path, live)
    elif output_path.exists() and not valid:
        output_path.unlink()

    best_path = candidates / "best.json"
    best = _load(best_path)
    best_valid, best_score, _ = _quality(best, live) if best else (False, -1, [])
    if valid and best_valid and score < best_score:
        reasons.append(f"candidate score {score} is below existing best {best_score}")
        valid = False

    staged = None
    if valid and candidate is not None:
        try:
            from econ_conf.config import CONFERENCES_2026
            from econ_conf.pipeline.stages import stage_run
            registry = CONFERENCES_2026.get(conference)
            if registry:
                _dump(output_path, candidate)
                staged = stage_run(output_path, run_id, registry, source_url)
                if staged["status"] != "published":
                    valid = False
                    reasons.extend(staged.get("errors", ["staged validation failed"]))
        except Exception as exc:
            valid = False
            reasons.append(f"staged pipeline failed: {exc}")

    if not valid:
        if live is not None:
            _dump(output_path, live)
        elif output_path.exists():
            output_path.unlink()

    # Capture non-JSON source files created by legacy scrapers in this run's
    # raw directory.  JSON is captured by stage_run or below for rejected runs.
    raw_dir.mkdir(parents=True, exist_ok=True)
    if not (raw_dir / "source.json").exists():
        _dump(raw_dir / "source.json", candidate if candidate is not None else {"error": reasons})
    source_files = []
    source_suffixes = {".pdf", ".html", ".htm", ".txt", ".tsv", ".xml"}
    for source in conf_dir.rglob("*"):
        if not source.is_file() or source.suffix.lower() not in source_suffixes:
            continue
        if any(part in {"raw", "parsed", "normalized", "published", "candidates"} for part in source.relative_to(conf_dir).parts[:-1]):
            continue
        destination = raw_dir / source.relative_to(conf_dir)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
        source_files.append(str(source.relative_to(conf_dir)))

    manifest = {
        "run_id": run_id,
        "conference": conference,
        "source_url": source_url,
        "retrieved_at": retrieved_at,
        "scraper_succeeded": scraper_succeeded,
        "status": "published" if valid else "rejected",
        "quality_score": score,
        "reasons": reasons,
        "sha256": hashlib.sha256(json.dumps(candidate, sort_keys=True, ensure_ascii=False).encode()).hexdigest() if candidate is not None else None,
        "files": source_files,
        "stages": {
            "raw": str(raw_dir / "source.json"),
            "parsed": staged.get("parsed") if staged else None,
            "normalized": staged.get("normalized") if staged else None,
            "published": staged.get("published") if staged else None,
        },
    }
    _dump(raw_dir / "manifest.json", manifest)

    if valid:
        normalized = _load(conf_dir / "normalized" / "data.json")
        _dump(best_path, normalized or candidate)
    return manifest

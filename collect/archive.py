"""Immutable, content-addressed raw archive helpers.

Every fetched byte is written under ``data/raw/<edition_id>/<sha256>.<ext>`` with a
``<sha256>.meta.json`` sidecar. The archive is append-only: an existing payload is
never rewritten, and a changed page creates a new file while the old one is kept.

This module performs no network I/O and no program parsing; it only persists bytes
that :mod:`collect.conftool` / :mod:`collect.program` downloaded.
"""
from __future__ import annotations

import hashlib
import json
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import unquote, urlparse

USER_AGENT = "econ-conf/0.3 (academic conference tracker; owner-authorized)"
DEFAULT_ARCHIVE_ROOT = Path("data/raw")
DEFAULT_PROGRAMS_ROOT = Path("data/programs")
DEFAULT_EDITION_ID = "efa-2026"

_HTML_TYPES = ("text/html", "application/xhtml")
_ASSET_SUFFIXES = (
    ".css",
    ".js",
    ".mjs",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".svg",
    ".ico",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".map",
)


def now_iso() -> str:
    """Return the current UTC timestamp in ISO-8601 form."""
    return datetime.now(UTC).isoformat()


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def detect_suffix(content_type: str, body: bytes) -> str:
    """Pick a stable file suffix from the response metadata and a small magic sniff."""
    content_type = (content_type or "").lower()
    stripped = body.lstrip()[:64]
    if stripped[:1] in (b"{", b"["):
        return ".json"
    if stripped.startswith(b"%PDF"):
        return ".pdf"
    if content_type.startswith(_HTML_TYPES):
        return ".html"
    if "json" in content_type:
        return ".json"
    if "pdf" in content_type:
        return ".pdf"
    if "xml" in content_type:
        return ".xml"
    if content_type.startswith("text/plain"):
        return ".txt"
    return ".bin"


@dataclass(frozen=True)
class FetchResult:
    url: str
    final_url: str
    http_status: int
    content_type: str
    body: bytes
    captured_at: str


@dataclass(frozen=True)
class ArchivedPage:
    sha256: str
    storage_path: Path
    meta_path: Path
    source_url: str
    http_status: int
    content_type: str
    captured_at: str
    created: bool


FETCH_METHODS = ("static", "rendered", "api")


def _read_meta(meta_path: Path, attempts: int = 50) -> dict:
    """Read a sidecar, tolerating a concurrent writer that has not closed yet."""
    for attempt in range(attempts):
        try:
            return json.loads(meta_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            if attempt == attempts - 1:
                raise
            time.sleep(0.01)
    raise RuntimeError("unreachable")


def archive_page(
    result: FetchResult,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    edition_id: str = DEFAULT_EDITION_ID,
    kind: str = "page",
    fetch_method: str = "static",
) -> ArchivedPage:
    """Store downloaded bytes under a content-addressed immutable path."""
    if fetch_method not in FETCH_METHODS:
        raise ValueError(f"unknown fetch_method: {fetch_method!r}")
    root = Path(archive_root)
    directory = root / edition_id
    directory.mkdir(parents=True, exist_ok=True)
    digest = sha256_bytes(result.body)
    suffix = detect_suffix(result.content_type, result.body)
    storage_path = directory / f"{digest}{suffix}"
    meta_path = directory / f"{digest}.meta.json"
    created = False
    if not storage_path.exists():
        try:
            with storage_path.open("xb") as stream:
                stream.write(result.body)
            created = True
        except FileExistsError:  # another worker archived identical bytes first
            created = False
    if not meta_path.exists():
        metadata = {
            "artifact_id": f"raw_{digest[:20]}",
            "edition_id": edition_id,
            "kind": kind,
            "source_url": result.url,
            "final_url": result.final_url,
            "captured_at": result.captured_at,
            "http_status": result.http_status,
            "content_type": result.content_type,
            "sha256": digest,
            "byte_size": len(result.body),
            "storage_path": str(storage_path),
            "fetch_method": fetch_method,
            "fetched_by": USER_AGENT,
        }
        try:
            with meta_path.open("x", encoding="utf-8") as stream:
                json.dump(metadata, stream, indent=2, ensure_ascii=False)
                stream.write("\n")
        except FileExistsError:  # another worker wrote the sidecar first
            pass
    metadata = _read_meta(meta_path)
    return ArchivedPage(
        sha256=digest,
        storage_path=storage_path,
        meta_path=meta_path,
        source_url=metadata["source_url"],
        http_status=metadata["http_status"],
        content_type=metadata["content_type"],
        captured_at=metadata["captured_at"],
        created=created,
    )


def _safe_pdf_name(source_url: str, edition_id: str) -> str:
    """Derive a readable, filesystem-safe filename from a program URL."""
    path = urlparse(source_url or "").path
    name = unquote(Path(path).name) if path else ""
    name = re.sub(r"[^A-Za-z0-9._ ()\-]+", "_", name).strip(" .")
    if not name.lower().endswith(".pdf"):
        name = f"{name or edition_id}.pdf"
    return name or f"{edition_id}.pdf"


def save_program_pdf(
    edition_id: str,
    body: bytes,
    source_url: str,
    *,
    programs_root: str | Path = DEFAULT_PROGRAMS_ROOT,
    name: str | None = None,
) -> Path | None:
    """Keep a readable copy of a scraped program PDF under ``data/programs``.

    The immutable content-addressed bytes still live in ``data/raw``; this is the
    human-friendly reference copy the owner asked to retain for every PDF program.
    Non-PDF payloads are ignored, and repeated saves of identical bytes are a no-op.
    """
    if not body.startswith(b"%PDF"):
        return None
    directory = Path(programs_root) / edition_id
    directory.mkdir(parents=True, exist_ok=True)
    digest = sha256_bytes(body)
    if name is None:
        filename = _safe_pdf_name(source_url, edition_id)
    else:
        filename = re.sub(r"[^A-Za-z0-9._ ()\-]+", "_", Path(name).name).strip(" .")
        if not filename.lower().endswith(".pdf"):
            filename = f"{filename or edition_id}.pdf"
    path = directory / filename
    if path.exists():
        if sha256_bytes(path.read_bytes()) == digest:
            return path
        path = directory / f"{path.stem}.{digest[:8]}{path.suffix}"
    if not path.exists():
        try:
            with path.open("xb") as stream:
                stream.write(body)
        except FileExistsError:  # concurrent identical save
            pass
    meta_path = directory / f"{path.name}.meta.json"
    if not meta_path.exists():
        metadata = {
            "edition_id": edition_id,
            "file": path.name,
            "sha256": digest,
            "byte_size": len(body),
            "source_url": source_url,
            "saved_at": now_iso(),
        }
        try:
            with meta_path.open("x", encoding="utf-8") as stream:
                json.dump(metadata, stream, indent=2, ensure_ascii=False)
                stream.write("\n")
        except FileExistsError:
            pass
    return path


def write_run_report(
    report: dict,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    edition_id: str = DEFAULT_EDITION_ID,
) -> str:
    """Persist a durable fetch-run report next to the archived payloads."""
    runs_dir = Path(archive_root) / edition_id / "fetch-runs"
    runs_dir.mkdir(parents=True, exist_ok=True)
    run_id = datetime.now(UTC).strftime("%Y-%m-%dT%H%M%S.%fZ")
    report_path = runs_dir / f"{run_id}.json"
    with report_path.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, ensure_ascii=False)
        stream.write("\n")
    return str(report_path)

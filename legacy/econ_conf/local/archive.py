"""Immutable source acquisition. This module never parses or normalizes content."""

from __future__ import annotations

import hashlib
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from .model import SourceArtifact


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def archive_source(
    source: str | Path,
    archive_root: str | Path,
    edition_id: str,
    media_type: str = "application/octet-stream",
) -> SourceArtifact:
    """Copy a local source file or URL into an append-only timestamped archive.

    URL downloading is intentionally not implemented here. Acquisition remains
    an explicit adapter responsibility, because network transport must preserve
    redirects, headers and HTTP status without coupling it to parsing.
    """
    source_path = Path(source)
    if not source_path.is_file():
        raise FileNotFoundError(source_path)

    retrieved_at = datetime.now(timezone.utc).isoformat()
    run_id = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%S.%fZ")
    destination_dir = Path(archive_root) / edition_id / "raw" / run_id
    destination_dir.mkdir(parents=True, exist_ok=True)
    destination = destination_dir / source_path.name

    if destination.exists():
        raise FileExistsError(destination)
    shutil.copy2(source_path, destination)

    sha256 = _sha256(destination)
    artifact_id = f"src_{sha256[:20]}"
    manifest = {
        "artifact_id": artifact_id,
        "edition_id": edition_id,
        "url": urlparse(str(source)).geturl() if str(source).startswith(("http://", "https://")) else "",
        "local_source": str(source_path.resolve()),
        "retrieved_at": retrieved_at,
        "sha256": sha256,
        "media_type": media_type,
        "size_bytes": destination.stat().st_size,
        "local_path": str(destination.resolve()),
    }
    (destination_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    return SourceArtifact(
        artifact_id=artifact_id,
        edition_id=edition_id,
        url=manifest["url"],
        retrieved_at=retrieved_at,
        sha256=sha256,
        media_type=media_type,
        size_bytes=manifest["size_bytes"],
        local_path=str(destination.resolve()),
    )

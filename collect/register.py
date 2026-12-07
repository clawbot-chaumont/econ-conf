"""Register raw archive artifacts in SQLite and derive edition status.

Collection writes bytes plus a ``<sha256>.meta.json`` sidecar for every payload.
This module is the bridge between that append-only archive and the database:

* ``register_raw_files`` inserts one ``raw_file`` row per archived payload;
* ``drive_statuses`` moves each edition to its terminal Stage 1 status
  (``collected`` when usable bytes exist, otherwise ``gone`` with a reason and a
  retained evidence artifact).

It never fetches anything and never parses program content.

Usage::

    python -m collect.register            # register raw files, then drive statuses
    python -m collect.register --dry-run  # report only
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    FETCH_METHODS,
    detect_suffix,
    now_iso,
    sha256_bytes,
)
from schema.audit import set_edition_status
from schema.db import DEFAULT_DB_PATH, connect

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
MIN_USABLE_BYTES = 2000

#: Editions captured through a real browser; used when an older sidecar predates
#: the ``fetch_method`` field.
RENDERED_EDITIONS = {"cebra-2026", "ceprps-2026"}

GONE_REASONS = {"unreachable", "removed", "robots_disallowed", "program_not_published"}


def raw_file_id(edition_id: str, sha256: str) -> str:
    """Return a stable, edition-scoped raw-file id."""
    return f"raw_{edition_id}_{sha256[:16]}"


def read_meta(meta_path: str | Path) -> dict:
    return json.loads(Path(meta_path).read_text(encoding="utf-8"))


def register_raw_files(
    connection,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    *,
    edition_ids: list[str] | None = None,
) -> dict[str, int]:
    """Insert a ``raw_file`` row for every archive sidecar not yet registered."""
    root = Path(archive_root)
    wanted = set(edition_ids) if edition_ids else None
    known = {
        row["edition_id"]
        for row in connection.execute("SELECT edition_id FROM edition").fetchall()
    }
    stats = {"inserted": 0, "existing": 0, "skipped": 0}
    if not root.exists():
        return stats
    for directory in sorted(path for path in root.iterdir() if path.is_dir()):
        edition_id = directory.name
        if edition_id not in known:
            continue
        if wanted is not None and edition_id not in wanted:
            continue
        for meta_path in sorted(directory.rglob("*.meta.json")):
            meta = read_meta(meta_path)
            sha256 = meta.get("sha256")
            if not sha256:
                stats["skipped"] += 1
                continue
            identifier = raw_file_id(edition_id, sha256)
            existing = connection.execute(
                "SELECT raw_file_id FROM raw_file WHERE raw_file_id = ? "
                "OR (edition_id = ? AND sha256 = ?)",
                (identifier, edition_id, sha256),
            ).fetchone()
            if existing is not None:
                stats["existing"] += 1
                continue
            fetch_method = meta.get("fetch_method")
            if fetch_method not in FETCH_METHODS:
                fetch_method = "rendered" if edition_id in RENDERED_EDITIONS else "static"
            connection.execute(
                "INSERT INTO raw_file (raw_file_id, edition_id, source_url, final_url, "
                "captured_at, http_status, content_type, sha256, storage_path, "
                "byte_size, headers_json, fetch_method) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    identifier,
                    edition_id,
                    meta.get("source_url") or "",
                    meta.get("final_url"),
                    meta.get("captured_at") or now_iso(),
                    meta.get("http_status"),
                    meta.get("content_type"),
                    sha256,
                    meta.get("storage_path") or str(meta_path),
                    meta.get("byte_size"),
                    json.dumps({"kind": meta.get("kind")}, ensure_ascii=False),
                    fetch_method,
                ),
            )
            stats["inserted"] += 1
    connection.commit()
    return stats


def latest_run_report(
    archive_root: str | Path, edition_id: str
) -> tuple[dict | None, Path | None]:
    """Return the newest per-edition fetch run report, if one exists."""
    runs_dir = Path(archive_root) / edition_id / "fetch-runs"
    runs = sorted(runs_dir.glob("*.json")) if runs_dir.exists() else []
    for path in reversed(runs):
        try:
            return json.loads(path.read_text(encoding="utf-8")), path
        except (OSError, json.JSONDecodeError):
            continue
    return None, None


def _is_evidence(headers_json: str | None) -> bool:
    """True when a raw_file row is a synthesized fetch-run evidence artifact."""
    if not headers_json:
        return False
    try:
        return json.loads(headers_json).get("kind") == "evidence"
    except (TypeError, ValueError):
        return False


def _gone_reason(report: dict | None, files=()) -> str:
    """Classify a failed outcome from archived statuses or recorded errors.

    ``files`` must contain only response payloads (no evidence artifacts): a 2xx
    payload of insufficient size means the source exists but published no program.
    """
    if files:
        statuses = [item["http_status"] for item in files if item["http_status"] is not None]
        if statuses and all(status >= 400 for status in statuses):
            if any(status in {404, 410} for status in statuses):
                return "removed"
            return "unreachable"
        return "program_not_published"
    if not report:
        return "unreachable"
    text = json.dumps(report.get("errors") or []).lower()
    if "robots" in text:
        return "robots_disallowed"
    if any(marker in text for marker in ("404", "410", "not found", "removed")):
        return "removed"
    return "unreachable"


def write_evidence_artifact(
    archive_root: str | Path,
    edition_id: str,
    *,
    source_url: str,
    report: dict,
) -> Path:
    """Persist a run report as an immutable raw-evidence artifact + sidecar."""
    root = Path(archive_root) / edition_id / "evidence"
    root.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(report, indent=2, ensure_ascii=False, sort_keys=True).encode("utf-8")
    digest = sha256_bytes(payload)
    suffix = detect_suffix("application/json", payload)
    storage_path = root / f"{digest}{suffix}"
    meta_path = root / f"{digest}.meta.json"
    if not storage_path.exists():
        with storage_path.open("xb") as stream:
            stream.write(payload)
    if not meta_path.exists():
        metadata = {
            "artifact_id": f"raw_{digest[:20]}",
            "edition_id": edition_id,
            "kind": "evidence",
            "source_url": source_url,
            "final_url": None,
            "captured_at": now_iso(),
            "http_status": None,
            "content_type": "application/json",
            "sha256": digest,
            "byte_size": len(payload),
            "storage_path": str(storage_path),
            "fetch_method": "api",
        }
        with meta_path.open("x", encoding="utf-8") as stream:
            json.dump(metadata, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
    return meta_path


def drive_statuses(
    connection,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    *,
    min_usable_bytes: int = MIN_USABLE_BYTES,
    write_evidence: bool = True,
) -> dict[str, object]:
    """Move every non-extracted edition to ``collected`` or ``gone``.

    An edition is ``collected`` when at least one successful (2xx) payload is at
    least ``min_usable_bytes``. Otherwise the newest run report is retained as raw
    evidence and the edition is marked ``gone`` with a source-level reason.
    """
    root = Path(archive_root)
    stats: dict[str, object] = {
        "collected": 0,
        "gone": 0,
        "unchanged": 0,
        "no_run": [],
    }
    rows = connection.execute(
        "SELECT edition_id, status, program_url FROM edition ORDER BY edition_id"
    ).fetchall()
    for row in rows:
        if row["status"] in {"extracted", "gone"}:
            stats["unchanged"] += 1
            continue
        files = connection.execute(
            "SELECT raw_file_id, byte_size, http_status, headers_json FROM raw_file "
            "WHERE edition_id = ? ORDER BY byte_size DESC",
            (row["edition_id"],),
        ).fetchall()
        payloads = [item for item in files if not _is_evidence(item["headers_json"])]
        usable = [
            item
            for item in payloads
            if (item["byte_size"] or 0) >= min_usable_bytes
            and (item["http_status"] is None or 200 <= item["http_status"] < 300)
        ]
        if usable:
            set_edition_status(connection, row["edition_id"], "collected")
            stats["collected"] += 1
            continue

        report, _path = latest_run_report(root, row["edition_id"])
        if payloads:
            evidence = payloads[0]["raw_file_id"]
        elif report is not None and write_evidence:
            meta_path = write_evidence_artifact(
                root,
                row["edition_id"],
                source_url=row["program_url"] or "",
                report=report,
            )
            register_raw_files(connection, root, edition_ids=[row["edition_id"]])
            evidence_row = connection.execute(
                "SELECT raw_file_id FROM raw_file WHERE edition_id = ? "
                "ORDER BY byte_size DESC",
                (row["edition_id"],),
            ).fetchone()
            if evidence_row is None:  # pragma: no cover - defensive
                raise RuntimeError(f"evidence not registered: {meta_path}")
            evidence = evidence_row["raw_file_id"]
        else:
            stats["no_run"].append(row["edition_id"])
            continue

        reason = _gone_reason(report, payloads)
        if reason not in GONE_REASONS:  # pragma: no cover - defensive
            reason = "unreachable"
        set_edition_status(
            connection,
            row["edition_id"],
            "gone",
            reason=reason,
            evidence_raw_file_id=evidence,
        )
        stats["gone"] += 1
    return stats


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Register raw files and drive statuses.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--archive-root", default=str(DEFAULT_ARCHIVE_ROOT))
    args = parser.parse_args(argv)
    connection = connect(args.db)
    try:
        before = connection.execute("SELECT COUNT(*) FROM raw_file").fetchone()[0]
        registered = register_raw_files(connection, args.archive_root)
        statuses = drive_statuses(connection, args.archive_root)
        after = connection.execute("SELECT COUNT(*) FROM raw_file").fetchone()[0]
    finally:
        connection.close()
    print(f"raw files: {before} -> {after} ({registered})")
    print(
        "statuses: "
        f"collected={statuses['collected']} gone={statuses['gone']} "
        f"unchanged={statuses['unchanged']}"
    )
    if statuses["no_run"]:
        print(f"no collection run: {', '.join(statuses['no_run'])}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

"""Ingest an owner-supplied program PDF into the archive and readable store.

Some sources are unreachable to automated clients (e.g. a Cloudflare WAF) or are
delivered as a one-off signed URL. In those cases the owner supplies the programme
PDF directly. This command keeps the bytes in two places:

* ``data/raw/<edition>/<sha256>.pdf`` — the immutable content-addressed archive
  (with a ``.meta.json`` sidecar) so the DB status pipeline sees it;
* ``data/programs/<edition>/<name>.pdf`` — a readable reference copy plus a sidecar.

It performs no parsing and no network I/O.

Usage::

    python -m collect.ingest --edition bdpcepr-2026 --pdf "/path/programme.pdf" \
        --source-url https://cepr.org/system/files/...pdf
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    DEFAULT_PROGRAMS_ROOT,
    FetchResult,
    archive_page,
    now_iso,
    save_program_pdf,
)


def ingest_program_pdf(
    edition_id: str,
    pdf_path: str | Path,
    *,
    raw_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    programs_root: str | Path = DEFAULT_PROGRAMS_ROOT,
    source_url: str | None = None,
    name: str | None = None,
) -> dict:
    """Archive a local PDF and keep a readable copy; return a small report."""
    source = Path(pdf_path)
    body = source.read_bytes()
    if not body.startswith(b"%PDF"):
        raise ValueError(f"not a PDF: {source}")
    url = source_url or f"file://{source.resolve()}"
    result = FetchResult(
        url=url,
        final_url=url,
        http_status=None,
        content_type="application/pdf",
        body=body,
        captured_at=now_iso(),
    )
    archived = archive_page(result, raw_root, edition_id, kind="program", fetch_method="static")
    saved = save_program_pdf(
        edition_id, body, url, programs_root=programs_root, name=name or source.name
    )
    return {
        "edition_id": edition_id,
        "sha256": archived.sha256,
        "raw_path": str(archived.storage_path),
        "program_path": str(saved) if saved else None,
        "byte_size": len(body),
        "source_url": url,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ingest an owner-supplied program PDF.")
    parser.add_argument("--edition", required=True)
    parser.add_argument("--pdf", required=True, help="path to a local PDF")
    parser.add_argument("--name", default=None, help="filename under data/programs/<edition>/")
    parser.add_argument("--source-url", default=None)
    parser.add_argument("--raw-root", default=str(DEFAULT_ARCHIVE_ROOT))
    parser.add_argument("--programs-root", default=str(DEFAULT_PROGRAMS_ROOT))
    args = parser.parse_args(argv)

    info = ingest_program_pdf(
        args.edition,
        args.pdf,
        raw_root=args.raw_root,
        programs_root=args.programs_root,
        source_url=args.source_url,
        name=args.name,
    )
    print(json.dumps(info, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

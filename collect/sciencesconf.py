"""Sciencesconf contribution collector (optional co-author enrichment, Stage 1).

The public program index only shows one scheduled speaker per paper. Sciencesconf
also has a per-contribution page that lists every author; when it is public this
collector archives it so :mod:`extract.sciencesconf` can attach full author lists.
The page is frequently gated behind a login or returns an empty listing for
anonymous visitors, so each probe records robots, HTTP status and a short evidence
snippet and never aborts the batch.

This is collection only: it stores bytes and a run report, no parsing.

Usage::

    python -m collect.sciencesconf --edition gdre-2026
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path
from urllib.parse import urlparse

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    USER_AGENT,
    archive_page,
    now_iso,
    write_run_report,
)
from collect.conftool import PoliteFetcher, RobotsDisallowed

DEFAULT_PROGRAM = "https://gdre-2026.sciencesconf.org/program/details"

_MAX_IDS = 200


def event_ids(document: str) -> list[str]:
    """Return every programme session id found on a Sciencesconf program page."""
    ids: list[str] = []
    for raw in re.findall(r"id=['\"]evt(\d+)['\"]", document):
        if raw not in ids:
            ids.append(raw)
    for raw in re.findall(r"sess_(\d+)", document):
        if raw not in ids:
            ids.append(raw)
    return ids


def contribution_url(base: str, event_id: str) -> str:
    """Build the per-session contribution page URL for an event id."""
    parsed = urlparse(base)
    return f"{parsed.scheme}://{parsed.netloc}/program/contribution/{event_id}"


def collect(
    program_url: str,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    edition_id: str = "gdre-2026",
    fetcher: PoliteFetcher | None = None,
    max_ids: int = _MAX_IDS,
) -> dict:
    """Archive each contribution page reachable from ``program_url``."""
    fetcher = fetcher or PoliteFetcher()
    summary: dict = {
        "edition_id": edition_id,
        "family": "sciencesconf",
        "program_url": program_url,
        "started_at": now_iso(),
        "finished_at": None,
        "status": "failed",
        "page_count": 0,
        "new_payloads": 0,
        "bytes_total": 0,
        "robots": {},
        "pages": [],
        "errors": [],
        "notes": [
            (
                "co-author enrichment is best-effort: contribution pages are often "
                "login-gated or empty for anonymous visitors"
            )
        ],
        "run_report": None,
    }
    try:
        program = fetcher.get(program_url)
    except Exception as exc:  # noqa: BLE001 - recorded, never hidden
        summary["errors"].append({"url": program_url, "error": repr(exc)})
        summary["finished_at"] = now_iso()
        summary["run_report"] = write_run_report(summary, archive_root, edition_id)
        return summary

    archived_program = archive_page(program, archive_root, edition_id, "program")
    summary["pages"].append(
        {
            "url": program.url,
            "kind": "program",
            "http_status": program.http_status,
            "sha256": archived_program.sha256,
            "byte_size": len(program.body),
            "created": archived_program.created,
        }
    )
    summary["new_payloads"] += int(archived_program.created)
    summary["bytes_total"] += len(program.body)
    summary["robots"][urlparse(program_url).netloc] = _robots(fetcher, program_url)

    ids = event_ids(program.body.decode("utf-8", errors="replace"))[:max_ids]
    for event_id in ids:
        url = contribution_url(program_url, event_id)
        try:
            result = fetcher.get(url)
        except RobotsDisallowed:
            summary["errors"].append({"url": url, "error": "robots disallowed"})
            continue
        except Exception as exc:  # noqa: BLE001 - recorded, never hidden
            summary["errors"].append({"url": url, "error": repr(exc)})
            continue
        archived = archive_page(result, archive_root, edition_id, f"contribution-{event_id}")
        has_author = "author" in result.body.decode("utf-8", errors="replace").lower()
        summary["pages"].append(
            {
                "url": url,
                "kind": f"contribution-{event_id}",
                "http_status": result.http_status,
                "sha256": archived.sha256,
                "byte_size": len(result.body),
                "created": archived.created,
                "mentions_author": has_author,
            }
        )
        summary["new_payloads"] += int(archived.created)
        summary["bytes_total"] += len(result.body)

    contributions = [p for p in summary["pages"] if p["kind"].startswith("contribution-")]
    useful = [p for p in contributions if p.get("mentions_author") and p["byte_size"] > 2000]
    summary["page_count"] = len(summary["pages"])
    summary["status"] = "captured" if useful else ("thin" if contributions else "empty")
    if not useful:
        summary["notes"].append(
            "no contribution page exposed author lists to an anonymous client; the "
            "program index (speaker + affiliations) remains the extraction source"
        )
    summary["finished_at"] = now_iso()
    summary["run_report"] = write_run_report(summary, archive_root, edition_id)
    return summary


def _robots(fetcher: PoliteFetcher, url: str) -> bool | None:
    try:
        return bool(fetcher.robots_allows(url))
    except Exception:  # noqa: BLE001 - evidence only
        return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive Sciencesconf contribution pages")
    parser.add_argument("--edition", default="gdre-2026")
    parser.add_argument("--program-url", default=DEFAULT_PROGRAM)
    parser.add_argument("--ignore-robots", action="store_true")
    parser.add_argument("--delay", type=float, default=1.5)
    args = parser.parse_args(argv)
    print(f"user agent: {USER_AGENT}")
    summary = collect(
        args.program_url,
        edition_id=args.edition,
        fetcher=PoliteFetcher(delay=args.delay, skip_robots=args.ignore_robots),
    )
    print(f"{summary['status']}: {summary['page_count']} pages, {len(summary['errors'])} errors")
    print(summary["run_report"])
    return 0 if summary["status"] in {"captured", "empty", "thin"} else 1


if __name__ == "__main__":
    raise SystemExit(main())

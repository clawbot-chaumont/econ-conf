"""Archive the complete NBER Summer Institute programme.

The Summer Institute index links one page per sub-conference. Each sub-conference
page links its full printable agenda on ``conference.nber.org``. This collector
archives the index, every sub-conference page, and every printable agenda. It
performs no paper parsing; that belongs to :mod:`extract.nber`.

Usage::

    python -m collect.nber --edition sic-2026
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path
from urllib.parse import urljoin, urlparse

import yaml

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    USER_AGENT,
    archive_page,
    now_iso,
    write_run_report,
)
from collect.conftool import PoliteFetcher

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
DEFAULT_DELAY = 0.75
DEFAULT_TIMEOUT = 30
DEFAULT_RETRIES = 3
AGENDA_HOST = "https://conference.nber.org"
_CONF_ID = re.compile(r"simple_printable\?conf_id=([A-Za-z0-9]+)")
_PROGRAM_PATH = re.compile(r"/conferences/(si-2026-[^/#?]+|"
                           r"[^/#?]*boot-camp-summer-2026)")


def load_edition(registry_path: str | Path, edition_id: str) -> dict:
    document = yaml.safe_load(Path(registry_path).read_text(encoding="utf-8"))
    for series in document.get("series", []):
        for edition in series.get("editions", []):
            if edition.get("id") == edition_id:
                return edition
    raise SystemExit(f"unknown edition id: {edition_id}")


def discover_program_pages(index_html: str | bytes, base_url: str) -> list[str]:
    """Return the sub-conference page URLs linked from the Summer Institute index."""
    if isinstance(index_html, bytes):
        index_html = index_html.decode("utf-8", errors="replace")
    urls: set[str] = set()
    for href in re.findall(r'href="([^"]+)"', index_html):
        absolute = urljoin(base_url, href)
        parsed = urlparse(absolute)
        if parsed.netloc != urlparse(base_url).netloc:
            continue
        if _PROGRAM_PATH.search(parsed.path):
            urls.add(absolute.split("#")[0])
    return sorted(urls)


def discover_conf_id(html: str | bytes) -> str | None:
    """Return the ``conf_id`` used by the printable agenda, when present."""
    if isinstance(html, bytes):
        html = html.decode("utf-8", errors="replace")
    match = _CONF_ID.search(html)
    return match.group(1) if match else None


def agenda_url(conf_id: str) -> str:
    return f"{AGENDA_HOST}/agenda/simple_printable?conf_id={conf_id}"


def crawl(
    fetcher: PoliteFetcher,
    *,
    edition_id: str,
    index_url: str,
    archive_root: str | Path,
) -> dict:
    report: dict = {
        "edition_id": edition_id,
        "index_url": index_url,
        "started_at": now_iso(),
        "index": None,
        "programs": [],
    }

    result = fetcher.get(index_url)
    index_page = archive_page(result, archive_root, edition_id, kind="program")
    report["index"] = {
        "url": result.url,
        "final_url": result.final_url,
        "sha256": index_page.sha256,
        "created": index_page.created,
        "http_status": result.http_status,
    }
    pages = discover_program_pages(result.body, result.final_url or index_url)
    if not pages:
        raise SystemExit(f"{edition_id}: no sub-conference pages found at {index_url}")

    for page_url in pages:
        entry: dict = {"page_url": page_url}
        try:
            page = fetcher.get(page_url)
        except Exception as exc:  # noqa: BLE001 - recorded in the run report
            entry.update({"status": "error", "error": repr(exc)})
            report["programs"].append(entry)
            continue
        archived_page = archive_page(
            page, archive_root, edition_id, kind="subconference"
        )
        entry.update(
            {
                "page_sha256": archived_page.sha256,
                "page_created": archived_page.created,
                "http_status": page.http_status,
            }
        )
        conf_id = discover_conf_id(page.body)
        if not conf_id:
            entry["status"] = "missing_conf_id"
            report["programs"].append(entry)
            continue
        target = agenda_url(conf_id)
        entry["conf_id"] = conf_id
        entry["agenda_url"] = target
        try:
            agenda = fetcher.get(target)
        except Exception as exc:  # noqa: BLE001
            entry.update({"status": "agenda_error", "error": repr(exc)})
            report["programs"].append(entry)
            continue
        archived_agenda = archive_page(
            agenda, archive_root, edition_id, kind="agenda"
        )
        entry.update(
            {
                "status": "ok",
                "agenda_sha256": archived_agenda.sha256,
                "agenda_created": archived_agenda.created,
                "agenda_http_status": agenda.http_status,
            }
        )
        report["programs"].append(entry)

    report["finished_at"] = now_iso()
    report["ok"] = sum(1 for item in report["programs"] if item["status"] == "ok")
    report["failed"] = len(report["programs"]) - report["ok"]
    report["report_path"] = write_run_report(report, archive_root, edition_id)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--edition", default="sic-2026")
    parser.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    parser.add_argument("--index-url", default=None)
    parser.add_argument("--archive-root", default=str(DEFAULT_ARCHIVE_ROOT))
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY)
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    parser.add_argument("--retries", type=int, default=DEFAULT_RETRIES)
    parser.add_argument("--ignore-robots", action="store_true")
    args = parser.parse_args(argv)

    edition = load_edition(args.registry, args.edition)
    index_url = args.index_url or edition.get("program_url")
    if not index_url:
        raise SystemExit(f"{args.edition}: no program_url in the registry")
    fetcher = PoliteFetcher(
        delay=args.delay,
        retries=args.retries,
        timeout=args.timeout,
        user_agent=USER_AGENT,
        skip_robots=args.ignore_robots,
    )
    report = crawl(
        fetcher,
        edition_id=args.edition,
        index_url=index_url,
        archive_root=args.archive_root,
    )
    print(
        f"{args.edition}: archived {report['ok']} agendas"
        f" ({report['failed']} failed) at {report['finished_at']}"
    )
    print(report["report_path"])
    if report["failed"]:
        for item in report["programs"]:
            if item["status"] != "ok":
                print(f"  {item['status']}: {item.get('page_url')}")
        return 1
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

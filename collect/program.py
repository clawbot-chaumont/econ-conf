"""Polite program capture for every registered edition (Stage 1).

The collector fetches each edition's registered programme source, follows
program-relevant links on the same host, and archives every byte content-addressed
under ``data/raw/<edition_id>/``. It never interprets paper/session content: field
extraction belongs to :mod:`extract`.

Usage::

    python -m collect.program --edition aea-2026 --ignore-robots
    python -m collect.program --all --exclude efa-2026 --ignore-robots --delay 1.0

A per-edition report is written to ``data/raw/<edition_id>/fetch-runs/``; the
aggregate report is written to ``data/outputs/rescrape/``.
"""
from __future__ import annotations

import argparse
import json
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urljoin, urlparse

import yaml

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    USER_AGENT,
    FetchResult,
    archive_page,
    now_iso,
    save_program_pdf,
    write_run_report,
)
from collect.conftool import PoliteFetcher, crawl

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
DEFAULT_REPORT_DIR = Path("data/outputs/rescrape")
MIN_USABLE_BYTES = 2000

#: Concurrent fetches per edition. Politeness is preserved by the fetcher's
#: per-origin throttle (one request started per ``delay`` seconds); concurrency
#: hides each request's transfer latency, which dominates on slow origins.
DEFAULT_WORKERS = 8

#: Programme sources that are not (or no longer) the registry ``program_url``.
#: Every entry records the evidence so a substitution is never silent.
SOURCE_OVERRIDES: dict[str, dict] = {
    "aea-2026": {
        "extra_urls": ["https://www.aeaweb.org/conf2026/preliminary/search/index"],
        "reason": (
            "the /conference/2026/program page renders only the first 50 sessions; the "
            "site's own search endpoint returns the complete formatted listing "
            "(documented in data/conferences/aea2026/scrape_aea.py)"
        ),
    },
    "eea-2026": {
        "program_url": "https://eea-esem-congresses.org/full-programme",
        "reason": (
            "registry program_url https://eea2026.org/ does not resolve (DNS NXDOMAIN "
            "on 2026-12-05); the live programme is the one referenced by "
            "data/conferences/eea2026/eea_scraper_v3.py"
        ),
    },
    "ifabs-2026": {
        "conftool_base": "https://www.conftool.com/ifabs2026-london",
        "reason": "ConfTool base taken from data/conferences/ifabs2026/scrape_ifabs.py",
    },
    "iaae-2026": {
        "program_url": "https://editorialexpress.com/conference/IAAE2026/program/IAAE2026.html",
        "skip_website": True,
        "reason": (
            "registry program_url https://iaae2026.org/ is DNS NXDOMAIN (2026-12-05); "
            "the public Editorial Express programme page is the source recorded in "
            "data/conferences/iaae2026 (program_json_url / Editorial Express scraper)"
        ),
    },
    "mye-2026": {
        "program_url": "https://www.eaye.info/eayeam/",
        "skip_website": True,
        "reason": (
            "registry program_url https://www.smye.org/ now returns a parked JS "
            "redirect to /lander; the society site recorded by the legacy scraper is "
            "https://eaye.info/eayeam/ (data/conferences/mye2026/scrape_mye_v3.py)"
        ),
    },
    "sfs-2026": {
        "conftool_base": "https://www.conftool.com/sfs-cavalcade-2026",
        "reason": (
            "registry program_url is the host society page; the legacy normalized "
            "metadata records the ConfTool programme at "
            "https://www.conftool.com/sfs-cavalcade-2026/sessions.php"
        ),
    },
    "cmfr-2026": {
        "program_url": (
            "https://www.sec.gov/newsroom/meetings-events/13th-annual-conference-"
            "financial-market-regulation/13th-annual-conference-financial-market-"
            "regulation-day-one-agenda"
        ),
        "extra_urls": [
            (
                "https://www.sec.gov/newsroom/meetings-events/13th-annual-conference-"
                "financial-market-regulation/13th-annual-conference-financial-market-"
                "regulation-day-two-agenda"
            )
        ],
        "family": "static_html",
        "skip_website": True,
        "max_pages": 2,
        "user_agent": (
            "econ-conf/0.3 (academic conference tracker; owner-authorized; "
            "contact econ-conf@example.com)"
        ),
        "reason": (
            "registry program_url is the generic SEC DERA announcement page and the "
            "legacy Editorial Express source (conference/CFMR2026) is gone; the SEC "
            "publishes the two-day agenda at these URLs. sec.gov requires a declared "
            "contact in the User-Agent for automated clients."
        ),
    },
    "sfwfir-2026": {
        "program_url": (
            "https://events.bse.eu/live/files/6394-sf2026-program-financial-"
            "intermediation-and-risk"
        ),
        "family": "pdf",
        "skip_website": True,
        "reason": (
            "registry program_url https://www.bse.eu/events/... returns HTTP 404; the "
            "BSE hosts the 2026 Summer Forum programme PDF at events.bse.eu/live/files/"
            "6394-sf2026-program-financial-intermediation-and-risk"
        ),
    },
    "bfsr-2026": {
        "program_url": (
            "https://www.bancaditalia.it/media/agenda/convegni-2026/"
            "5th-BdI-Bocconi-EIEF-CEPR-program.pdf?language_id=1"
        ),
        "family": "pdf",
        "skip_website": True,
        "reason": (
            "registry program_url https://www.bancaditalia.it/pubblicazioni/altri-"
            "convegni/2026-bocconi/index.html returns HTTP 404; the programme PDF is "
            "still served from the Bank of Italy media/agenda path"
        ),
    },
    "cea-2026": {
        "program_url": (
            "https://www.economics.ca/resources/Documents/pdf/CEA%20Programme%20"
            "Archive/CEA2026.pdf"
        ),
        "family": "pdf",
        "skip_website": True,
        "reason": (
            "registry program_url https://economics.ca/2026/ returns HTTP 404; the "
            "Canadian Economics Association lists CEA2026.pdf on "
            "https://www.economics.ca/past-conferences, which links the stable unsigned "
            "PDF at www.economics.ca/resources/Documents/pdf/"
            "CEA%20Programme%20Archive/CEA2026.pdf (the wildapricot CDN link is a "
            "short-lived signed token and expires within minutes)"
        ),
    },
    "swcfi-2026": {
        "program_url": "https://www.swiss-fi.com/past-conferences/2026",
        "family": "static_html",
        "skip_website": True,
        "max_pages": 8,
        "reason": (
            "registry program_url https://www.bis.org/events/swcfi2026 returns HTTP "
            "404; the Swiss Finance Institute publishes the 2026 conference page at "
            "swiss-fi.com/past-conferences/2026"
        ),
    },
}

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
    ".pptx",
    ".ppt",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".zip",
    ".mp4",
)

#: Path fragments that are site navigation rather than programme content. Link
#: discovery only; the deny-list keeps the page budget for real program pages.
_LINK_DENY = (
    "/wp-json",
    "/feed",
    "/login",
    "/logout",
    "/register",
    "/registration",
    "/account",
    "/user/",
    "/about",
    "/contact",
    "/news",
    "/press",
    "/committees",
    "/membership",
    "/careers",
    "/donate",
    "/subscribe",
    "/privacy",
    "/terms",
    "/cookie",
    "/accessibility",
    "/programs-projects",
    "/calls-papers",
    "/program/paper/",
    "/program/powerpoint/",
    "/program/poster/",
    "powerpoint",
    "return=",
    "application",
    "expenses",
    "policy",
    "template",
    "guideline",
    "instruction",
    "hotel",
    "visa",
)

#: Link keywords that identify program pages per source family. Link discovery only:
#: the bytes themselves are never interpreted.
FAMILY_HINTS: dict[str, tuple[str, ...]] = {
    "editorial_express": ("program", "session", ".pdf"),
    "sciencesconf": ("session", "program", "paper", ".pdf"),
    "static_html": (
        "session",
        "program",
        "programme",
        "agenda",
        "schedule",
        "timetable",
        "detailed",
        ".pdf",
    ),
    "pdf": (".pdf", "program", "programme", "paper", "session"),
    "custom": ("session", "program"),
    "wfa_portal": ("conferencesession", "viewpaper", "session", "paper"),
    "unknown": ("program", "programme", "paper", "session"),
}

FAMILY_PAGE_LIMITS: dict[str, int] = {
    "editorial_express": 40,
    "sciencesconf": 40,
    "static_html": 300,
    "pdf": 40,
    "custom": 600,
    "wfa_portal": 200,
    "unknown": 40,
}


@dataclass(frozen=True)
class Edition:
    """One registered edition, flattened from the registry YAML."""

    id: str
    short_name: str
    family: str
    program_url: str | None
    website_url: str | None
    start: str
    end: str


def load_editions(registry_path: str | Path = DEFAULT_REGISTRY) -> list[Edition]:
    """Return every edition from ``registry/conferences.yaml`` in file order."""
    data = yaml.safe_load(Path(registry_path).read_text(encoding="utf-8"))
    editions: list[Edition] = []
    for series in data["series"]:
        for edition in series["editions"]:
            editions.append(
                Edition(
                    id=edition["id"],
                    short_name=series["short_name"],
                    family=edition.get("source_family") or "unknown",
                    program_url=edition.get("program_url"),
                    website_url=edition.get("website_url"),
                    start=edition["dates"]["start"],
                    end=edition["dates"]["end"],
                )
            )
    return editions


def edition_dates(edition: Edition) -> list[str]:
    """Expand the edition's start/end dates into an inclusive list of ISO days."""
    start = date.fromisoformat(edition.start)
    end = date.fromisoformat(edition.end)
    if end < start:
        raise ValueError(f"{edition.id}: end date precedes start date")
    return [
        (start + timedelta(days=offset)).isoformat()
        for offset in range((end - start).days + 1)
    ]


def conftool_base_url(program_url: str) -> str:
    """Strip a ConfTool entry page down to the conference base URL."""
    parsed = urlparse(program_url)
    path = parsed.path
    for tail in ("/index.php", "/sessions.php"):
        path = path.removesuffix(tail)
    return f"{parsed.scheme}://{parsed.netloc}{path.rstrip('/')}"


def program_source(edition: Edition) -> str | None:
    """Return the effective programme URL, honouring the documented overrides."""
    override = SOURCE_OVERRIDES.get(edition.id, {})
    return override.get("program_url") or edition.program_url


def effective_family(edition: Edition) -> str:
    """Return the source family after documented overrides."""
    return SOURCE_OVERRIDES.get(edition.id, {}).get("family") or edition.family


def seed_urls(edition: Edition, include_website: bool = True) -> list[str]:
    """Return the ordered, de-duplicated seed URLs for one edition."""
    override = SOURCE_OVERRIDES.get(edition.id, {})
    candidates: list[str | None] = [program_source(edition)]
    candidates.extend(override.get("extra_urls", []))
    if include_website and effective_family(edition) != "conftool" and not override.get(
        "skip_website"
    ):
        candidates.append(edition.website_url)
    seeds: list[str] = []
    for url in candidates:
        if url and url not in seeds:
            seeds.append(url)
    return seeds


def discover_links(body: bytes, base_url: str, hints: tuple[str, ...]) -> list[str]:
    """Return same-host links whose path/query matches a program keyword.

    This is link discovery, not content parsing: only ``href`` targets are read.
    """
    text = body.decode("utf-8", errors="replace")
    raw_links = re.findall(r'href=["\']([^"\']+)["\']', text)
    raw_links += re.findall(r'href=\\"([^"\\]+)\\"', text)
    host = urlparse(base_url).netloc.lower()
    found: list[str] = []
    for raw in raw_links:
        candidate = (
            raw.replace("\\/", "/").replace("\\u0026", "&").replace("&amp;", "&").strip()
        )
        if not candidate or candidate.startswith(("#", "mailto:", "javascript:", "tel:")):
            continue
        parts = urlparse(urljoin(base_url, candidate))
        if parts.scheme not in {"http", "https"} or parts.netloc.lower() != host:
            continue
        if parts.path.lower().endswith(_ASSET_SUFFIXES):
            continue
        haystack = f"{parts.path}?{parts.query}".lower()
        if any(stop in haystack for stop in _LINK_DENY):
            continue
        if hints and not any(hint in haystack for hint in hints):
            continue
        target = parts._replace(fragment="").geturl()
        if target not in found:
            found.append(target)
    return found


def _page_record(archived, result, kind: str) -> dict:
    return {
        "url": result.url,
        "final_url": result.final_url,
        "kind": kind,
        "http_status": result.http_status,
        "content_type": result.content_type,
        "sha256": archived.sha256,
        "byte_size": len(result.body),
        "created": archived.created,
    }


def _fetch_and_archive(fetcher, url: str, kind: str, archive_root, edition_id: str) -> dict:
    """Fetch one URL and archive it; runs in a worker thread.

    Network I/O and the content-addressed write happen off the main thread so
    independent downloads overlap. HTTP errors are archived as ``error`` evidence.
    """
    try:
        result = fetcher.get(url)
    except HTTPError as exc:
        body = exc.read() or b""
        result = FetchResult(
            url=url,
            final_url=url,
            http_status=exc.code,
            content_type=exc.headers.get("Content-Type", ""),
            body=body,
            captured_at=now_iso(),
        )
        archived = archive_page(result, archive_root, edition_id, "error")
        return {"url": url, "kind": "error", "result": result, "archived": archived,
                "http_error": exc.code, "exc": None}
    except Exception as exc:  # noqa: BLE001 - recorded, never hidden
        return {"url": url, "kind": kind, "result": None, "archived": None,
                "http_error": None, "exc": exc}
    archived = archive_page(result, archive_root, edition_id, kind)
    if kind == "program":
        # New rule: retain a readable copy of every program obtained as a PDF.
        save_program_pdf(edition_id, result.body, result.final_url or result.url)
    return {"url": url, "kind": kind, "result": result, "archived": archived,
            "http_error": None, "exc": None}


def _robots_verdict(fetcher, url: str) -> bool | None:
    """Record what robots.txt says for the host (None when it cannot be read)."""
    try:
        return bool(fetcher.robots_allows(url))
    except Exception:  # noqa: BLE001 - evidence only, never fatal
        return None


def capture_page(edition: Edition, *, archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
                 delay: float = 1.0) -> dict:
    """Fetch just the registered programme page and archive it (one request).

    For static single-page programmes whose extractor reads one archived file,
    this is the minimal capture: no link discovery, robots.txt honoured.
    """
    url = seed_urls(edition, include_website=False)[0]
    fetcher = PoliteFetcher(delay=delay)
    fetched = _fetch_and_archive(fetcher, url, "program", archive_root, edition.id)
    record = {
        "edition": edition.id,
        "program_url": url,
        "robots_allows": _robots_verdict(fetcher, url),
    }
    if fetched["exc"] is not None:
        record.update({"status": "error", "error": str(fetched["exc"])})
        return record
    record.update(_page_record(fetched["archived"], fetched["result"], fetched["kind"]))
    record["status"] = "archived" if fetched["http_error"] is None else "http_error"
    return record


def _count_new_payloads(report: dict) -> int:
    created = sum(1 for day in report["dates"].values() if day["day_created"])
    created += sum(
        1
        for day in report["dates"].values()
        for session in day["sessions"]
        if session["created"]
    )
    return created


def _capture_conftool(
    fetcher,
    edition: Edition,
    archive_root: str | Path,
    max_pages: int | None,
) -> dict:
    override = SOURCE_OVERRIDES.get(edition.id, {})
    base_url = override.get("conftool_base") or conftool_base_url(edition.program_url or "")
    dates = edition_dates(edition)
    report = crawl(
        fetcher=fetcher,
        archive_root=archive_root,
        edition_id=edition.id,
        base_url=base_url,
        dates=dates,
        max_sessions=max_pages,
    )
    session_pages = sum(len(day["sessions"]) for day in report["dates"].values())
    day_pages = len(report["dates"])
    notes = [f"source override: {override['reason']}"] if override else []
    return {
        "edition_id": edition.id,
        "short_name": edition.short_name,
        "family": effective_family(edition),
        "program_url": program_source(edition),
        "base_url": base_url,
        "dates": dates,
        "status": "captured" if session_pages else ("empty" if day_pages else "failed"),
        "page_count": day_pages + session_pages,
        "session_pages": session_pages,
        "new_payloads": _count_new_payloads(report),
        "bytes_total": None,
        "errors": report["errors"],
        "notes": notes,
        "run_report": report["report_path"],
    }


def capture_edition(
    fetcher,
    edition: Edition,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    max_pages: int | None = None,
    include_website: bool = True,
    record_robots: bool = True,
    workers: int | None = None,
) -> dict:
    """Archive one edition's programme source(s) and return a run summary."""
    started_at = now_iso()
    override = SOURCE_OVERRIDES.get(edition.id, {})
    if override.get("user_agent"):
        # Some hosts (e.g. sec.gov) require the requester to declare a contact in
        # the User-Agent; cloning keeps the shared throttle/delay settings.
        fetcher = PoliteFetcher(
            delay=fetcher.delay,
            retries=fetcher.retries,
            timeout=fetcher.timeout,
            user_agent=override["user_agent"],
            skip_robots=fetcher.skip_robots,
        )
    family = effective_family(edition)
    if family == "conftool":
        summary = _capture_conftool(fetcher, edition, archive_root, max_pages)
        summary["started_at"] = started_at
        summary["finished_at"] = now_iso()
        summary["robots"] = (
            {urlparse(summary["base_url"]).netloc: _robots_verdict(fetcher, summary["base_url"])}
            if record_robots
            else {}
        )
        write_run_report(summary, archive_root, edition.id)
        return summary

    limit = (
        max_pages
        if max_pages is not None
        else (override.get("max_pages") or FAMILY_PAGE_LIMITS.get(family, 40))
    )
    seeds = seed_urls(edition, include_website=include_website)
    summary: dict = {
        "edition_id": edition.id,
        "short_name": edition.short_name,
        "family": family,
        "program_url": program_source(edition),
        "seeds": seeds,
        "started_at": started_at,
        "finished_at": None,
        "status": "failed",
        "page_count": 0,
        "new_payloads": 0,
        "bytes_total": 0,
        "robots": {},
        "pages": [],
        "errors": [],
        "notes": [],
        "run_report": None,
    }
    if override:
        summary["notes"].append(f"source override: {override['reason']}")
    if not seeds:
        summary["status"] = "no_source"
        summary["finished_at"] = now_iso()
        summary["run_report"] = write_run_report(summary, archive_root, edition.id)
        return summary

    if record_robots:
        for seed in seeds:
            host = urlparse(seed).netloc
            summary["robots"].setdefault(host, _robots_verdict(fetcher, seed))

    hints = FAMILY_HINTS.get(family, FAMILY_HINTS["unknown"])
    queue: list[tuple[str, str]] = [(url, "program") for url in seeds]
    seen: set[str] = set()
    workers = workers or override.get("workers") or DEFAULT_WORKERS
    workers = max(1, int(workers))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        while queue and len(summary["pages"]) < limit:
            frontier: list[tuple[str, str]] = []
            while (
                queue
                and len(frontier) < workers * 2
                and len(summary["pages"]) + len(frontier) < limit
            ):
                url, kind = queue.pop(0)
                if url in seen:
                    continue
                seen.add(url)
                frontier.append((url, kind))
            if not frontier:
                break
            outcomes = list(
                pool.map(
                    lambda item: _fetch_and_archive(
                        fetcher, item[0], item[1], archive_root, edition.id
                    ),
                    frontier,
                )
            )
            for outcome in outcomes:  # deterministic: preserve frontier order
                url = outcome["url"]
                if outcome["exc"] is not None:
                    summary["errors"].append({"url": url, "error": repr(outcome["exc"])})
                    print(f"  {outcome['kind']} {url}: ERROR {outcome['exc']!r}", flush=True)
                    continue
                result = outcome["result"]
                archived = outcome["archived"]
                if outcome["http_error"] is not None:
                    summary["pages"].append(_page_record(archived, result, "error"))
                    summary["new_payloads"] += int(archived.created)
                    summary["bytes_total"] += len(result.body)
                    summary["errors"].append(
                        {"url": url, "error": f"HTTP {outcome['http_error']}"}
                    )
                    print(
                        f"  error {url}: HTTP {outcome['http_error']} "
                        f"{archived.sha256[:12]} {len(result.body)}B",
                        flush=True,
                    )
                    continue
                summary["pages"].append(_page_record(archived, result, outcome["kind"]))
                summary["new_payloads"] += int(archived.created)
                summary["bytes_total"] += len(result.body)
                print(
                    f"  {outcome['kind']} {url}: {archived.sha256[:12]} "
                    f"{len(result.body)}B "
                    f"({'new' if archived.created else 'unchanged'})",
                    flush=True,
                )
                looks_like_markup = result.content_type.lower().startswith(
                    ("text/html", "application/json")
                ) or result.body.lstrip()[:1] in (b"{", b"[")
                if looks_like_markup:
                    for link in discover_links(result.body, result.final_url, hints):
                        if link not in seen:
                            queue.append((link, "page"))

    usable = [
        page
        for page in summary["pages"]
        if page["byte_size"] >= MIN_USABLE_BYTES
        and (page["http_status"] is None or 200 <= page["http_status"] < 300)
    ]
    successful = [
        page
        for page in summary["pages"]
        if page["http_status"] is None or 200 <= page["http_status"] < 300
    ]
    if usable:
        summary["status"] = "captured"
    elif successful:
        summary["status"] = "thin"
    else:
        summary["status"] = "failed"
    summary["page_count"] = len(summary["pages"])
    summary["finished_at"] = now_iso()
    summary["run_report"] = write_run_report(summary, archive_root, edition.id)
    return summary


def capture_all(
    editions: list[Edition],
    fetcher,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    max_pages: int | None = None,
    include_website: bool = True,
    record_robots: bool = True,
    workers: int | None = None,
) -> list[dict]:
    """Capture every supplied edition, never aborting the batch on one failure."""
    summaries: list[dict] = []
    for index, edition in enumerate(editions, start=1):
        print(f"\n[{index}/{len(editions)}] {edition.id} ({edition.family})", flush=True)
        try:
            summary = capture_edition(
                fetcher,
                edition,
                archive_root=archive_root,
                max_pages=max_pages,
                include_website=include_website,
                record_robots=record_robots,
                workers=workers,
            )
        except Exception as exc:  # noqa: BLE001 - one edition must not stop the batch
            summary = {
                "edition_id": edition.id,
                "short_name": edition.short_name,
                "family": edition.family,
                "status": "failed",
                "errors": [{"url": None, "error": repr(exc)}],
                "page_count": 0,
                "new_payloads": 0,
                "notes": [],
                "run_report": None,
            }
        print(
            f"  => {summary['status']}: {summary.get('page_count', 0)} pages, "
            f"{len(summary.get('errors', []))} errors",
            flush=True,
        )
        summaries.append(summary)
    return summaries


def render_markdown(summaries: list[dict], generated_at: str) -> str:
    """Render a readable per-edition report."""
    order = {"captured": 0, "thin": 1, "empty": 2, "no_source": 3, "failed": 4}
    rows = sorted(summaries, key=lambda item: (order.get(item["status"], 9), item["edition_id"]))
    lines = [
        "# Re-scrape run report",
        "",
        f"Generated: {generated_at}",
        "",
        f"User agent: `{USER_AGENT}`",
        "",
        "| Edition | Conference | Family | Status | Pages | New | Bytes | Errors |",
        "|---|---|---|---|---:|---:|---:|---:|",
    ]
    for summary in rows:
        lines.append(
            f"| `{summary['edition_id']}` | {summary.get('short_name', '')} | "
            f"{summary.get('family', '')} | **{summary['status']}** | "
            f"{summary.get('page_count', 0)} | {summary.get('new_payloads', 0)} | "
            f"{summary.get('bytes_total') or 0} | {len(summary.get('errors', []))} |"
        )
    notes = [summary for summary in summaries if summary.get("notes")]
    if notes:
        lines.extend(["", "## Source overrides and notes", ""])
        for summary in notes:
            for note in summary["notes"]:
                lines.append(f"- `{summary['edition_id']}`: {note}")
    failures = [summary for summary in summaries if summary.get("errors")]
    if failures:
        lines.extend(["", "## Errors", ""])
        for summary in failures:
            for error in summary["errors"]:
                lines.append(
                    f"- `{summary['edition_id']}` {error.get('url')}: {error.get('error')}"
                )
    lines.append("")
    return "\n".join(lines)


def write_reports(summaries: list[dict], report_dir: str | Path = DEFAULT_REPORT_DIR) -> dict:
    """Write the aggregate JSON and Markdown reports."""
    directory = Path(report_dir)
    directory.mkdir(parents=True, exist_ok=True)
    generated_at = now_iso()
    payload = {"generated_at": generated_at, "user_agent": USER_AGENT, "editions": summaries}
    json_path = directory / "latest.json"
    json_path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    markdown_path = directory / "latest.md"
    markdown_path.write_text(render_markdown(summaries, generated_at), encoding="utf-8")
    return {"json": str(json_path), "markdown": str(markdown_path)}


def _select_editions(editions: list[Edition], wanted: list[str] | None, excluded: list[str] | None):
    selected = editions
    if wanted:
        wanted_ids = set(wanted)
        unknown = wanted_ids - {edition.id for edition in editions}
        if unknown:
            raise SystemExit(f"unknown edition id(s): {', '.join(sorted(unknown))}")
        selected = [edition for edition in selected if edition.id in wanted_ids]
    if excluded:
        excluded_ids = set(excluded)
        selected = [edition for edition in selected if edition.id not in excluded_ids]
    return selected


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive registered conference programmes")
    parser.add_argument("--edition", nargs="+", default=None, help="edition id(s) to capture")
    parser.add_argument("--all", action="store_true", help="capture every registered edition")
    parser.add_argument("--exclude", nargs="+", default=None, help="edition id(s) to skip")
    parser.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    parser.add_argument("--archive-root", default=str(DEFAULT_ARCHIVE_ROOT))
    parser.add_argument("--report-dir", default=str(DEFAULT_REPORT_DIR))
    parser.add_argument("--delay", type=float, default=1.0, help="minimum seconds per request")
    parser.add_argument("--max-pages", type=int, default=None, help="cap pages per edition")
    parser.add_argument(
        "--workers",
        type=int,
        default=None,
        help=f"concurrent fetches per edition (default {DEFAULT_WORKERS})",
    )
    parser.add_argument(
        "--no-website",
        action="store_true",
        help="do not use website_url as a seed (registry program_url only)",
    )
    parser.add_argument(
        "--ignore-robots",
        action="store_true",
        help="proceed despite robots.txt (requires explicit owner permission)",
    )
    parser.add_argument(
        "--page-only",
        action="store_true",
        help="fetch only the registered programme page (single-page programmes)",
    )
    args = parser.parse_args(argv)

    if not args.all and not args.edition:
        parser.error("pass --edition ID... or --all")

    editions = _select_editions(load_editions(args.registry), args.edition, args.exclude)
    if not editions:
        parser.error("no edition left to capture")

    if args.page_only:
        records = [
            capture_page(edition, archive_root=args.archive_root, delay=args.delay)
            for edition in editions
        ]
        for record in records:
            print(
                f"{record['edition']}: {record['status']} "
                f"{record.get('sha256', '')} {record.get('error', '')}".rstrip()
            )
        return 0 if all(record["status"] == "archived" for record in records) else 1

    fetcher = PoliteFetcher(delay=args.delay, skip_robots=args.ignore_robots)
    if args.ignore_robots:
        print("WARNING: robots.txt override enabled by explicit owner permission", flush=True)
    summaries = capture_all(
        editions,
        fetcher,
        archive_root=args.archive_root,
        max_pages=args.max_pages,
        include_website=not args.no_website,
        workers=args.workers,
    )
    reports = write_reports(summaries, args.report_dir)
    counts: dict[str, int] = {}
    for summary in summaries:
        counts[summary["status"]] = counts.get(summary["status"], 0) + 1
    print("\nsummary:", ", ".join(f"{key}={value}" for key, value in sorted(counts.items())))
    print(f"report: {reports['markdown']}")
    return 0 if counts.get("failed", 0) == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

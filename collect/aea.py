"""AEA/ASSA preliminary program collector (Stage 1).

aeaweb.org renders its preliminary program through a small Ajax search engine
(``/assets/.../js/preliminary.js``). The listing page shows only the first 50
sessions; the complete list is returned by a POST to
``/conf<year>/preliminary/search/index`` with the session-type filters set. That
endpoint is CSRF protected and needs the session cookie + ``_csrf`` token from the
listing page. Every session detail page (``/conference/<year>/preliminary/<id>``)
is then served statically and already contains the paper authors, institutions and
abstracts, so no browser rendering is required.

This collector only downloads and archives bytes (the listing page, the JSON
search response and one HTML page per session) under ``data/raw/<edition_id>/``.
It never interprets programme content beyond locating the session detail URLs it
must fetch; all DOM parsing lives in :mod:`extract.aea`.

Usage::

    python -m collect.aea --edition aea-2027
"""
from __future__ import annotations

import argparse
import json
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.parse import urljoin

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    FetchResult,
    archive_page,
    now_iso,
    write_run_report,
)

USER_AGENT = "econ-conf/0.3 (academic conference tracker; owner-authorized)"
BASE_URL = "https://www.aeaweb.org"

#: Default delay between listing/session requests (per worker start).
DEFAULT_DELAY = 0.5
DEFAULT_WORKERS = 8
DEFAULT_TIMEOUT = 60.0

PROGRAM_URLS: dict[str, str] = {
    "aea-2023": "https://www.aeaweb.org/conference/2023/program",
    "aea-2024": "https://www.aeaweb.org/conference/2024/program",
    "aea-2025": "https://www.aeaweb.org/conference/2025/program",
    "aea-2026": "https://www.aeaweb.org/conference/2026/program",
    "aea-2027": "https://www.aeaweb.org/conference/2027/preliminary",
}

#: Session-type filters that return every paper-bearing session (the unfiltered
#: search endpoint returns an empty result set on the preliminary program).
SEARCH_FILTERS = {
    "search[sessionType][event]": "2",
    "search[sessionType][session]": "1",
    "search[view][rpp]": "100000",
    "search[view][detailed]": "1",
}

#: The detail-link segment is ``preliminary/<id>`` for the current programme and
#: ``program/<id>`` for archived past programmes; both resolve to the same page.
_SESSION_LINK = re.compile(r"(?:preliminary|program)/(\d+)")
_YEAR = re.compile(r"/conference/(\d{4})/")


@dataclass(frozen=True)
class SessionRef:
    session_id: str
    url: str


class AeaClient:
    """Minimal cookie-aware client for the preliminary program endpoints."""

    def __init__(self, timeout: float = DEFAULT_TIMEOUT) -> None:
        self.timeout = timeout
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.jar)
        )

    def _request(
        self, url: str, *, data: dict | None = None, referer: str | None = None
    ) -> FetchResult:
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
            "X-Requested-With": "XMLHttpRequest",
        }
        if referer:
            headers["Referer"] = referer
        body = urllib.parse.urlencode(data).encode("utf-8") if data else None
        request = urllib.request.Request(url, data=body, headers=headers)
        with self.opener.open(request, timeout=self.timeout) as response:
            payload = response.read()
            return FetchResult(
                url=url,
                final_url=response.geturl(),
                http_status=response.status if hasattr(response, "status") else 200,
                content_type=response.headers.get("Content-Type", "text/html"),
                body=payload,
                captured_at=now_iso(),
            )

    def listing(self, program_url: str) -> FetchResult:
        return self._request(program_url)

    def search(self, program_url: str, csrf: str) -> FetchResult:
        match = _YEAR.search(program_url)
        if not match:
            raise ValueError(f"cannot derive program year from {program_url!r}")
        endpoint = urljoin(BASE_URL, f"/conf{match.group(1)}/preliminary/search/index")
        data = dict(SEARCH_FILTERS)
        data["_csrf"] = csrf
        return self._request(endpoint, data=data, referer=program_url)

    def session(self, url: str, referer: str) -> FetchResult:
        return self._request(url, referer=referer)


def extract_csrf(html: bytes | str) -> str | None:
    text = html.decode("utf-8", "ignore") if isinstance(html, bytes) else html
    match = re.search(r'name="csrf-token"\s+content="([^"]+)"', text)
    return match.group(1) if match else None


def parse_search_payload(payload: bytes, base_url: str) -> list[SessionRef]:
    """Return the unique session references embedded in the search response.

    This only locates ``preliminary/<id>`` / ``program/<id>`` links so the collector
    knows which pages to fetch; it does not build a programme model (that is
    extraction's job).
    """
    data = json.loads(payload.decode("utf-8"))
    html = data.get("searchResultsHtml") or ""
    refs: dict[str, SessionRef] = {}
    for href in re.findall(
        r'href=[\'"]([^\'"]*(?:preliminary|program)/\d+[^\'"]*)[\'"]', html
    ):
        match = _SESSION_LINK.search(href)
        if not match:
            continue
        session_id = match.group(1)
        url = urljoin(base_url, href.split("?")[0])
        refs.setdefault(session_id, SessionRef(session_id, url))
    return list(refs.values())


def _fetch_session(client: AeaClient, ref: SessionRef, program_url: str) -> FetchResult:
    return client.session(ref.url, referer=program_url)


def collect(
    edition_id: str = "aea-2027",
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    *,
    delay: float = DEFAULT_DELAY,
    workers: int = DEFAULT_WORKERS,
    client: AeaClient | None = None,
) -> dict:
    """Archive the listing, the full search response and every session page."""
    program_url = PROGRAM_URLS[edition_id]
    client = client or AeaClient()
    summary: dict = {
        "edition_id": edition_id,
        "family": "custom",
        "program_url": program_url,
        "seeds": [program_url],
        "started_at": now_iso(),
        "finished_at": None,
        "status": "failed",
        "session_count": 0,
        "page_count": 0,
        "new_payloads": 0,
        "bytes_total": 0,
        "pages": [],
        "errors": [],
        "notes": [
            (
                "listing page archived for the CSRF token; the complete session list "
                "comes from the CSRF-protected /preliminary/search/index endpoint with "
                "session-type filters, and each session page is served statically with "
                "authors, institutions and abstracts"
            ),
        ],
    }

    listing = client.listing(program_url)
    summary["pages"].append(
        _archive_and_describe(listing, archive_root, edition_id, "listing", summary)
    )
    csrf = extract_csrf(listing.body)
    if not csrf:
        summary["errors"].append({"url": program_url, "error": "no csrf token"})
        summary["finished_at"] = now_iso()
        summary["run_report"] = write_run_report(summary, archive_root, edition_id)
        return summary

    if delay:
        time.sleep(delay)
    search = client.search(program_url, csrf)
    summary["pages"].append(
        _archive_and_describe(search, archive_root, edition_id, "search", summary)
    )
    refs = parse_search_payload(search.body, program_url)
    summary["session_count"] = len(refs)

    def work(ref: SessionRef) -> dict:
        if delay:
            time.sleep(delay)
        try:
            result = _fetch_session(client, ref, program_url)
        except Exception as exc:  # noqa: BLE001 - recorded, never hidden
            return {"session_id": ref.session_id, "url": ref.url, "error": repr(exc)}
        return _archive_and_describe(result, archive_root, edition_id, "session", summary)

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        for outcome in pool.map(work, refs):
            if "error" in outcome:
                summary["errors"].append(outcome)
            else:
                summary["pages"].append(outcome)

    summary["page_count"] = len(summary["pages"])
    summary["status"] = "captured" if summary["session_count"] else "failed"
    summary["finished_at"] = now_iso()
    summary["run_report"] = write_run_report(summary, archive_root, edition_id)
    return summary


def _archive_and_describe(
    result: FetchResult,
    archive_root: str | Path,
    edition_id: str,
    kind: str,
    summary: dict,
) -> dict:
    archived = archive_page(result, archive_root, edition_id, kind, fetch_method="static")
    summary["new_payloads"] += int(archived.created)
    summary["bytes_total"] += len(result.body)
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive the AEA/ASSA preliminary program")
    parser.add_argument("--edition", default="aea-2027", choices=sorted(PROGRAM_URLS))
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY)
    parser.add_argument("--workers", type=int, default=DEFAULT_WORKERS)
    args = parser.parse_args(argv)
    summary = collect(args.edition, delay=args.delay, workers=args.workers)
    print(
        f"{summary['status']}: {summary['session_count']} sessions, "
        f"{len(summary['errors'])} errors, {summary['bytes_total']} bytes"
    )
    print(summary["run_report"])
    return 0 if summary["status"] == "captured" else 1


if __name__ == "__main__":
    raise SystemExit(main())

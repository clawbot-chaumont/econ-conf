"""CEPR event page collector (Stage 1) that runs a real browser.

cepr.org answers plain HTTP clients with a Cloudflare JS challenge (HTTP 403), so
the only reproducible way to reach the public event pages is to render them in a
real browser. This collector drives Playwright's Chromium, waits out the challenge,
and archives the rendered DOM exactly like :mod:`collect.program` archives static
pages — bytes plus a run report, no parsing. Extraction happens offline in
:mod:`extract.cepr_paris_html`.

It is owner-authorized, one page per URL, rate-limited and honours robots.txt.

Usage::

    python -m collect.cepr_browser --edition ceprps-2026
"""
from __future__ import annotations

import argparse
import time
from pathlib import Path
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    FetchResult,
    archive_page,
    now_iso,
    write_run_report,
)

USER_AGENT = "econ-conf/0.3 (academic conference tracker; owner-authorized)"

#: The two public pages that together carry the whole Paris 2026 programme.
PAGES: dict[str, tuple[str, ...]] = {
    "ceprps-2026": (
        "https://cepr.org/events/event-series/cepr-paris-symposium/cepr-paris-symposium-2026",
        "https://cepr.org/research-policy-networks-sessions-paris-symposium",
    ),
}

_CHALLENGE_MARKERS = ("Just a moment", "Attention Required", "Enable JavaScript")

#: Delay between consecutive page renders, seconds.
DEFAULT_DELAY = 5.0


def _robots_allows(url: str) -> bool:
    parsed = urlparse(url)
    parser = RobotFileParser()
    try:
        parser.set_url(f"{parsed.scheme}://{parsed.netloc}/robots.txt")
        parser.read()
        return parser.can_fetch(USER_AGENT, url)
    except Exception:  # noqa: BLE001 - unreachable robots treated as allowed
        return True


def render(url: str, timeout_ms: int = 90000, settle_s: float = 4.0) -> FetchResult:
    """Render ``url`` in headless Chromium and return the rendered HTML."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as play:
        browser = play.chromium.launch(
            headless=True, args=["--disable-blink-features=AutomationControlled"]
        )
        context = browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
            ),
            viewport={"width": 1366, "height": 900},
        )
        page = context.new_page()
        response = page.goto(url, wait_until="networkidle", timeout=timeout_ms)
        for _ in range(30):
            if not any(m in page.title() for m in _CHALLENGE_MARKERS):
                break
            time.sleep(3)
        time.sleep(settle_s)
        final_url = page.url
        body = page.content().encode("utf-8")
        status = response.status if response else 200
        browser.close()
    return FetchResult(
        url=url,
        final_url=final_url,
        http_status=status,
        content_type="text/html; charset=UTF-8",
        body=body,
        captured_at=now_iso(),
    )


def collect(
    edition_id: str = "ceprps-2026",
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    skip_robots: bool = False,
    delay: float = DEFAULT_DELAY,
    renderer=None,
) -> dict:
    urls = PAGES[edition_id]
    renderer = renderer or render
    summary: dict = {
        "edition_id": edition_id,
        "short_name": "CEPRPS",
        "family": "static_html",
        "program_url": urls[0],
        "seeds": list(urls),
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
                "HTML rendered in headless Chromium (Playwright) because cepr.org "
                "serves a Cloudflare JS challenge to plain HTTP clients"
            )
        ],
    }
    for index, url in enumerate(urls):
        if index:
            time.sleep(delay)
        host = urlparse(url).netloc
        allowed = skip_robots or _robots_allows(url)
        summary["robots"][host] = allowed
        if not allowed:
            summary["errors"].append({"url": url, "error": "robots disallowed"})
            continue
        try:
            result = renderer(url)
        except Exception as exc:  # noqa: BLE001 - recorded, never hidden
            summary["errors"].append({"url": url, "error": repr(exc)})
            continue
        archived = archive_page(
            result, archive_root, edition_id, "program", fetch_method="rendered"
        )
        summary["pages"].append(
            {
                "url": url,
                "final_url": result.final_url,
                "kind": "program",
                "http_status": result.http_status,
                "content_type": result.content_type,
                "sha256": archived.sha256,
                "byte_size": len(result.body),
                "created": archived.created,
            }
        )
        summary["new_payloads"] += int(archived.created)
        summary["bytes_total"] += len(result.body)
    summary["page_count"] = len(summary["pages"])
    summary["status"] = "captured" if summary["pages"] else "failed"
    summary["finished_at"] = now_iso()
    summary["run_report"] = write_run_report(summary, archive_root, edition_id)
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive CEPR event pages via Chromium")
    parser.add_argument("--edition", default="ceprps-2026", choices=sorted(PAGES))
    parser.add_argument("--ignore-robots", action="store_true")
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY)
    args = parser.parse_args(argv)
    summary = collect(args.edition, skip_robots=args.ignore_robots, delay=args.delay)
    print(f"{summary['status']}: {summary['page_count']} pages, {len(summary['errors'])} errors")
    print(summary["run_report"])
    return 0 if summary["status"] == "captured" else 1


if __name__ == "__main__":
    raise SystemExit(main())

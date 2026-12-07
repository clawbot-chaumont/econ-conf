"""CEBRA Events collection: authenticated, JS-tolerant capture (Stage 1).

CEBRA's public program page links sessions, but ``session-detail`` and
``person-profile`` require an account and sit behind a Cloudflare challenge. This
collector drives a real Chromium through Playwright to log in, walk the paginated
program, and archive every session and participant page. It never parses program
content; field extraction lives in :mod:`extract.cebra`.

Credentials are read from the environment (``CEBRA_USER`` / ``CEBRA_PASS``); they are
never written to the repository or to the raw archive.

Usage::

    CEBRA_USER=... CEBRA_PASS=... python -m collect.cebra --edition cebra-2026
    CEBRA_USER=... CEBRA_PASS=... python -m collect.cebra --edition cebra-2026 --probe
"""
from __future__ import annotations

import argparse
import json
import os
import re
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from urllib.parse import urljoin, urlparse

import yaml

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    FetchResult,
    archive_page,
    now_iso,
    write_run_report,
)

DEFAULT_REGISTRY = Path("registry/conferences.yaml")
DEFAULT_EDITION = "cebra-2026"
LOGIN_PATH = "/user/login"
SESSION_PATH = "/session-detail"
PERSON_PATH = "/person-profile"
DEFAULT_DELAY = 1.2
DEFAULT_BROWSER_ARGS = [
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
]


class CebraLoginError(RuntimeError):
    """Raised when authentication does not reach the logged-in dashboard."""


@dataclass(frozen=True)
class Captured:
    kind: str
    url: str
    http_status: int
    content_type: str
    sha256: str
    storage_path: str
    created: bool


def load_edition(registry_path: Path, edition_id: str) -> dict:
    registry = yaml.safe_load(registry_path.read_text(encoding="utf-8"))
    for series in registry.get("series", []):
        for edition in series.get("editions", []):
            if edition.get("id") == edition_id:
                return edition
    raise SystemExit(f"edition {edition_id!r} not found in {registry_path}")


def _wait_past_challenge(page, timeout_s: int = 45) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if "just a moment" not in page.title().lower():
            return
        page.wait_for_timeout(1500)
    raise CebraLoginError("Cloudflare challenge did not clear")


def _dismiss_cookies(page) -> None:
    for selector in ("#ccc-close", "button:has-text('Accept all')", "#ccc-accept-all"):
        try:
            locator = page.locator(selector)
            if locator.count():
                locator.first.click(timeout=2000)
                page.wait_for_timeout(400)
                return
        except Exception:  # noqa: BLE001, S112 - cookie UI varies between visits
            continue


class CebraSession:
    """A thin, stateful browser wrapper; no content interpretation."""

    def __init__(self, base_url: str, profile_dir: Path, headless: bool = False):
        from playwright.sync_api import sync_playwright

        self.base_url = base_url.rstrip("/")
        self._pw = sync_playwright().start()
        self._ctx = self._pw.chromium.launch_persistent_context(
            str(profile_dir),
            headless=headless,
            args=DEFAULT_BROWSER_ARGS,
            viewport={"width": 1366, "height": 900},
            locale="en-US",
        )
        self.page = self._ctx.pages[0] if self._ctx.pages else self._ctx.new_page()
        self.page.add_init_script(
            "Object.defineProperty(navigator,'webdriver',{get:()=>undefined})"
        )

    def login(self, user: str, password: str) -> None:
        page = self.page
        page.goto(urljoin(self.base_url, LOGIN_PATH), wait_until="domcontentloaded", timeout=60000)
        _wait_past_challenge(page)
        _dismiss_cookies(page)
        if page.locator("#edit-name").count() == 0:
            if "submitter-dashboard" in page.url or page.locator("text=Log Out").count():
                return
            raise CebraLoginError(f"login form not found at {page.url}")
        page.fill("#edit-name", user)
        page.fill("#edit-pass", password)
        page.locator("#edit-pass").press("Enter")
        page.wait_for_load_state("domcontentloaded")
        page.wait_for_timeout(3000)
        _wait_past_challenge(page)
        if "submitter-dashboard" not in page.url and not page.locator("text=Log Out").count():
            raise CebraLoginError(f"login did not succeed (at {page.url})")

    def get(self, url: str) -> tuple[int, str, bytes]:
        response = self.page.goto(url, wait_until="domcontentloaded", timeout=60000)
        _wait_past_challenge(self.page)
        html = self.page.content()
        status = response.status if response else 200
        return status, "text/html; charset=utf-8", html.encode("utf-8")

    def close(self) -> None:
        try:
            self._ctx.close()
        finally:
            self._pw.stop()


def _program_kind(url: str) -> str:
    if SESSION_PATH in url:
        return "session"
    if PERSON_PATH in url:
        return "person"
    if "full-conference-program" in url or "program" in url:
        return "program"
    return "page"


def _capture(
    browser: CebraSession,
    url: str,
    edition_id: str,
    archive_root: Path,
    delay: float,
) -> Captured:
    status, content_type, body = browser.get(url)
    result = FetchResult(
        url=url,
        final_url=browser.page.url,
        http_status=status,
        content_type=content_type,
        body=body,
        captured_at=now_iso(),
    )
    archived = archive_page(
        result,
        archive_root=archive_root,
        edition_id=edition_id,
        kind=_program_kind(url),
        fetch_method="rendered",
    )
    time.sleep(delay)
    return Captured(
        kind=_program_kind(url),
        url=url,
        http_status=status,
        content_type=content_type,
        sha256=archived.sha256,
        storage_path=str(archived.storage_path),
        created=archived.created,
    )


def _discover_program_ids(html: str) -> tuple[set[str], set[tuple[str, str]], int]:
    sids = set(re.findall(r"session-detail\?sid=(\d+)", html))
    people = set(
        re.findall(r"person-profile\?id=(\d+)(?:&amp;|&)e=(\d+)", html)
    )
    page_numbers = [int(n) for n in re.findall(r"[?&]page=(\d+)", html)]
    max_page = max(page_numbers) if page_numbers else 0
    return sids, people, max_page


def _preferred_event(events: set[str]) -> str:
    return "16311" if "16311" in events else min(events)


def _previous_captures(archive_root: Path, edition_id: str) -> dict[str, Captured]:
    """Map source_url -> Captured from the newest fetch run, for resumable crawls."""
    runs = sorted((archive_root / edition_id / "fetch-runs").glob("*.json"))
    if not runs:
        return {}
    try:
        report = json.loads(runs[-1].read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    out: dict[str, Captured] = {}
    for item in report.get("archived", []):
        try:
            out[item["url"]] = Captured(**item)
        except (KeyError, TypeError):
            continue
    return out


def collect(
    edition: dict,
    archive_root: Path,
    profile_dir: Path,
    delay: float = DEFAULT_DELAY,
    headless: bool = False,
    probe: bool = False,
) -> dict:
    program_url = edition["program_url"]
    base_url = "{0.scheme}://{0.netloc}".format(urlparse(program_url))
    edition_id = edition["id"]
    user = os.environ.get("CEBRA_USER")
    password = os.environ.get("CEBRA_PASS")
    if not user or not password:
        raise SystemExit("set CEBRA_USER and CEBRA_PASS in the environment")

    browser = CebraSession(base_url, profile_dir, headless=headless)
    captured: list[Captured] = []
    errors: list[str] = []
    previous = _previous_captures(archive_root, edition_id)
    try:
        browser.login(user, password)
        seen_sids: set[str] = set()
        seen_people: set[tuple[str, str]] = set()
        program_pages: list[str] = []

        first_url = program_url
        first_item = _capture(browser, first_url, edition_id, archive_root, delay)
        captured.append(first_item)
        program_pages.append(first_url)
        first_html = Path(first_item.storage_path).read_text(encoding="utf-8", errors="replace")
        sids, people, last_page = _discover_program_ids(first_html)
        seen_sids.update(sids)
        seen_people.update(people)

        if not probe:
            for page_index in range(1, last_page + 1):
                url = f"{program_url}?page={page_index}"
                try:
                    item = _capture(browser, url, edition_id, archive_root, delay)
                    captured.append(item)
                    html = Path(item.storage_path).read_text(encoding="utf-8", errors="replace")
                except Exception as exc:  # noqa: BLE001 - record and continue
                    errors.append(f"{url}: {exc}")
                    continue
                program_pages.append(url)
                sids, people, _ = _discover_program_ids(html)
                seen_sids.update(sids)
                seen_people.update(people)

        session_urls = [urljoin(base_url, f"{SESSION_PATH}?sid={sid}") for sid in sorted(seen_sids)]
        # One profile per person id: profile URLs only differ by event id (e).
        # Prefer the 2026 annual meeting event (16311), else the smallest event id.
        events_by_pid: dict[str, set[str]] = {}
        for pid, event in seen_people:
            events_by_pid.setdefault(pid, set()).add(event)
        person_urls = [
            urljoin(base_url, f"{PERSON_PATH}?id={pid}&e={_preferred_event(events)}")
            for pid, events in sorted(events_by_pid.items())
        ]
        targets = [("session", u) for u in session_urls] + [("person", u) for u in person_urls]
        if probe:
            targets = targets[:3]
        for _kind, url in targets:
            if url in previous:
                captured.append(previous[url])
                continue
            try:
                captured.append(_capture(browser, url, edition_id, archive_root, delay))
            except Exception as exc:  # noqa: BLE001 - record and continue
                errors.append(f"{url}: {exc}")
    finally:
        browser.close()

    report = {
        "edition_id": edition_id,
        "program_url": program_url,
        "captured_at": now_iso(),
        "program_pages": program_pages if not probe else [],
        "session_count": sum(1 for item in captured if item.kind == "session"),
        "person_count": sum(1 for item in captured if item.kind == "person"),
        "program_count": sum(1 for item in captured if item.kind == "program"),
        "archived": [asdict(item) for item in captured],
        "errors": errors,
    }
    report["report_path"] = write_run_report(report, archive_root=archive_root, edition_id=edition_id)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Collect the CEBRA 2026 program")
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY)
    parser.add_argument("--edition", default=DEFAULT_EDITION)
    parser.add_argument("--archive-root", type=Path, default=DEFAULT_ARCHIVE_ROOT)
    parser.add_argument("--profile-dir", type=Path, default=Path("/tmp/cebra-profile"))
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--probe", action="store_true", help="log in and fetch only a few pages")
    args = parser.parse_args()

    edition = load_edition(args.registry, args.edition)
    report = collect(
        edition,
        archive_root=args.archive_root,
        profile_dir=args.profile_dir,
        delay=args.delay,
        headless=args.headless,
        probe=args.probe,
    )
    summary = {k: v for k, v in report.items() if k != "archived"}
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()

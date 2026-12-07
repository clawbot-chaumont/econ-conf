"""Polite Conftool collection: discover sessions and archive program pages.

This module may use the network. It must never parse paper content: it only
downloads pages, discovers ``form_session`` ids and records immutable artifacts
under ``data/raw/<edition_id>/``. Parsing lives in :mod:`extract.conftool`.

Usage:
    python -m collect.conftool --edition efa-2026 --date 2026-08-20
    python -m collect.conftool --edition efa-2026 --session 570 --date 2026-08-20
    python -m collect.conftool --edition efa-2026 --dates 2026-08-19 2026-08-20 ...
"""
from __future__ import annotations

import argparse
import re
import threading
import time
from datetime import date as date_type
from datetime import timedelta
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from collect.archive import (
    DEFAULT_ARCHIVE_ROOT,
    USER_AGENT,
    ArchivedPage,
    FetchResult,
    archive_page,
    sha256_bytes,
    write_run_report,
)
from collect.archive import (
    now_iso as _now,
)
from collect.registry import DEFAULT_REGISTRY, load_registry

__all__ = [
    "DEFAULT_ARCHIVE_ROOT",
    "USER_AGENT",
    "ArchivedPage",
    "FetchResult",
    "PoliteFetcher",
    "RobotsDisallowed",
    "archive_page",
    "conftool_base_url",
    "crawl",
    "day_url",
    "discover_session_ids",
    "edition_dates",
    "find_registry_edition",
    "parse_robots",
    "session_url",
    "sha256_bytes",
]

DEFAULT_DELAY = 1.5
DEFAULT_TIMEOUT = 30
DEFAULT_RETRIES = 3


def find_registry_edition(
    edition_id: str, registry_path: str | Path = DEFAULT_REGISTRY
) -> dict:
    """Return the registry edition with ``edition_id``.

    The registry is the only source of edition URLs and dates (ADR-017); this
    collector must not fall back to a built-in edition when the flag is missing.
    """
    registry = load_registry(registry_path)
    for series in registry.get("series", []):
        for edition in series.get("editions", []):
            if edition.get("id") == edition_id:
                return edition
    raise SystemExit(f"unknown edition id: {edition_id}")


def edition_dates(edition: dict) -> list[str]:
    """Expand a registry edition's ``dates.start``/``dates.end`` into ISO days."""
    dates = edition.get("dates") or {}
    start = dates.get("start")
    end = dates.get("end") or start
    if not start or not end:
        raise SystemExit(f"{edition.get('id')}: registry has no program dates")
    first = date_type.fromisoformat(str(start))
    last = date_type.fromisoformat(str(end))
    if last < first:
        raise SystemExit(f"{edition.get('id')}: end date precedes start date")
    return [(first + timedelta(days=offset)).isoformat() for offset in range((last - first).days + 1)]


def conftool_base_url(program_url: str) -> str:
    """Strip a ConfTool program URL down to the conference base URL."""
    parsed = urlparse(program_url)
    path = parsed.path
    for tail in ("/index.php", "/sessions.php"):
        path = path.removesuffix(tail)
    return f"{parsed.scheme}://{parsed.netloc}{path.rstrip('/')}"


class RobotsDisallowed(RuntimeError):
    """Raised when robots.txt forbids collection and no explicit override is set."""


def parse_robots(text: str, user_agent: str = USER_AGENT) -> bool:
    """Return True when robots.txt allows collecting ``user_agent`` for ``/``.

    Handles the common ConfTool response ``User-agent: * / Disallow: /`` without
    implementing the full RFC. A specific group mentioning our crawler wins over
    the wildcard group.
    """
    groups: list[tuple[set[str], list[str]]] = []
    agents: set[str] = set()
    rules: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if not line or ":" not in line:
            continue
        key, value = (part.strip() for part in line.split(":", 1))
        key = key.lower()
        if key == "user-agent":
            if rules:
                groups.append((agents, rules))
                agents, rules = set(), []
            agents.add(value.lower())
        elif key in {"allow", "disallow"} and agents:
            if key == "disallow" and value:
                rules.append(value)
            elif key == "allow" and value:
                rules.append("!" + value)
    if agents or rules:
        groups.append((agents, rules))

    our = user_agent.lower()
    wildcard_rules: list[str] | None = None
    specific_rules: list[str] | None = None
    for group_agents, group_rules in groups:
        if any(agent in our or our in agent for agent in group_agents if agent != "*"):
            specific_rules = group_rules
        elif "*" in group_agents and wildcard_rules is None:
            wildcard_rules = group_rules
    rules = specific_rules if specific_rules is not None else (wildcard_rules or [])
    return not any(rule == "/" for rule in rules)


class PoliteFetcher:
    """Sequential HTTP fetcher with backoff, honest identity and robots check."""

    def __init__(
        self,
        delay: float = DEFAULT_DELAY,
        retries: int = DEFAULT_RETRIES,
        timeout: int = DEFAULT_TIMEOUT,
        user_agent: str = USER_AGENT,
        skip_robots: bool = False,
    ) -> None:
        self.delay = delay
        self.retries = retries
        self.timeout = timeout
        self.user_agent = user_agent
        self.skip_robots = skip_robots
        self._last_request: dict[str, float] = {}
        self._throttle_lock = threading.Lock()
        self._robots: dict[str, bool] = {}

    def _throttle(self, origin: str) -> None:
        """Reserve the next request slot for ``origin`` (thread-safe).

        Concurrency hides per-request latency without exceeding one request per
        ``delay`` seconds to any single host: each caller reserves a distinct
        spaced slot and only then sleeps until it is allowed to start.
        """
        with self._throttle_lock:
            now = time.monotonic()
            next_ok = max(now, self._last_request.get(origin, 0.0))
            self._last_request[origin] = next_ok + self.delay
        wait = next_ok - time.monotonic()
        if wait > 0:
            time.sleep(wait)

    def get(self, url: str) -> FetchResult:
        if not self.skip_robots and not self.robots_allows(url):
            raise RobotsDisallowed(url)
        origin = f"{urlparse(url).scheme}://{urlparse(url).netloc}"
        request = Request(
            url,
            headers={
                "User-Agent": self.user_agent,
                "Accept": "text/html,application/xhtml+xml",
            },
        )
        for attempt in range(self.retries):
            self._throttle(origin)
            try:
                with urlopen(request, timeout=self.timeout) as response:
                    body = response.read()
                    return FetchResult(
                        url=url,
                        final_url=response.geturl(),
                        http_status=int(getattr(response, "status", 200)),
                        content_type=response.headers.get("Content-Type", ""),
                        body=body,
                        captured_at=_now(),
                    )
            except HTTPError as exc:
                if exc.code not in {429, 500, 502, 503, 504}:
                    raise
                error: Exception = exc
            except (URLError, TimeoutError, ConnectionError) as exc:
                error = exc
            if attempt == self.retries - 1:
                raise error
            time.sleep(2**attempt)
        raise RuntimeError("unreachable")

    def robots_allows(self, url: str) -> bool:
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if origin not in self._robots:
            robots_url = f"{origin}/robots.txt"
            request = Request(robots_url, headers={"User-Agent": self.user_agent})
            self._throttle(origin)
            try:
                with urlopen(request, timeout=self.timeout) as response:
                    text = response.read().decode("utf-8", errors="replace")
            except HTTPError as exc:
                if exc.code == 404:
                    text = ""
                else:
                    raise
            except (URLError, TimeoutError):
                text = ""
            self._robots[origin] = parse_robots(text, self.user_agent)
        return self._robots[origin]


def discover_session_ids(html: str | bytes) -> list[int]:
    """Return every ``form_session`` id found in a ConfTool day page.

    This is link discovery only: no paper/session content is interpreted here.
    """
    if isinstance(html, bytes):
        html = html.decode("utf-8", errors="replace")
    ids = {int(value) for value in re.findall(r"form_session=(\d+)", html)}
    ids.update(int(value) for value in re.findall(r"id='session_(\d+)'", html))
    return sorted(ids)


def day_url(base_url: str, date: str, mode: str = "list") -> str:
    return (
        f"{base_url}/index.php?page=browseSessions"
        f"&form_date={date}&mode={mode}"
    )


def session_url(base_url: str, date: str, session_id: int, mode: str = "table") -> str:
    return (
        f"{base_url}/index.php?page=browseSessions"
        f"&form_date={date}&form_session={session_id}&mode={mode}"
    )


def crawl(
    fetcher: PoliteFetcher,
    archive_root: str | Path,
    edition_id: str,
    base_url: str,
    dates: list[str],
    session_ids: list[int] | None = None,
    max_sessions: int | None = None,
    day_mode: str = "list",
    session_mode: str = "table",
) -> dict:
    """Archive day pages and session pages. Returns a durable run report."""
    report: dict = {
        "edition_id": edition_id,
        "base_url": base_url,
        "started_at": _now(),
        "finished_at": None,
        "dates": {},
        "errors": [],
    }
    for date in dates:
        url = day_url(base_url, date, day_mode)
        try:
            day_result = fetcher.get(url)
        except Exception as exc:  # noqa: BLE001 - recorded, not hidden
            report["errors"].append({"date": date, "url": url, "error": repr(exc)})
            continue
        archived_day = archive_page(day_result, archive_root, edition_id, "day")
        ids = session_ids if session_ids is not None else discover_session_ids(day_result.body)
        if max_sessions is not None:
            ids = ids[:max_sessions]
        report["dates"][date] = {
            "day_url": url,
            "day_sha256": archived_day.sha256,
            "day_created": archived_day.created,
            "session_ids": ids,
            "sessions": [],
        }
        print(f"{date}: {len(ids)} sessions discovered ({url})", flush=True)
        for session_id in ids:
            target = session_url(base_url, date, session_id, session_mode)
            try:
                result = fetcher.get(target)
                archived = archive_page(result, archive_root, edition_id, "session")
                report["dates"][date]["sessions"].append(
                    {
                        "session_id": session_id,
                        "url": target,
                        "sha256": archived.sha256,
                        "created": archived.created,
                        "http_status": archived.http_status,
                    }
                )
                print(
                    f"  session {session_id}: {archived.sha256[:12]} "
                    f"({'new' if archived.created else 'unchanged'})",
                    flush=True,
                )
            except Exception as exc:  # noqa: BLE001
                report["errors"].append(
                    {"date": date, "session_id": session_id, "url": target, "error": repr(exc)}
                )
                print(f"  session {session_id}: ERROR {exc!r}", flush=True)

    report["finished_at"] = _now()
    report_path = write_run_report(report, archive_root, edition_id)
    report["report_path"] = report_path
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive ConfTool program pages politely")
    parser.add_argument("--edition", required=True, help="registered edition id")
    parser.add_argument(
        "--registry", default=str(DEFAULT_REGISTRY), help="registry YAML path"
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="override the ConfTool base URL (default: registry program_url)",
    )
    parser.add_argument("--date", default=None, help="single conference date, YYYY-MM-DD")
    parser.add_argument("--dates", nargs="+", default=None)
    parser.add_argument("--session", nargs="+", type=int, default=None)
    parser.add_argument("--max-sessions", type=int, default=None)
    parser.add_argument("--archive-root", default=str(DEFAULT_ARCHIVE_ROOT))
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY)
    parser.add_argument("--day-mode", default="list")
    parser.add_argument("--session-mode", default="table")
    parser.add_argument(
        "--ignore-robots",
        action="store_true",
        help="proceed despite robots.txt (requires explicit owner permission)",
    )
    args = parser.parse_args(argv)

    if args.session and not (args.date or args.dates):
        parser.error("--session requires --date or --dates")
    edition = find_registry_edition(args.edition, args.registry)
    base_url = args.base_url or conftool_base_url(edition.get("program_url") or "")
    if not base_url:
        parser.error(f"{args.edition}: registry has no ConfTool program_url")
    dates = [args.date] if args.date else (args.dates or edition_dates(edition))
    if args.session and len(dates) != 1:
        parser.error("--session requires exactly one date")
    fetcher = PoliteFetcher(delay=args.delay, skip_robots=args.ignore_robots)
    if args.ignore_robots:
        print("WARNING: robots.txt override enabled by explicit owner permission")
    report = crawl(
        fetcher=fetcher,
        archive_root=args.archive_root,
        edition_id=args.edition,
        base_url=base_url,
        dates=dates,
        session_ids=args.session,
        max_sessions=args.max_sessions,
        day_mode=args.day_mode,
        session_mode=args.session_mode,
    )
    sessions = sum(len(day["sessions"]) for day in report["dates"].values())
    print(f"\narchived {sessions} session pages, {len(report['errors'])} errors")
    print(f"report: {report['report_path']}")
    return 0 if not report["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())




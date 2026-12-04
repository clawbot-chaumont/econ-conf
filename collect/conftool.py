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
import hashlib
import json
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

USER_AGENT = "econ-conf/0.3 (academic conference tracker; owner-authorized)"
DEFAULT_DELAY = 1.5
DEFAULT_TIMEOUT = 30
DEFAULT_RETRIES = 3
DEFAULT_ARCHIVE_ROOT = Path("data/raw")

EFA = {
    "edition_id": "efa-2026",
    "base_url": "https://www.conftool.com/efa2026",
    "dates": ["2026-08-19", "2026-08-20", "2026-08-21", "2026-08-22"],
}


class RobotsDisallowed(RuntimeError):
    """Raised when robots.txt forbids collection and no explicit override is set."""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


@dataclass(frozen=True)
class FetchResult:
    url: str
    final_url: str
    http_status: int
    content_type: str
    body: bytes
    captured_at: str


@dataclass(frozen=True)
class ArchivedPage:
    sha256: str
    storage_path: Path
    meta_path: Path
    source_url: str
    http_status: int
    content_type: str
    captured_at: str
    created: bool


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
        self._last_request = 0.0
        self._robots: dict[str, bool] = {}

    def _throttle(self) -> None:
        remaining = self.delay - (time.monotonic() - self._last_request)
        if remaining > 0:
            time.sleep(remaining)
        self._last_request = time.monotonic()

    def get(self, url: str) -> FetchResult:
        if not self.skip_robots and not self.robots_allows(url):
            raise RobotsDisallowed(url)
        request = Request(
            url,
            headers={
                "User-Agent": self.user_agent,
                "Accept": "text/html,application/xhtml+xml",
            },
        )
        for attempt in range(self.retries):
            self._throttle()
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
            self._throttle()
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


def archive_page(
    result: FetchResult,
    archive_root: str | Path = DEFAULT_ARCHIVE_ROOT,
    edition_id: str = EFA["edition_id"],
    kind: str = "page",
) -> ArchivedPage:
    """Store downloaded bytes under a content-addressed immutable path."""
    root = Path(archive_root)
    directory = root / edition_id
    directory.mkdir(parents=True, exist_ok=True)
    digest = sha256_bytes(result.body)
    is_html = "html" in result.content_type.lower() or result.body.lstrip().startswith(
        (b"<", b"<!doctype")
    )
    suffix = ".html" if is_html else ".bin"
    storage_path = directory / f"{digest}{suffix}"
    meta_path = directory / f"{digest}.meta.json"
    created = False
    if not storage_path.exists():
        with storage_path.open("xb") as stream:
            stream.write(result.body)
        created = True
    if not meta_path.exists():
        metadata = {
            "artifact_id": f"raw_{digest[:20]}",
            "edition_id": edition_id,
            "kind": kind,
            "source_url": result.url,
            "final_url": result.final_url,
            "captured_at": result.captured_at,
            "http_status": result.http_status,
            "content_type": result.content_type,
            "sha256": digest,
            "byte_size": len(result.body),
            "storage_path": str(storage_path),
            "fetched_by": USER_AGENT,
        }
        with meta_path.open("x", encoding="utf-8") as stream:
            json.dump(metadata, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
    metadata = json.loads(meta_path.read_text(encoding="utf-8"))
    return ArchivedPage(
        sha256=digest,
        storage_path=storage_path,
        meta_path=meta_path,
        source_url=metadata["source_url"],
        http_status=metadata["http_status"],
        content_type=metadata["content_type"],
        captured_at=metadata["captured_at"],
        created=created,
    )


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
    runs_dir = Path(archive_root) / edition_id / "fetch-runs"
    runs_dir.mkdir(parents=True, exist_ok=True)
    run_id = datetime.now(UTC).strftime("%Y-%m-%dT%H%M%S.%fZ")
    report_path = runs_dir / f"{run_id}.json"
    with report_path.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, ensure_ascii=False)
        stream.write("\n")
    report["report_path"] = str(report_path)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive ConfTool program pages politely")
    parser.add_argument("--edition", default=EFA["edition_id"])
    parser.add_argument("--base-url", default=EFA["base_url"])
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
    dates = [args.date] if args.date else (args.dates or EFA["dates"])
    if args.session and len(dates) != 1:
        parser.error("--session requires exactly one date")
    fetcher = PoliteFetcher(delay=args.delay, skip_robots=args.ignore_robots)
    if args.ignore_robots:
        print("WARNING: robots.txt override enabled by explicit owner permission")
    report = crawl(
        fetcher=fetcher,
        archive_root=args.archive_root,
        edition_id=args.edition,
        base_url=args.base_url,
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




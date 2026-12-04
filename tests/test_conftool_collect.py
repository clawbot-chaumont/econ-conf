"""ConfTool collector: robots parsing, discovery, immutable archive, crawl report."""
from __future__ import annotations

import json
from pathlib import Path

from collect.conftool import (
    FetchResult,
    archive_page,
    crawl,
    day_url,
    discover_session_ids,
    parse_robots,
    session_url,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "conftool"
SESSION_HTML = (FIXTURES / "efa2026_session570.html").read_bytes()
DAY_HTML = b"""
<html><body>
<a href='https://www.conftool.com/efa2026/index.php?page=browseSessions&form_date=2026-08-20&form_session=570&mode=list'>Session 570</a>
<a href='https://www.conftool.com/efa2026/index.php?page=browseSessions&form_date=2026-08-20&form_session=571&mode=list'>Session 571</a>
<a href='https://www.conftool.com/efa2026/index.php?page=browseSessions&form_date=2026-08-20&form_session=570&mode=table'>Session 570</a>
</body></html>
"""


class FakeFetcher:
    def __init__(self, day: bytes = DAY_HTML, session: bytes = SESSION_HTML):
        self.day = day
        self.session = session
        self.calls: list[str] = []

    def get(self, url: str) -> FetchResult:
        self.calls.append(url)
        body = self.day if "form_session=" not in url else self.session
        return FetchResult(
            url=url,
            final_url=url,
            http_status=200,
            content_type="text/html; charset=utf-8",
            body=body,
            captured_at="2026-12-04T12:00:00+00:00",
        )


def test_parse_robots_disallow_all():
    assert parse_robots("User-agent: *\nDisallow: /\n") is False


def test_parse_robots_allow_and_specific_agent():
    assert parse_robots("User-agent: *\nDisallow:\n") is True
    assert parse_robots("User-agent: *\nDisallow: /\n\nUser-agent: econ-conf\nAllow: /") is True
    assert parse_robots("User-agent: econ-conf\nDisallow: /\n") is False


def test_discover_session_ids_deduplicates_and_sorts():
    assert discover_session_ids(DAY_HTML) == [570, 571]
    assert discover_session_ids("<div id='session_42'></div>") == [42]


def test_urls_are_stable():
    assert day_url("https://example.test/conf", "2026-08-20") == (
        "https://example.test/conf/index.php?page=browseSessions"
        "&form_date=2026-08-20&mode=list"
    )
    assert session_url("https://example.test/conf", "2026-08-20", 570) == (
        "https://example.test/conf/index.php?page=browseSessions"
        "&form_date=2026-08-20&form_session=570&mode=table"
    )


def test_archive_is_content_addressed_and_immutable(tmp_path):
    fetcher = FakeFetcher()
    result = fetcher.get(session_url("https://example.test/conf", "2026-08-20", 570))
    first = archive_page(result, tmp_path, "efa-2026", "session")
    second = archive_page(result, tmp_path, "efa-2026", "session")

    assert first.created is True
    assert second.created is False
    assert first.sha256 == second.sha256
    assert first.storage_path.read_bytes() == SESSION_HTML
    assert len(list((tmp_path / "efa-2026").glob("*.html"))) == 1
    assert len(list((tmp_path / "efa-2026").glob("*.meta.json"))) == 1
    metadata = json.loads(first.meta_path.read_text(encoding="utf-8"))
    assert metadata["sha256"] == first.sha256
    assert metadata["kind"] == "session"
    assert metadata["http_status"] == 200


def test_changed_content_creates_a_new_artifact(tmp_path):
    fetcher = FakeFetcher()
    first = archive_page(fetcher.get("https://example.test/a"), tmp_path, "efa-2026")
    changed = FetchResult(
        url="https://example.test/a",
        final_url="https://example.test/a",
        http_status=200,
        content_type="text/html",
        body=b"<html>changed</html>",
        captured_at="2026-12-04T12:00:00+00:00",
    )
    second = archive_page(changed, tmp_path, "efa-2026")
    assert first.sha256 != second.sha256
    assert first.storage_path.exists()
    assert second.storage_path.exists()


def test_crawl_archives_day_and_sessions_and_writes_report(tmp_path):
    fetcher = FakeFetcher()
    report = crawl(
        fetcher=fetcher,
        archive_root=tmp_path,
        edition_id="efa-2026",
        base_url="https://example.test/conf",
        dates=["2026-08-20"],
    )
    assert len(report["dates"]["2026-08-20"]["session_ids"]) == 2
    assert len(report["dates"]["2026-08-20"]["sessions"]) == 2
    assert report["errors"] == []
    assert Path(report["report_path"]).is_file()
    # Two session pages are identical bytes, so content addressing stores one payload.
    payloads = list((tmp_path / "efa-2026").glob("*.html"))
    assert len(payloads) == 2  # day + one session
    assert json.loads(Path(report["report_path"]).read_text())["dates"]["2026-08-20"][
        "day_sha256"
    ]


def test_second_crawl_reuses_existing_artifacts(tmp_path):
    fetcher = FakeFetcher()
    first = crawl(
        fetcher, tmp_path, "efa-2026", "https://example.test/conf", ["2026-08-20"]
    )
    second = crawl(
        fetcher, tmp_path, "efa-2026", "https://example.test/conf", ["2026-08-20"]
    )
    assert all(
        not session["created"]
        for session in second["dates"]["2026-08-20"]["sessions"]
    )
    assert first["dates"]["2026-08-20"]["day_sha256"] == second["dates"]["2026-08-20"][
        "day_sha256"
    ]

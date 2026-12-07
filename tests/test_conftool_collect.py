"""ConfTool collector: robots parsing, discovery, immutable archive, crawl report."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from collect import conftool
from collect.conftool import (
    FetchResult,
    archive_page,
    conftool_base_url,
    crawl,
    day_url,
    discover_session_ids,
    edition_dates,
    find_registry_edition,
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


def test_collector_resolves_edition_urls_and_dates_from_the_registry():
    edition = find_registry_edition("efa-2026")
    assert conftool_base_url(edition["program_url"]) == "https://www.conftool.com/efa2026"
    assert edition_dates(edition) == ["2026-08-24", "2026-08-25", "2026-08-26"]

    indexed = find_registry_edition("ifabs-2026")
    assert conftool_base_url(indexed["program_url"]) == (
        "https://www.conftool.com/ifabs2026-london"
    )


def test_collector_rejects_unknown_edition_and_missing_flag():
    with pytest.raises(SystemExit, match="unknown edition id"):
        find_registry_edition("does-not-exist-2026")
    with pytest.raises(SystemExit):
        conftool.main([])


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


class _Response:
    def __init__(self, body=b"ok", status=200, url="https://x.test/page", headers=None):
        self._body = body
        self.status = status
        self._url = url
        self.headers = headers or {"Content-Type": "text/html"}

    def read(self):
        return self._body

    def geturl(self):
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_polite_fetcher_get_success(monkeypatch):
    calls = []

    def fake_urlopen(request, timeout):
        calls.append(request.full_url)
        return _Response(body=b"hello", url=request.full_url)

    monkeypatch.setattr(conftool, "urlopen", fake_urlopen)
    monkeypatch.setattr(conftool.time, "sleep", lambda s: None)
    fetcher = conftool.PoliteFetcher(delay=0, retries=1, skip_robots=True)
    result = fetcher.get("https://x.test/page")
    assert result.body == b"hello"
    assert result.final_url == "https://x.test/page"
    assert result.http_status == 200
    assert calls == ["https://x.test/page"]


def test_polite_fetcher_robots_disallowed():
    fetcher = conftool.PoliteFetcher(delay=0, retries=1)
    fetcher._robots["https://x.test"] = False
    with pytest.raises(conftool.RobotsDisallowed):
        fetcher.get("https://x.test/page")


def test_polite_fetcher_robots_caching_and_404(monkeypatch):
    bodies = {"/robots.txt": b"User-agent: *\nDisallow: /\n"}

    def fake_urlopen(request, timeout):
        path = request.full_url.split("x.test", 1)[1]
        return _Response(body=bodies[path], url=request.full_url)

    monkeypatch.setattr(conftool, "urlopen", fake_urlopen)
    monkeypatch.setattr(conftool.time, "sleep", lambda s: None)
    fetcher = conftool.PoliteFetcher(delay=0, retries=1)
    assert fetcher.robots_allows("https://x.test/page") is False
    assert fetcher.robots_allows("https://x.test/other") is False
    assert fetcher._robots == {"https://x.test": False}

    def missing(request, timeout):
        raise conftool.HTTPError(request.full_url, 404, "not found", {}, None)

    monkeypatch.setattr(conftool, "urlopen", missing)
    other = conftool.PoliteFetcher(delay=0, retries=1)
    assert other.robots_allows("https://y.test/page") is True


def test_polite_fetcher_retries_transient_errors(monkeypatch):
    attempts = {"n": 0}

    def flaky(request, timeout):
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise conftool.HTTPError(request.full_url, 503, "busy", {}, None)
        return _Response(url=request.full_url)

    monkeypatch.setattr(conftool, "urlopen", flaky)
    monkeypatch.setattr(conftool.time, "sleep", lambda s: None)
    fetcher = conftool.PoliteFetcher(delay=0, retries=2, skip_robots=True)
    assert fetcher.get("https://x.test/page").http_status == 200
    assert attempts["n"] == 2


def test_polite_fetcher_does_not_retry_client_errors(monkeypatch):
    def missing(request, timeout):
        raise conftool.HTTPError(request.full_url, 404, "missing", {}, None)

    monkeypatch.setattr(conftool, "urlopen", missing)
    fetcher = conftool.PoliteFetcher(delay=0, retries=3, skip_robots=True)
    with pytest.raises(conftool.HTTPError):
        fetcher.get("https://x.test/page")


def test_crawl_records_day_failure_and_writes_report(tmp_path):
    class FailingFetcher:
        def get(self, url):
            raise RuntimeError("down")

    report = crawl(
        FailingFetcher(), tmp_path, "efa-2026", "https://x.test/conf", ["2026-08-24"]
    )
    assert report["dates"] == {}
    assert report["errors"][0]["error"].startswith("RuntimeError")
    assert Path(report["report_path"]).is_file()


def test_crawl_records_session_failure_and_continues(tmp_path):
    day = b"<a href='?form_session=1'></a><a href='?form_session=2'></a>"

    class Fetcher:
        def get(self, url):
            if "form_session=" in url:
                if "form_session=1" in url:
                    raise RuntimeError("session down")
                return FetchResult(url, url, 200, "text/html", b"<html>s2</html>",
                                   "2026-12-05T00:00:00+00:00")
            return FetchResult(url, url, 200, "text/html", day,
                               "2026-12-05T00:00:00+00:00")

    report = crawl(Fetcher(), tmp_path, "efa-2026", "https://x.test/conf",
                   ["2026-08-24"])
    assert len(report["dates"]["2026-08-24"]["sessions"]) == 1
    assert report["errors"][0]["session_id"] == 1


def test_main_resolves_registry_and_reports(monkeypatch, capsys, tmp_path):
    captured = {}

    def fake_crawl(**kwargs):
        captured.update(kwargs)
        return {"dates": {"2026-08-24": {"sessions": [1, 2]}}, "errors": [],
                "report_path": str(tmp_path / "report.json")}

    monkeypatch.setattr(conftool, "crawl", fake_crawl)
    monkeypatch.setattr(conftool.PoliteFetcher, "__init__",
                        lambda self, **kwargs: None)
    code = conftool.main(["--edition", "efa-2026"])
    assert code == 0
    assert captured["base_url"] == "https://www.conftool.com/efa2026"
    assert captured["dates"] == ["2026-08-24", "2026-08-25", "2026-08-26"]
    assert "archived 2 session pages" in capsys.readouterr().out

    assert conftool.main(
        ["--edition", "efa-2026", "--base-url", "https://override.test",
         "--date", "2026-08-20"]
    ) == 0
    assert captured["base_url"] == "https://override.test"
    assert captured["dates"] == ["2026-08-20"]


def test_main_errors_on_missing_session_date_and_exit_status(monkeypatch, tmp_path):
    with pytest.raises(SystemExit):
        conftool.main(["--edition", "efa-2026", "--session", "1"])
    with pytest.raises(SystemExit):
        conftool.main([])

    monkeypatch.setattr(
        conftool,
        "crawl",
        lambda **k: {"dates": {}, "errors": [{"error": "x"}],
                     "report_path": str(tmp_path / "r.json")},
    )
    monkeypatch.setattr(conftool.PoliteFetcher, "__init__", lambda self, **k: None)
    assert conftool.main(["--edition", "efa-2026"]) == 1

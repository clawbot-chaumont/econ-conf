"""Sciencesconf contribution collector: link discovery and offline-safe plumbing."""
from __future__ import annotations

import json
from pathlib import Path

from collect import sciencesconf as col
from extract import sciencesconf as sc

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "sciencesconf"
DETAILS = (FIXTURES / "gdre-2026_details.html").read_text(encoding="utf-8")


def test_event_ids_found_in_order():
    ids = col.event_ids(DETAILS)
    assert ids[0] == "265387"
    assert "265397" in ids
    assert len(ids) == len(set(ids))


def test_contribution_url_uses_host():
    url = col.contribution_url(
        "https://gdre-2026.sciencesconf.org/program/details", "265397"
    )
    assert url == "https://gdre-2026.sciencesconf.org/program/contribution/265397"


class _FakeFetcher:
    """Returns the archived program page for the program URL; empty for others."""

    def __init__(self, program_body: bytes):
        self.program_body = program_body

    def robots_allows(self, url: str) -> bool:
        return True

    def get(self, url: str):
        from collect.archive import FetchResult

        body = self.program_body if url.endswith("/program/details") else b"<html></html>"
        return FetchResult(
            url=url,
            final_url=url,
            http_status=200,
            content_type="text/html",
            body=body,
            captured_at="2026-12-05T00:00:00+00:00",
        )


def test_collect_records_pages_and_reports_empty(tmp_path):
    fetcher = _FakeFetcher(DETAILS.encode())
    summary = col.collect(
        "https://gdre-2026.sciencesconf.org/program/details",
        archive_root=tmp_path,
        edition_id="gdre-2026",
        fetcher=fetcher,
    )
    assert summary["status"] in {"empty", "thin"}
    assert summary["page_count"] >= 1
    report = json.loads(Path(summary["run_report"]).read_text(encoding="utf-8"))
    assert report["family"] == "sciencesconf"
    assert any("author lists" in note for note in report["notes"])


def test_extractor_and_collector_share_the_detail_fixture():
    sessions = sc.parse_details(DETAILS)
    assert sessions


def test_event_ids_deduplicates_both_patterns():
    html = "<div id='evt1'></div><div id='evt1'></div><a href='sess_2'>s</a>"
    assert col.event_ids(html) == ["1", "2"]


class _ErrorFetcher:
    def __init__(self, error):
        self.error = error

    def robots_allows(self, url):
        raise OSError("no robots")

    def get(self, url):
        raise self.error


def test_program_fetch_failure_is_recorded(tmp_path):
    summary = col.collect(
        "https://x.test/program/details",
        archive_root=tmp_path,
        edition_id="gdre-2026",
        fetcher=_ErrorFetcher(RuntimeError("boom")),
    )
    assert summary["status"] == "failed"
    assert summary["errors"][0]["error"].startswith("RuntimeError")
    assert Path(summary["run_report"]).is_file()
    assert summary["robots"] == {}


class _ContributionFetcher:
    def __init__(self, program_body: bytes, page_body: bytes):
        self.program_body = program_body
        self.page_body = page_body
        self.calls = 0

    def robots_allows(self, url):
        return True

    def get(self, url):
        from collect.archive import FetchResult
        from collect.conftool import RobotsDisallowed

        self.calls += 1
        if url.endswith("/program/details"):
            body = self.program_body
        else:
            if self.calls == 2:
                raise RobotsDisallowed(url)
            if self.calls == 3:
                raise RuntimeError("page error")
            body = self.page_body
        return FetchResult(
            url=url,
            final_url=url,
            http_status=200,
            content_type="text/html",
            body=body,
            captured_at="2026-12-05T00:00:00+00:00",
        )


def test_contribution_errors_and_useful_pages(tmp_path):
    program = b"<a href='sess_1'>1</a><a href='sess_2'>2</a><a href='sess_3'>3</a>"
    page = b"<html>Author list " + b"x" * 2100 + b"</html>"
    summary = col.collect(
        "https://gdre.test/program/details",
        archive_root=tmp_path,
        edition_id="gdre-2026",
        fetcher=_ContributionFetcher(program, page),
    )
    errors = [error["error"] for error in summary["errors"]]
    assert "robots disallowed" in errors
    assert any(error.startswith("RuntimeError") for error in errors)
    assert summary["status"] == "captured"
    assert summary["page_count"] == 2
    assert summary["robots"] == {"gdre.test": True}


def test_robots_helper_returns_none_on_error():
    class Boom:
        def robots_allows(self, url):
            raise RuntimeError("x")

    assert col._robots(None, "https://x") is None  # fetcher None -> AttributeError
    assert col._robots(Boom(), "https://x") is None


def test_main_variants(monkeypatch, capsys):
    class FakeFetcher:
        def __init__(self, *a, **k):
            pass

    monkeypatch.setattr(col, "PoliteFetcher", FakeFetcher)
    for status, expected in (("captured", 0), ("empty", 0), ("failed", 1)):
        monkeypatch.setattr(
            col,
            "collect",
            lambda *a, _status=status, **k: {
                "status": _status,
                "page_count": 0,
                "errors": [],
                "run_report": "r",
            },
        )
        assert col.main(["--edition", "gdre-2026"]) == expected
    assert "user agent:" in capsys.readouterr().out

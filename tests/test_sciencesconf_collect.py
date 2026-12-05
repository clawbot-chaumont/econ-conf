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

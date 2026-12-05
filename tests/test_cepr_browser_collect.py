"""CEPR Paris browser collector: offline-safe archive plumbing (no real browser)."""
from __future__ import annotations

from pathlib import Path

from collect import cepr_browser as col
from collect.archive import FetchResult


def _fake_renderer(url: str) -> FetchResult:
    return FetchResult(
        url=url,
        final_url=url,
        http_status=200,
        content_type="text/html; charset=UTF-8",
        body=f"<html><body>{url}</body></html>".encode(),
        captured_at="2026-12-05T00:00:00+00:00",
    )


def test_pages_declare_both_public_urls():
    urls = col.PAGES["ceprps-2026"]
    assert len(urls) == 2
    assert urls[0].endswith("/cepr-paris-symposium-2026")
    assert urls[1].endswith("/research-policy-networks-sessions-paris-symposium")


def test_collect_archives_every_page_and_writes_run_report(tmp_path):
    summary = col.collect(
        "ceprps-2026",
        archive_root=tmp_path,
        skip_robots=True,
        delay=0.0,
        renderer=_fake_renderer,
    )
    assert summary["status"] == "captured"
    assert summary["page_count"] == 2
    assert summary["new_payloads"] == 2
    assert not summary["errors"]
    assert summary["family"] == "static_html"

    raw = tmp_path / "ceprps-2026"
    assert len(list(raw.glob("*.html"))) == 2
    assert len(list(raw.glob("*.meta.json"))) == 2
    runs = list((raw / "fetch-runs").glob("*.json"))
    assert len(runs) == 1
    assert Path(summary["run_report"]) == runs[0]


def test_collect_is_append_only_on_rerun(tmp_path):
    first = col.collect(
        "ceprps-2026", archive_root=tmp_path, skip_robots=True,
        delay=0.0, renderer=_fake_renderer,
    )
    second = col.collect(
        "ceprps-2026", archive_root=tmp_path, skip_robots=True,
        delay=0.0, renderer=_fake_renderer,
    )
    assert first["new_payloads"] == 2
    assert second["new_payloads"] == 0
    assert len(list((tmp_path / "ceprps-2026").glob("*.html"))) == 2


def test_collect_records_render_error(tmp_path):
    def boom(url: str) -> FetchResult:
        raise RuntimeError("challenge not cleared")

    summary = col.collect(
        "ceprps-2026", archive_root=tmp_path, skip_robots=True,
        delay=0.0, renderer=boom,
    )
    assert summary["status"] == "failed"
    assert summary["page_count"] == 0
    assert len(summary["errors"]) == 2

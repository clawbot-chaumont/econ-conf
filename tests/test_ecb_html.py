"""ECB conference web pages extractor (ECBARC 2026 + ECB/IMF MPRC 2026)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from extract import ecb_html

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"


def _run(edition: str, raw_name: str, tmp_path: Path) -> dict:
    published = tmp_path / "published" / "data.json"
    summary = ecb_html.run(
        edition, RAW / raw_name, tmp_path / "out", published
    )
    data = json.loads(published.read_text(encoding="utf-8"))
    return summary, data


@pytest.mark.skipif(
    not any((RAW / "ecbarc2026").glob("*.html")), reason="ECBARC source not archived"
)
def test_ecbarc_sessions_and_coverage(tmp_path):
    summary, data = _run("ecbarc-2026", "ecbarc2026", tmp_path)
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 5
    assert summary["papers"] == 8
    assert summary["affiliation_coverage"] == pytest.approx(1.0)
    assert data["conference"]["short_name"] == "ECBARC"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.ecb_html"
    every_paper = [p for s in data["sessions"] for p in s["papers"]]
    assert len(every_paper) == 8
    assert all(p["presenter"] for p in every_paper)


@pytest.mark.skipif(
    not any((RAW / "mprc2026").glob("*.html")), reason="MPRC source not archived"
)
def test_mprc_sessions_and_coverage(tmp_path):
    summary, data = _run("mprc-2026", "mprc2026", tmp_path)
    assert summary["validation_errors"] == 0
    assert summary["sessions"] == 6
    assert summary["papers"] == 17
    assert summary["affiliation_coverage"] == pytest.approx(1.0)
    assert data["conference"]["short_name"] == "MPRC"
    assert data["scrape_metadata"]["pipeline"]["extractor"] == "extract.ecb_html"
    every_paper = [p for s in data["sessions"] for p in s["papers"]]
    assert all(p["presenter"] for p in every_paper)

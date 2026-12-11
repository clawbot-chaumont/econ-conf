"""Migration 0047: get_conference_wrapped returns the Share Card payload.

The offline suite has no PostgreSQL, so this checks the deployed contract
structurally (function exists with the expected signature, grants and return
keys) and covers the derived-field rules the web card depends on (year-suffixed
title, size tier bands, short URL) with a small reference implementation that
mirrors the SQL.
"""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "0047_conference_wrapped.sql"


@pytest.fixture(scope="module")
def sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_migration_defines_function_with_expected_signature(sql: str):
    assert "CREATE OR REPLACE FUNCTION get_conference_wrapped(p_series text, p_year int)" in sql
    assert "RETURNS jsonb" in sql
    assert "STABLE" in sql


def test_migration_grants_and_reloads(sql: str):
    assert "GRANT EXECUTE ON FUNCTION get_conference_wrapped(text, int) TO anon, authenticated;" in sql
    assert "REVOKE ALL ON FUNCTION get_conference_wrapped(text, int) FROM PUBLIC;" in sql
    assert "NOTIFY pgrst, 'reload schema';" in sql


@pytest.mark.parametrize(
    "key",
    [
        "'meta'",
        "'summary'",
        "'top_institutions'",
        "'top_topics'",
        "'series'",
        "'year'",
        "'title'",
        "'host'",
        "'city_country'",
        "'date_label'",
        "'short_url'",
        "'paper_count'",
        "'size_tier'",
        "'country_count'",
        "'top3_country_share_pct'",
        "'institution_count'",
        "'name'",
        "'iso2'",
        "'papers'",
        "'share_pct'",
        "'jel_code'",
    ],
)
def test_payload_contains_key(sql: str, key: str):
    assert key in sql, f"expected payload key {key} in migration"


def test_url_fragment_and_whitelist(sql: str):
    assert "'econwip.eu/conferences/'" in sql
    # ISO country whitelist for flags must cover the ROR country names we serve.
    for iso in ("'France','FR'", "'Switzerland','CH'", "'United States','US'"):
        assert iso in sql


###############################################################################
# Reference implementation of the derived fields (kept in lockstep with the SQL)
###############################################################################

TERRACOTTA_TIERS = (
    (1, 24, "Small (under 25)"),
    (25, 79, "Medium (25–79)"),
    (80, 199, "Large (80–199)"),
    (200, float("inf"), "Flagship (200+)"),
)


def size_tier(papers: int) -> str | None:
    if papers <= 0:
        return None
    for low, high, label in TERRACOTTA_TIERS:
        if low <= papers <= high:
            return label
    return None


def wrapped_title(series_name: str, year: int) -> str:
    if str(year) in series_name:
        return series_name
    return f"{series_name} {year}"


def short_url(series: str, year: int) -> str:
    return f"econwip.eu/conferences/{series}/{year}"


def date_label(start: str | None, end: str | None) -> str | None:
    # Bare YYYY-MM-DD inputs, matching to_char('DD Mon YYYY').
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    def fmt(value: str) -> str:
        year, month, day = value[:10].split("-")
        return f"{int(day):02d} {months[int(month) - 1]} {year}"

    if not start:
        return None
    if not end or end[:10] == start[:10]:
        return fmt(start)
    return f"{fmt(start)[:6]} – {fmt(end)}"


def level2_name(description: str, level2: str) -> str:
    for segment in description.split(", "):
        segment = segment.strip()
        code, _, _rest = segment.partition(".")
        if code == level2:
            return segment[len(level2) + 1 :].strip(" .")
    return level2


def test_size_tier_bands():
    assert size_tier(0) is None
    assert size_tier(1) == "Small (under 25)"
    assert size_tier(24) == "Small (under 25)"
    assert size_tier(25) == "Medium (25–79)"
    assert size_tier(78) == "Medium (25–79)"
    assert size_tier(79) == "Medium (25–79)"
    assert size_tier(80) == "Large (80–199)"
    assert size_tier(199) == "Large (80–199)"
    assert size_tier(200) == "Flagship (200+)"


def test_title_appends_year_once():
    assert wrapped_title("Paris December Finance Meeting (EUROFIDAI-ESSEC)", 2026) == (
        "Paris December Finance Meeting (EUROFIDAI-ESSEC) 2026"
    )
    assert wrapped_title("AEA 2026 Annual Meeting", 2026) == "AEA 2026 Annual Meeting"


def test_short_url_and_date_label():
    assert short_url("pdfm", 2026) == "econwip.eu/conferences/pdfm/2026"
    assert date_label("2026-12-17", "2026-12-17") == "17 Dec 2026"
    assert date_label(None, "2026-12-17") is None
    assert date_label("2026-12-17", None) == "17 Dec 2026"
    assert date_label("2026-01-30", "2026-06-02") == "30 Jan – 02 Jun 2026"
    assert date_label("2026-05-20", "2026-05-21") == "20 May – 21 May 2026"


def test_level2_name_parsing():
    desc = "G. Financial Economics, G1. General Financial Markets, G11. Portfolio Choice"
    assert level2_name(desc, "G1") == "General Financial Markets"
    assert level2_name(desc, "G") == "Financial Economics"
    # Missing description falls back to the code itself.
    assert level2_name("", "M1") == "M1"

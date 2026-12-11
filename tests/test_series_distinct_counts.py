"""Migration 0048: get_series_distinct_counts returns the de-duplicated series totals.

The offline suite has no PostgreSQL, so this checks the deployed contract
structurally: the function exists with the expected signature, grants and reload,
counts DISTINCT over the right tables with the same ROR/country/JEL filters as
`mv_conference_openness`, and exposes exactly the three keys the web strip reads.
"""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "0048_series_distinct_counts.sql"


@pytest.fixture(scope="module")
def sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_migration_defines_function_with_expected_signature(sql: str):
    assert "CREATE OR REPLACE FUNCTION get_series_distinct_counts(p_series_id text)" in sql
    assert "RETURNS jsonb" in sql
    assert "STABLE" in sql
    assert "SECURITY INVOKER" in sql


def test_migration_grants_and_reloads(sql: str):
    assert "REVOKE ALL ON FUNCTION get_series_distinct_counts(text) FROM PUBLIC;" in sql
    assert "GRANT EXECUTE ON FUNCTION get_series_distinct_counts(text) TO anon, authenticated;" in sql
    assert "NOTIFY pgrst, 'reload schema';" in sql


@pytest.mark.parametrize("key", ["'institutions'", "'countries'", "'jel'"])
def test_migration_exposes_expected_keys(sql: str, key: str):
    assert key in sql


def test_institutions_are_distinct_and_ror_matched(sql: str):
    assert "COUNT(DISTINCT pi.institution_id)" in sql
    assert "i.ror_id IS NOT NULL" in sql


def test_countries_are_distinct_ror_matched_and_non_null(sql: str):
    assert "COUNT(DISTINCT i.country)" in sql
    assert "i.country IS NOT NULL" in sql


def test_jel_is_distinct_level2(sql: str):
    assert "COUNT(DISTINCT f.jel_level2)" in sql
    assert "f.jel_level2 IS NOT NULL" in sql


def test_filters_by_series(sql: str):
    assert sql.count("f.series_id = p_series_id") >= 3

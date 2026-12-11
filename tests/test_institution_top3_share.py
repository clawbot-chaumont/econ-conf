"""Migration 0049: mv_conference_openness gains institution_top3_share.

The offline suite has no PostgreSQL, so this checks the deployed contract
structurally: the matview is re-created, exposes the new column next to
country_top3_share, keeps the unique index / grants, and recomputes the top-3
institution share from per-institution paper shares.
"""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "0049_institution_top3_share.sql"


@pytest.fixture(scope="module")
def sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_recreates_matview(sql: str):
    assert "DROP MATERIALIZED VIEW IF EXISTS mv_conference_openness;" in sql
    assert "CREATE MATERIALIZED VIEW mv_conference_openness AS" in sql


def test_exposes_institution_top3_share(sql: str):
    assert "i.top3_share AS institution_top3_share" in sql


def test_keeps_unique_index_and_grants(sql: str):
    assert "CREATE UNIQUE INDEX mv_conference_openness_pk" in sql
    assert "REVOKE ALL ON mv_conference_openness FROM anon, authenticated;" in sql
    assert "GRANT SELECT ON mv_conference_openness TO anon, authenticated;" in sql
    assert "NOTIFY pgrst, 'reload schema';" in sql


def test_top3_is_sum_of_shares_ranked_by_share(sql: str):
    assert "rank() OVER (PARTITION BY edition_id ORDER BY share DESC, institution_id)" in sql
    assert "SUM(share) FILTER (WHERE rank <= 3)" in sql


def test_ror_filter_preserved(sql: str):
    assert "i.ror_id IS NOT NULL" in sql

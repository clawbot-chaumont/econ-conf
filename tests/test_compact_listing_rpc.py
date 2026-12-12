"""Migration 0068: programme listing reads must not build the authors blob.

The bug: `next build` prerendering /conferences/aea failed with
``57014 canceling statement due to statement timeout`` from
`get_edition_papers_compact`. AEA editions hold ~2.2k papers; 0063 enriched
*every* author of *every* paper with slug joins in one synchronous jsonb
aggregate, so a single call exceeded the statement timeout while SSG fans out.

0068 routes the listing reads through the scalar `mv_paper_listing` matview,
returns `authors_detail` as an empty array (it is lazy-loaded per visible
window by `get_paper_authors_detail`) and pages the compact payload with
`p_limit` / `p_offset`.

The offline suite has no PostgreSQL, so this checks the deployed contract
structurally.
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "0068_compact_authors_detail_lazy.sql"
WEB_DATA = ROOT / "web" / "lib" / "data.ts"


def _sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def _body(sql: str) -> str:
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


def test_listing_matview_is_materialised_and_indexed():
    sql = _sql()
    body = _body(sql)
    assert "CREATE MATERIALIZED VIEW mv_paper_listing AS" in body
    # No authors blob in the listing matview: it is the expensive part.
    assert "authors_detail" not in body.split("CREATE MATERIALIZED VIEW mv_paper_listing AS")[1].split("CREATE UNIQUE INDEX")[0]
    assert "CREATE UNIQUE INDEX mv_paper_listing_pk ON mv_paper_listing (edition_id, paper_id);" in body
    assert "REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_listing" in body


def test_compact_rpc_is_paged_and_reads_listing():
    body = _body(_sql())
    assert "CREATE FUNCTION get_edition_papers_compact(" in body
    for arg in ("p_edition_id text", "p_institution_id text", "p_jel_codes text[]",
                "p_q text", "p_limit int", "p_offset int"):
        assert arg in body, f"missing arg {arg}"
    section = body.split("CREATE FUNCTION get_edition_papers_compact(")[1]
    assert "FROM mv_paper_listing r" in section
    assert "LIMIT greatest(1, least(coalesce(p_limit, 500), 500))" in section
    assert "OFFSET greatest(0, coalesce(p_offset, 0))" in section
    # The listing no longer enriches per-author slugs.
    assert "'authors_detail', '[]'::jsonb" in section
    assert "entity_slug_author" not in section


def test_first_screen_rpc_reads_listing():
    body = _body(_sql())
    section = body.split("CREATE FUNCTION get_edition_papers(")[1].split("CREATE FUNCTION get_edition_papers_compact(")[0]
    assert "FROM mv_paper_listing r" in section
    assert "'[]'::jsonb AS authors_detail" in section


def test_grants_and_security_preserved():
    body = _body(_sql())
    assert body.count("SECURITY DEFINER") >= 3  # listing RPCs + refresh_analytics
    assert "SET search_path = public, extensions, pg_temp" in body
    assert "GRANT EXECUTE ON FUNCTION get_edition_papers_compact(text, text, text[], text, int, int)" in body
    assert "TO anon, authenticated;" in body
    assert "NOTIFY pgrst, 'reload schema';" in body


def test_web_client_pages_the_compact_rpc():
    data = WEB_DATA.read_text(encoding="utf-8")
    section = data.split('rpc("get_edition_papers_compact"')[1].split(");", 1)[0]
    assert "p_limit" in section
    assert "p_offset" in section

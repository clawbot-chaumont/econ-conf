"""Migration 0059: /search?q= matches all words in any order, accent-insensitive.

The bug: search_papers (0036) and get_edition_papers_compact (0053) matched text
with ONE contiguous substring over the whole query, ``author_name_raw ILIKE
'%' || p_q || '%'``. So ``/search?q=espic aurélien`` returned 0 while the paper
by "Aurélien Espic" exists (wrong word order), and accent-mismatched input
("aurelien" vs "Aurélien") never matched.

0059 adds two IMMUTABLE helpers (``search_fold`` = lower + strip Latin-1
accents + collapse whitespace; ``search_words`` = split + fold) and rewrites the
p_q predicate in both RPCs to require EVERY word to appear in the title or the
non-(discussant/chair/organizer) author names, in any order.

The offline suite has no PostgreSQL, so this checks the deployed contract
structurally and validates the match rules with a reference implementation that
mirrors the SQL fold (the accent ``translate`` table) and the all-words AND
semantics.
"""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "0059_search_words_accent_fold.sql"

_ACCENTED = "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ"
_PLAIN = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY"
_TRANS = str.maketrans(_ACCENTED, _PLAIN)


@pytest.fixture(scope="module")
def sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def _executable_body(sql: str) -> str:
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


###############################################################################
# Structural contract
###############################################################################


def test_migration_defines_helpers(sql: str):
    assert "CREATE OR REPLACE FUNCTION public.search_fold(input text)" in sql
    assert "CREATE OR REPLACE FUNCTION public.search_words(p_q text)" in sql
    # Both are immutable so they can back expression indexes later.
    assert sql.count("IMMUTABLE") >= 2


def test_migration_defines_both_rpcs(sql: str):
    assert "CREATE FUNCTION search_papers(" in sql
    assert "CREATE FUNCTION get_edition_papers_compact(" in sql
    # Same return columns as before for the web contract.
    for col in ("paper_id", "title", "edition_id", "series_name", "authors",
                "institutions", "jel_codes", "total", "authors_detail"):
        assert col in sql, f"missing column {col}"


def test_migration_preserves_grants_security_and_reload(sql: str):
    assert "SECURITY DEFINER" in sql
    assert "SET search_path = public, extensions, pg_temp" in sql
    assert "TO service_role, anon, authenticated;" in sql
    assert "NOTIFY pgrst, 'reload schema';" in sql


def test_no_contiguous_full_query_substring_remains(sql: str):
    """Regression guard: the whole-query ILIKE pattern must be gone."""
    body = _executable_body(sql)
    assert "ILIKE '%' || p_q || '%'" not in body
    # Matching is now per-word over folded text.
    assert "public.search_fold(" in body
    assert "public.search_words(p_q)" in body
    assert "ILIKE '%' || words.w || '%'" in body


###############################################################################
# Reference implementation of the SQL semantics
###############################################################################


def search_fold(text: str) -> str:
    return " ".join(text.translate(_TRANS).lower().split())


def search_words(query: str) -> list[str]:
    return [w for w in (search_fold(tok) for tok in (query or "").split()) if w]


def paper_matches(query: str, *, title: str, authors: list[str]) -> bool:
    """Mirror the RPC predicate: every word in (title OR any author name)."""
    words = search_words(query)
    if not words:
        return True
    haystacks = [search_fold(title), *(search_fold(a) for a in authors)]
    return all(any(w in hay for hay in haystacks) for w in words)


# The reported case: paper by "Aurélien Espic".
ESPIC = {
    "title": "Capital Pledgeability and Credit Misallocation",
    "authors": ["Aurélien Espic"],
}


@pytest.mark.parametrize(
    "query",
    [
        "Espic Aurélien",  # inverted order (the reported bug)
        "Aurélien Espic",  # natural order
        "aurelien espic",  # unaccented
        "espic",  # single token
        "aurélien",  # single accented token
        "  espic   aurélien ",  # extra whitespace
    ],
)
def test_espic_matches_in_any_order_and_accent(query: str):
    assert paper_matches(query, **ESPIC)


def test_absent_word_does_not_match():
    assert not paper_matches("espic zzzznotaword", **ESPIC)


def test_multi_word_surname_intact():
    paper = {"title": "X", "authors": ["Isabel Di Tella"]}
    assert paper_matches("Di Tella Isabel", **paper)
    assert paper_matches("isabel di tella", **paper)
    # A different first name sharing the surname does not match the full query.
    assert not paper_matches("Rafael Di Tella", **paper)


def test_title_or_author_each_word():
    paper = {"title": "Monetary Policy and Inflation", "authors": ["Jane Doe"]}
    # One word from title, one from author name.
    assert paper_matches("inflation doe", **paper)
    assert paper_matches("monetary jane", **paper)
    assert not paper_matches("inflation smith", **paper)


def test_blank_query_matches_everything():
    paper = {"title": "Anything", "authors": []}
    assert paper_matches("", **paper)
    assert paper_matches("   ", **paper)


def test_single_word_still_substring():
    paper = {"title": "Macroprudential Regulation", "authors": []}
    assert paper_matches("prudent", **paper)  # substring within a word
    assert not paper_matches("micro", **paper)


def test_fold_normalizes_accents_and_whitespace():
    assert search_fold("  Espic   Aurélien ") == "espic aurelien"
    assert search_fold("Isabel Abínzano") == "isabel abinzano"
    assert search_words("  Espic   Aurélien ") == ["espic", "aurelien"]

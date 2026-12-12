"""Migration 0058: get_author_appearances resolves one author, not a fuzzy set.

The bug: 0042 matched with ``author_name_raw ILIKE '%<name>%'`` plus the pg_trgm
``%`` operator at the default 0.3 threshold, so ``/author/Isabel Di Tella`` also
returned Rafael Di Tella, Isabella Weber, Sebastian Di Tella, Isabel Schnabel …
Any name sharing "isabel" or "tella" cleared 0.3.

0058 fixes it with a two-tier match over a folded name (lower, diacritics
stripped, whitespace collapsed):
  1. exact canonical equality; and
  2. a >= 0.95 similarity fallback that also compares against the requested
     name's own word-reversed form, so "Di Tella Isabel" links to the
     "Isabel Di Tella" page.

The offline suite has no PostgreSQL, so this checks the deployed contract
  structurally and validates the match rules with a reference implementation that
mirrors the SQL normalization (the accent ``translate`` table and whitespace
collapse) and pg_trgm's trigram similarity (Jaccard over padded 3-grams).
"""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "0058_author_appearances_exact_match.sql"

# Accent pairs copied from the migration's translate() table.
_ACCENTED = "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ"
_PLAIN = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY"
_TRANS = str.maketrans(_ACCENTED, _PLAIN)

FUZZY_THRESHOLD = 0.95


@pytest.fixture(scope="module")
def sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


###############################################################################
# Structural contract
###############################################################################


def test_migration_defines_function_with_expected_signature(sql: str):
    assert "CREATE OR REPLACE FUNCTION public.get_author_appearances(p_name text, p_limit int DEFAULT 100)" in sql
    assert "RETURNS TABLE" in sql
    assert "LANGUAGE sql" in sql
    assert "SECURITY DEFINER" in sql
    # Same return columns as 0042, so the web page contract is unchanged.
    for col in (
        "paper_id",
        "title",
        "edition_id",
        "series_id",
        "series_name",
        "year",
        "session_name",
        "author_name_raw",
        "affiliation_raw",
        "institutions",
    ):
        assert col in sql, f"missing return column {col}"


def test_migration_grants_and_reloads(sql: str):
    assert "GRANT EXECUTE ON FUNCTION public.get_author_appearances(text, int) TO service_role, anon, authenticated;" in sql
    assert "REVOKE ALL ON FUNCTION public.get_author_appearances(text, int) FROM PUBLIC;" in sql
    assert "NOTIFY pgrst, 'reload schema';" in sql


def _executable_body(sql: str) -> str:
    """Strip SQL line comments so guards check real logic, not prose."""
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


def test_no_low_threshold_or_substring_match(sql: str):
    """Regression guard for the 0042 bug: no '%...%' substring and no 0.3 gate."""
    body = _executable_body(sql)
    assert "ILIKE" not in body.upper(), "substring ILIKE must not return"
    assert "% 0.3" not in body and "> 0.3" not in body, "low trigram threshold must not return"
    # The only widening path is the explicit high-threshold fallback.
    assert "similarity(" in body
    assert ">= 0.95" in body


def test_migration_matches_inverted_word_order(sql: str):
    # Word-reversed query form is compared too (handles "Surname First" order).
    assert "norm_inv" in sql
    assert "WITH ORDINALITY" in sql
    assert "ORDER BY idx DESC" in sql


###############################################################################
# Reference implementation of the match rules (kept in lockstep with the SQL)
###############################################################################


def fold(name: str) -> str:
    """lower + strip Latin-1 accents + collapse whitespace (mirrors the SQL)."""
    text = (name or "").translate(_TRANS).lower()
    return " ".join(text.split())


def reverse_words(text: str) -> str:
    return " ".join(reversed(text.split()))


def similarity(a: str, b: str) -> float:
    """pg_trgm ``similarity()``: Jaccard of padded 3-grams, per word.

    Each word is padded with two leading and one trailing space (as pg_trgm
    does), 3-grams are extracted, and the Jaccard index of the two gram sets is
    returned. This reproduces the live scores we rely on (e.g. reversed word
    order ≫ 0.95, distinct surnames ≪ 0.95).
    """

    def grams(text: str) -> set[str]:
        out: set[str] = set()
        for word in text.split():
            padded = f"  {word} "
            out.update(padded[i : i + 3] for i in range(len(padded) - 2))
        return out

    ga, gb = grams(a), grams(b)
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / len(ga | gb)


def matches(query: str, candidate: str) -> bool:
    q = fold(query)
    c = fold(candidate)
    if c == q:
        return True
    if similarity(c, q) >= FUZZY_THRESHOLD:
        return True
    return similarity(c, reverse_words(q)) >= FUZZY_THRESHOLD


def select_names(query: str, corpus: list[str]) -> list[str]:
    return sorted({name for name in corpus if matches(query, name)})


# A slice of the live paper_author names that the 0042 bug mixed together.
CORPUS = [
    "Isabel Di Tella",
    "Rafael Di Tella",
    "Sebastian Di Tella",
    "Isabella Weber",
    "Isabella M. Weber",
    "Isabella Wolfskeil",
    "Isabel Schnabel",
    "Isabel Figuerola",
    "Isabel Abinzano",
    "Isabel Abínzano",
    "Isabel Trevino",
    "John Van Reenen",
    "Gschossmann Isabella",
    "Isabella Gschossmann",
]


def test_isabel_di_tella_returns_only_herself():
    """The reported bug: many people collapsed onto one author page."""
    assert select_names("Isabel Di Tella", CORPUS) == ["Isabel Di Tella"]


@pytest.mark.parametrize(
    "query",
    [
        "Rafael Di Tella",
        "Sebastian Di Tella",
        "Isabella Weber",
        "Isabel Schnabel",
        "Isabel Figuerola",
        "Isabel Trevino",
    ],
)
def test_near_names_do_not_leak(query: str):
    assert select_names(query, CORPUS) == [query]


def test_exact_match_ignores_case_and_accents():
    assert "Isabel Abínzano" in select_names("Isabel Abínzano", CORPUS)
    assert "Isabel Abinzano" in select_names("Isabel Abínzano", CORPUS)
    assert "Isabel Abinzano" in select_names("isabel abinzano", CORPUS)
    assert "Isabel Di Tella" in select_names("  isabel   di tella ", CORPUS)


def test_inverted_word_order_links_same_person():
    # Multi-word surname in first position resolves to the forward page.
    assert "John Van Reenen" in select_names("Van Reenen John", CORPUS)
    assert "Isabel Di Tella" in select_names("Di Tella Isabel", CORPUS)
    # Scraped "Surname First" variant joins the "First Surname" page.
    assert select_names("Gschossmann Isabella", CORPUS) == [
        "Gschossmann Isabella",
        "Isabella Gschossmann",
    ]


def test_multi_word_surnames_are_not_partial_token_matches():
    """Van/Di/De-style surnames must not match on a single shared token."""
    assert not matches("Di Tella", "Isabel Di Tella")  # only a surname fragment
    assert not matches("Isabel", "Isabel Di Tella")  # only a first name
    assert not matches("Tella", "Isabel Di Tella")
    # A different first name sharing the multi-word surname does not match.
    assert not matches("Isabel Di Tella", "Rafael Di Tella")


def test_fold_normalizes_diacritics_and_whitespace():
    assert fold("  Isabel   Di   Tella ") == "isabel di tella"
    assert fold("Isabel Abínzano") == "isabel abinzano"
    assert fold("Günther") == "gunther"

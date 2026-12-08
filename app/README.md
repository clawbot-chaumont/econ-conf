# `app/` — read-only interface (Stage 4)

**Status:** the Streamlit page has been removed; the site is the Next.js app in
`web/` (`make web`). `app/query.py` remains as a testable read-only query layer and
`make app-check` covers it.

## Features (README §4 Stage 4)

- Institution search with autocomplete over canonical names **and aliases**
  (e.g. ASSA finds AEA results).
- Year filter defaulting to `settings.default_year` (2025).
- Results table: conference, edition, session, paper title, authors, affiliations.
- CSV export of the current result set.
- Simple shared password for the pilot.

## Rules

- Open SQLite read-only (`file:data/conferences.sqlite?mode=ro`, `PRAGMA query_only`).
- Only rows whose affiliation match is `auto` or `confirmed` are visible; `review`
  and `rejected` never appear.
- No writes, no network calls, no LLM calls.
- Keep it minimal: Streamlit, one page, a few seconds per query.

## Acceptance

- A query for a known institution returns correct results in a few seconds.
- The owner confirms a few known cases by hand.
- A test opens the DB read-only and asserts an attempted write fails.

## Do not

- Do not add accounts, payments or scheduled updates (out of scope for V0).

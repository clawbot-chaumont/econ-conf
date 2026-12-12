# Supabase schema drift report

Generated 2026-12-09. Compares the **live** project `weyuadbzizjiqolgzprc`
against the **repo** (`supabase/migrations/0001..0038`, `serve/postgres_ddl.py`).

## Summary

The repo is **ahead of** production. Several intended migrations were authored
but never applied live, and some manual tuning was applied live without a
matching migration file. `supabase db reset` from the repo would therefore
produce a schema that differs from production.

## 1. Migrations in the repo but absent from `schema_migrations`

The live `supabase_migrations.schema_migrations` table's newest entry is
`cap_institution_recent_papers` (repo `0032`). None of these are recorded:

| Repo file | Applied live? | Effect on live |
|---|---|---|
| `0033_restrict_access_to_site_origin.sql` | **No** | No `site_origin_allowed()`, RPCs are ungated. |
| `0034_jel_and_text_indexes.sql` | **Partial** | `mv_paper_facts_jel_letter`, `paper_title_trgm`, `paper_author_name_trgm` exist; `mv_paper_facts_jel_level2`, `mv_paper_facts_jel_code`, `mv_paper_facts_year` missing (fixed by `0039`). |
| `0035_mv_current_paper_jel.sql` | **No** | Live has a plain VIEW `v_current_paper_jel`, not the matview. |
| `0036_search_papers_page_first.sql` | **Approx.** | Live `search_papers` is page-first but reads `v_current_paper_jel`. Repointed to the matview by `0039`. |
| `0037_author_appearances_indexed.sql` | **Approx.** | Live `get_author_appearances` uses the trigram filter but has no origin guard. |
| `0038_institution_page_slim.sql` | **No** | Live `get_institution_page` still returns `recent_papers`. Fixed by `0039`. |

## 2. Manual live changes with no migration file

- Trigram indexes `paper_title_trgm`, `paper_author_name_trgm` were created
  ad-hoc (now covered by `0034`/`0039`, idempotent).
- `mv_paper_facts_jel_letter` created ad-hoc (now covered by `0034`/`0039`).

## 3. Duplicate / misaligned migration names in the live table

- `0026_conference_openness` recorded twice (two versions).
- `parallel_institution_page_series_list` recorded twice.
- Repo has two files numbered `0022` (`institution_author_count`, `series_cycle_ref`).
- Live names (`rpcs_return_series_name`, `parallel_institution_page_fetches`)
  do not map 1:1 to repo filenames.

These make an automated `supabase migration repair` mapping ambiguous; the
applied set must be recorded manually.

## 4. Decision required: origin gating (`0033`)

`0033` binds all public reads to `https://www.econwip.eu` / `https://econwip.eu`
/ `http://localhost:3000` via `site_origin_allowed()`. This is an **access
policy**, not a performance fix. It was deliberately not applied. Applying it
live will reject anon/authenticated reads from any other origin. This is left
as `0033` (unchanged) for an explicit decision before applying.

## Reconciliation actions taken

`0039_reconcile_live.sql` (idempotent, safe, non-behavioral):
- Creates + indexes `mv_current_paper_jel`, grants SELECT to serving roles.
- Repoints `search_papers` to `mv_current_paper_jel`.
- Adds the three missing `mv_paper_facts` indexes.
- Re-defines `get_institution_page` without `recent_papers` (guard-free, since
  `0033` is not live).
- Re-affirms `get_institution_page_parallel` with named args (already live).

## Write-surface protection (`0040`)

- `bump_rate_limit()` server-side throttle on the public Edge Functions
  (`subscribe-alert`, `submit-correction`); revoked the stray anon write grant
  on `series_cycle_ref`.

## Server-only reads + locked-down anon role (`0041`, `0042`)

The public read API is now closed. All reads run in Next.js server code with the
`service_role` key (`web/lib/supabase.ts`, guarded by `import "server-only"`).
Only the Edge Function gateway still accepts the public anon key, and that key
has **no** database grants anymore.

- `0041_lock_down_anon_reads`: revokes SELECT on every table/view/matview and
  EXECUTE on every RPC from `PUBLIC, anon, authenticated`; keeps `service_role`.
  A direct `GET /rest/v1/mv_*` (or any table/RPC) with the anon key now returns
  `401 / 42501 permission denied`.
- `0042_author_appearances_indexed`: applies the 0037 rewrite on the live
  project using the **indexable** `ILIKE '%q%' OR % q` predicate (the
  `similarity()` function is not trigram-indexable and forced a full scan); no
  `site_origin_allowed()` guard (not needed now that reads are server-side).

## Author-page identity fix (`0058`)

`0058_author_appearances_exact_match` replaces the 0042 lookup in
`get_author_appearances`. The 0042 matcher (`author_name_raw ILIKE '%name%' OR
author_name_raw % name`) is a fuzzy/substring *search*, not an identity lookup:
at the default 0.3 trigram threshold, `/author/Isabel Di Tella` also returned
Rafael Di Tella (0.45), Isabella Weber (0.41), Sebastian Di Tella, Isabel
Schnabel, … — 22 rows across 14 distinct names where the real author has one
paper.

The new matcher folds the name (lower, Latin-1 accents stripped via
`translate`, whitespace collapsed — `unaccent` is not installed live) and keeps
a row only when it is an **exact canonical match**, or its folded name has
pg_trgm `similarity >= 0.95` to the query **or to the query's word-reversed
form** (`norm_inv`), so "Di Tella Isabel" still resolves to "Isabel Di Tella".
The >= 0.95 bar is far above the ~0.45 ceiling of the nearest different person,
and there is no substring `ILIKE`, so distinct people are never collapsed.
Same return columns/order and SECURITY DEFINER as 0042; EXECUTE is granted to
`service_role, anon, authenticated` (the anon read path restored by 0057).
Covered by `tests/test_author_appearances.py`.

## Search word-order / accent fix (`0059`)

`0059_search_words_accent_fold` rewrites the text predicate in `search_papers`
and `get_edition_papers_compact`. They matched the **whole query** as one
contiguous substring (`author_name_raw ILIKE '%' || p_q || '%'`), so
`/search?q=espic aurélien` returned 0 while the paper by "Aurélien Espic"
exists — wrong word order, and accented vs unaccented input never matched.

The new predicate splits `p_q` into words (two `IMMUTABLE` helpers:
`search_fold` = lower + Latin-1 accents via `translate` + whitespace collapse;
`search_words` = split + fold) and requires **every** word to appear in the
title or the non-(discussant/chair/organizer) author names, in any order. A
single word still behaves as a substring; a blank query matches everything.
Signatures, columns, page-first paging, SECURITY DEFINER and grants are
preserved. Covered by `tests/test_search_words.py`.

Deploy prerequisites:
- Set `SUPABASE_SERVICE_ROLE_KEY` in Vercel for **Production and Preview**
  (build-time prerender + runtime SSR need it). Never `NEXT_PUBLIC_`.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` stays only for Edge Function calls
  (`web/lib/urls.ts` `functionsHeaders`).
- Redeploy the Edge Functions after changing `_shared/` (rate limiter + CORS).

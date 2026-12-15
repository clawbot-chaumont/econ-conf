# D1 quota incident — diagnosis and fixes

## Diagnosis (confirms the quota, corrects the attribution)

D1 usage for the 24h window around 2026-12-15 showed the account had exceeded
the free-tier daily row-read limit (5M/day) and row-write limit (100k/day):

| Database | rows read (24h) | rows written (24h) |
|---|---:|---:|
| `econ-conf-corpus` (legacy) | 32,818,713 | 1,761,391 |
| `econ-conf-corpus-v2` | 433,432 | 131,259 |

The quota error is real and matches the reported failure:

> Your account has exceeded D1's free tier daily row read limit. Upgrade to a
> paid plan or wait until tomorrow (midnight UTC) to continue.

Two details in the original brief were corrected after inspecting the actual
schema, D1 Insights and the Workers:

1. **The v2 JEL/institution/edition sort tables were already covered.** They are
   `WITHOUT ROWID` tables whose `PRIMARY KEY` is exactly
   `(key, year DESC, edition_id, title, paper_rowid)`, so `EXPLAIN QUERY PLAN`
   already chose `SEARCH s USING PRIMARY KEY` with no temp B-tree sort. The
   named covering indexes in `web/migrations/corpus-v2/0001_*` are added so the
   plan explicitly reports `USING COVERING INDEX` as required and remains stable
   if the table definitions are rebuilt.
2. **The largest 24h read amplification was on the legacy DB, not the v2 JEL
   sort query.** Deep 3-char JEL codes (e.g. `G12`) were absent from the static
   payload set, which was generated only for level-1/level-2 baseline codes.
   Their pages therefore fell back to legacy RPCs (`get_jel_subcodes` ~3,950
   rows/exec, `get_jel_institutions` ~476, `get_jel_conferences` ~41–117,
   `get_jel_paper_facets`, `get_deadlines`) and hit the exhausted legacy DB on
   almost every uncached request. Separately, the API Worker's `og-image?type=jel`
   called legacy `search_papers`, whose `COUNT(*)` query read **5,286,392 rows
   per execution** (6 executions = 31.7M rows). Both paths are now fixed.

The v2 listing query itself was still worth fixing for the stated reasons:
`SELECT p.*` pulled the FTS source column (`search_text`) it never renders, and
the exact JEL / institution / edition paths could fall back to a bare
`COUNT(*)` whenever a caller did not supply a precomputed total.

## Task 1 — read amplification

### Migrations (reversible)

- `web/migrations/corpus-v2/0001_listing_covering_indexes.sql`
  - `idx_paper_jel_sort_listing` on
    `paper_jel_sort (jel_code, year DESC, edition_id, title, paper_rowid)`
  - `idx_paper_institution_sort_listing` on
    `paper_institution_sort (institution_slug, year DESC, edition_id, title, paper_rowid)`
  - `idx_paper_edition_sort_listing` on
    `paper_edition_sort (edition_id, year DESC, title, paper_rowid)`
  - down: `0001_listing_covering_indexes.down.sql`
- `web/migrations/corpus-v2/0002_listing_totals.sql`
  - creates/populates `paper_listing_totals(scope, key, year, n)` for JEL,
    institution and edition (all-years and per-year rows).
  - down: `0002_listing_totals.down.sql`

`scripts/phase2/build_slim_v2.py` now creates the same indexes and populates
`paper_listing_totals` on every future rebuild. `0002` was applied to the live
v2 database on Dec 15; `0001` (~73k index rows written) is shipped as a
reversible migration and should be applied when the daily write budget is fresh
(the runtime is already correct without it: the sort-table WITHOUT ROWID PKs
cover the same order).

### Query rewrites — before / after EXPLAIN QUERY PLAN

Before (all three listing queries used the WITHOUT ROWID PK; the table row also
contains only the PK columns, so it was a covering scan, but the plan did not
report `COVERING INDEX`):

```
QUERY PLAN
|--MATERIALIZE page
|  `--SEARCH s USING PRIMARY KEY (jel_code=?)
|--SCAN page
`--SEARCH p USING INTEGER PRIMARY KEY (rowid=?)
```

After migration 0001 (exact single-JEL, institution, edition):

```
QUERY PLAN
|--MATERIALIZE page
|  `--SEARCH s USING COVERING INDEX idx_paper_jel_sort_listing (jel_code=?)
|--SCAN page
`--SEARCH p USING INTEGER PRIMARY KEY (rowid=?)
```

```
QUERY PLAN
|--MATERIALIZE page
|  `--SEARCH s USING COVERING INDEX idx_paper_institution_sort_listing (institution_slug=?)
|--SCAN page
`--SEARCH p USING INTEGER PRIMARY KEY (rowid=?)
```

```
QUERY PLAN
|--MATERIALIZE page
|  `--SEARCH s USING COVERING INDEX idx_paper_edition_sort_listing (edition_id=?)
|--SCAN page
`--SEARCH p USING INTEGER PRIMARY KEY (rowid=?)
```

None of the three plans contains `USE TEMP B-TREE FOR ORDER BY`.

Query changes in `shared/d1/functions/v2.ts`:

- Replaced every `SELECT p.*` / `SELECT * FROM page` from `paper_search` with an
  explicit `PAPER_COLUMNS` list (paper_id, edition_id, series_id, series_name,
  year, title, session_name, authors, institutions, institution_slugs,
  jel_code, authors_detail) — `search_text` is never fetched.
- Default listing paths resolve totals from `p_known_total` (static
  `jel_code_counts` / `institution_paper_counts` / `edition_paper_counts`
  payloads) or `paper_listing_totals`. `COUNT(*)` no longer runs on the default
  JEL / institution / edition request path. Remaining filtered/combined counts
  are memoised per isolate × 10 min and sit behind the edge response cache; they
  are not per-view scans.
- Exact single-JEL path now also handles a `year` filter without falling into
  the generic join path.

### Audit of other queries

| Location | Anti-pattern found | Change |
|---|---|---|
| `shared/d1/functions/v2.ts` | `SELECT p.*` / `SELECT * FROM page` on `paper_search` | explicit rendered column list |
| `shared/d1/functions/v2.ts` | `COUNT(*)` on JEL/institution/edition listing paths | precomputed totals table + static counts; memoized fallback only for combined filters |
| Static payload generator `scripts/phase2/generate_rpc_payloads.ts` | only level-1/2 codes generated → deep-code pages fell back to legacy scans | generate payloads for all 830 taxonomy/corpus codes (all pages) |
| `workers/api/src/index.ts` OG `type=jel` | legacy `search_papers` COUNT scanned ~5.29M rows/exec | indexed count on `paper_jel_sort` (v2 binding) with indexed legacy fallback |
| `workers/api/src/index.ts` `/v1/rpc` | paper RPCs used legacy full-scan helpers | route `search_papers`, `get_edition_papers`, `get_paper_authors_detail` to v2 |
| `web/lib/repository/d1.ts` legacy fallbacks | legacy full-table `SELECT *` / `COUNT(*)` in shared functions remain only as rare emergency fallback | not on default paths; deep-code payloads eliminate the observed fallbacks; legacy home-count fallback only runs if static table is missing |
| `shared/d1/functions/search.ts`, `views.ts` | legacy-schema helpers still use `SELECT l.*` / aggregate COUNTs | audited; kept as legacy-only fallback (not used by v2 hot paths) |

### Rows read before / after

Baseline from D1 Insights (per execution `meta.rows_read` averages) for the
reported `/jel/g12-.../` page path:

| Query path | Before rows read / view | After |
|---|---:|---:|
| legacy `get_jel_subcodes` | ~3,949 | 0 (static payload) |
| legacy `get_jel_institutions` | ~476 | 0 (static payload) |
| legacy `get_jel_conferences` | ~117 | 0 (static payload) |
| legacy `get_jel_paper_facets` + `get_deadlines` | ~200 | 0 (static payload) |
| v2 JEL listing page query | ~12.6 | 0 (static payload) / ~13 on dynamic v2 fallback |
| **Total per uncached page view** | **~4,800–5,000** | **0** |

Dynamic v2 listing fallback rows stay bounded by the covering index
(limit + offset rows on the sort table + PK lookups on `paper_search`); the
5.29M-row legacy OG count is reduced to ≤ ~1,018 indexed sort rows per OG card
(cached PNG for 24h).

### Live verification (after deploy)

- Cold `GET /jel/g12-asset-pricing-trading-volume-bond-interest-rates/` → **200**,
  title `JEL G12: Asset Pricing (1,813 papers) · Econ WIP`, no error shell.
- Repeat request → Worker cache **HIT**, `x-edge-cache: HIT`,
  `x-d1-rows-read: 0` (also on a cache-busted cold miss: `x-d1-rows-read: 0`).
- OG card `GET /functions/v1/og-image?type=jel&id=G12` → **200** image/png.
- Workers Logs now reported enabled (`observability.enabled=true`,
  `logs.enabled=true`, `persist=true`) on `econ-conf-web`.
- Migration `0002_listing_totals` was applied live (13,952 total rows). Migration
  `0001_listing_covering_indexes` is shipped but not applied in the same daily
  write window because it builds ~73k index rows; the WITHOUT ROWID PKs already
  cover the listing queries until it is applied on a fresh budget day.

## Task 2 — listing page caching

- `web/worker-entry.ts` now caches GET HTML for `/jel`, `/institution`,
  `/institutions`, `/author`, `/conference(s)`, `/deadlines` in `caches.default`
  in addition to the existing API/search routes.
- Cache key = full URL (path + query string, so pagination/filter state is part
  of the key) + `__pv=PAYLOAD_PUBLISH_ID`. Bumping `PAYLOAD_PUBLISH_ID` on a
  corpus re-ingest invalidates the entire cached namespace.
- Stored listing responses get `public, s-maxage=600` (series/edition pages
  `s-maxage=86400`) with long `stale-while-revalidate`, overriding Next's
  `private` header for the edge copy. On a hit the Worker returns
  `x-edge-cache: HIT` and `x-d1-*: 0`.
- Pages already export ISR revalidation windows (`/jel/*`, `/institution/*`,
  `/author/*` 600s; `/conferences/[series]/[year]` 604800s;
  `/conferences/[series]` 86400s).

Expected effect: listing pages are near-static and mostly bot/long-tail traffic.
With a 600s/24h edge TTL and publish-id invalidation, expect **>95% edge-cache
hit rate** on repeat listing views after warmth; those views perform **0 D1
queries / 0 rows read**. Even cold deep-code JEL pages now use static payloads
and perform 0 D1 queries.

## Task 3 — error surface

- `web/lib/db.ts`: added `D1QuotaError`, `detectD1Quota` (both free-tier
  `daily row read limit` and `daily row write limit` variants, including nested
  causes) and structured `logD1Quota` (`event`, classification code, raw error
  code, failing query name, raw message for server logs only).
- `web/lib/repository/d1.ts`: all D1 bindings are wrapped to classify/log quota
  failures; `rpc()` returns a sanitized `D1_QUOTA_READ` / `D1_QUOTA_WRITE`
  sentinel instead of the raw Cloudflare message.
- `app/error.tsx` and `app/global-error.tsx`: quota branch renders
  **“Daily database limit reached — back at 00:00 UTC.”** The existing timeout
  branch is unchanged; the generic missing-credentials copy is only used for
  other errors. Raw D1 errors are never rendered.
- `web/cloudflare.config.ts`: Workers Logs enabled on `econ-conf-web`
  (`observability.enabled`, `logs.enabled`, `invocationLogs`, `persist`).
  The structured `d1_quota_exceeded` log carries the error code and failing
  query/RPC name.

## Task 4 — nightly cron writes (corrected)

The 1,761,391 rows written on Dec 14 were **not** written by the `0 6 * * *`
cron. `econ-conf-corpus` (legacy) was created at 20:12 UTC on Dec 14, after the
06:00 cron slot that day, and its size/write count matches the one-off initial
seed load: the local seed accounts for ~1,593,036 normal table+index writes plus
FTS shadow writes, totaling ~1.76M.

Current `econ-conf-api` `scheduled()` runs only `runDeadlineReminders`, which
reads the corpus and writes alert claims to **Supabase**, not D1 corpus — D1
corpus rows written by the nightly job = **0** (well under the 100k budget).
The bulk load is already a manual admin action (`scripts/phase2/dump_v2_chunks.py`
→ `wrangler/cf d1 execute`), and that loader now estimates rowsWritten and
refuses to emit a dump above a 90k/day safe budget, keeping future bulk loads
split across days.

## Task 5 — canonical URLs / trailing slash

Shipped as a separate commit: canonicalUrl and path helpers now emit trailing
slashes matching `trailingSlash: true`, internal `router.push` / client fetch /
sitemap / JSON-LD URLs use the final canonical form, and the apex→www redirect
is left in `next.config.ts` with a note that it should move to a zone-level
Single Redirect Rule (no zone/DNS configuration changed here).

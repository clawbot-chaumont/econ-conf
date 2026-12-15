# Phase 1 — baseline instrumentation, golden fixtures & Free-Tier guardrails

## Instrumentation added
- `shared/d1/functions/instrument.ts` — wraps any D1 `DB` and records per query:
  query count, returned rows, approx JSON bytes, wall ms (`callRpcMeasured`).
- `workers/api`: `POST /v1/rpc?measure=1` returns `{ data, stats }` for any RPC.
- `web/lib/diag.ts` + `web/worker-entry.ts` — per-request AsyncLocalStorage
  diagnostics; with `D1_DIAGNOSTICS=1` every web response carries
  `x-d1-queries`, `x-d1-rows`, `x-d1-bytes`, `x-d1-ms` headers. Overhead is zero
  when `D1_DIAGNOSTICS=0`. Diagnostics endpoint: `/api/diag/d1/`
  (`x-diag-secret: $REVALIDATE_SECRET`, GET snapshot / POST reset).
- No serving behavior changed.

## Golden fixtures (captured before Phase 2)
- `supabase/baseline/golden-d1/` — 66 deterministic outputs from the current D1
  RPC implementation (`manifest.json`, `baseline-rpc.json`), captured with
  `npx --yes tsx workers/api/scripts/capture_d1_golden.ts`.
- Includes every web/API RPC plus the required guardrails:
  - short queries: `MIT`, `ECB`, `LSE`, `AI`, `E5`, `G1`
    (`search_entities`, `search_institutions`, `search_papers`)
  - homepage example prompts:
    `Which conferences host presenters from the European Central Bank?`,
    `Which economists work on inflation?`,
    `Who is presenting at the American Economic Association meeting?`,
    `Which institutions present the most papers?`
- `web/scripts/capture_golden.ts` extended with the same cases for Supabase REST.

## Baseline measurements (local seed / Cloudflare D1 Free Tier report)

### Worst RPCs (from `baseline-rpc.json`)
| RPC | queries | rows returned | wall |
|---|---:|---:|---:|
| search_papers (short MIT/LSE/AI) | 6–7 | 103–119 | 307–351 ms |
| search_papers (“monetary policy”) | 6 | 53 | 299 ms |
| get_edition_last_updated | 1 | 102 | 275 ms |
| get_institution_page_parallel | 12 | 13 | 170 ms |
| homepage example search_papers | 1 | 1 | 133–143 ms |

### EXPLAIN QUERY PLAN + scanstats (SQLite 3.51 local seed)

1. **Institution pagination culprit** (current `search_papers` SQL, `ror_0090zs177`, LIMIT 25)
   - Plan: `SCAN l` (19 426 rows) → `SEARCH f` (19 426 rows) → correlated
     `mv_paper_institutions` subquery loops 19 426 → `USE TEMP B-TREE FOR ORDER BY` (337 rows).
   - Rows visited ≈ **58 889** (39 526 main + 19 426 subquery lookups); local run 74 ms.
   - Proposed `paper_institution_sort` PK covering query + point lookup:
     - Plan: `SEARCH paper_institution_sort USING PRIMARY KEY (institution_id=?)`
       (25 rows) → `SEARCH paper_search USING INTEGER PRIMARY KEY` (25 rows).
     - Rows visited **75** (25 + 25 + 25); **no SCAN, no TEMP B-TREE**; 1 ms local.
2. **2-char entity query `AI`** (short-query fallback)
   - Baseline: `SCAN mv_search_entities` 5 942 rows (until LIMIT 300), ~8 ms.
   - Proposed FTS5 `unicode61 prefix='2 3'` (`MATCH 'ai*'`): 20 + 20 = **40 rows**, 5 ms.
3. **search_papers “monetary policy” count**
   - Baseline: `SCAN l` 19 426 + author index lookups 18 818/41 231 + 106/243
     + `SEARCH f` 19 426 → **~80k rows visited**, 110 ms.
   - Proposed `paper_fts` prefix FTS + `paper_search` PK lookup + count:
     502 FTS hits + 502 lookups + count 502 = **~1.5k rows**, 4 ms.
4. **Author appearances (e.g. “Michael Weber”)**
   - Baseline: `SCAN paper_author` **42 567 rows**, 23 ms.
   - Proposed phrase FTS5 `"michael weber"`: **20 + 20 rows**, 1 ms.
5. **AEA edition page (40 rows)**
   - Baseline: `SEARCH mv_paper_listing` 2 192 rows + `TEMP B-TREE` 2 192 rows.
   - Proposed `paper_edition_sort` PK: 40 + 40 = **80 rows**, no temp sort.

## Proposed Slim D1 seed — estimated rowsWritten (BEFORE loading)

Built offline in `/tmp/slim-seed.sqlite` by `scripts/phase1/build_slim_seed.py`
(no D1 writes performed). Estimate formula calibrated against the known D1
ledger: current seed formula = 1 593 033 vs reported 1.7M rowsWritten (+~7%
FTS/overhead).

| table | rows | indexes | est. rowsWritten |
|---|---:|---:|---:|
| paper_search | 19 426 | 1 | 38 852 |
| paper_institution_sort | 34 118 | 0 (WITHOUT ROWID PK) | 34 118 |
| paper_edition_sort | 19 426 | 0 | 19 426 |
| paper_jel_sort | 19 426 | 0 | 19 426 |
| search_entities | 29 571 | 0 | 29 571 |
| slug_author | 24 487 | 0 | 24 487 |
| slug_institution | 3 971 | 0 | 3 971 |
| institution_basic | 4 194 | 0 | 4 194 |
| series_alert_signals | 60 | 0 | 60 |
| **normal tables total** | **154 679** | | **174 105** |
| FTS shadow rows (paper + entities) | | | **~51 325** |
| **estimated initial seed** | | | **~225 430** (+7% ⇒ ~241k) |

**Verdict:** ~225–241k rowsWritten for a full Slim D1 initial seed — still
above the Free Tier 100k rowsWritten/day. Load in 3 chunked days (or upgrade
to $5/mo Paid), then use incremental diff publishes (unchanged pages/rows not
rewritten). Full current seed consumed 1.7M writes.

## Adjusted architecture (Phase 2+)

- **Payload storage = Option B**: static JSON under `env.ASSETS`
  (`web/public/payloads/v<publish_id>/...` or generated asset tree), no KV
  write-quota dependency. `PayloadRepository` abstraction keeps the store
  swappable (ASSETS now, KV later if upgraded).
- Payloads embed `facets` inside `page_conference`, `page_institution`,
  `page_jel` → **exactly 1 asset read per page**, zero D1 rowsRead.
- Static payloads + publish manifest allow content-hash diffing; only changed
  payloads are emitted on publish.
- Slim D1 serves only search/suggest/slug/API alert lookups. Blue-green
  `econ-conf-corpus-v2`, swap binding after parity; no destructive drop.
- **Minimal indexes**: each rowid table gets only PK (+ `paper_search.paper_id`
  unique); all sort access via narrow `WITHOUT ROWID` covering tables.
- Institution pagination: `paper_institution_sort` PK → `LIMIT` rowids →
  `paper_search` PK lookup (verified no SCAN / no TEMP B-TREE; 75 rows read).
- **Short queries**: single FTS5 `unicode61 prefix='2 3'` table per search
  domain (entities + papers); supports 2-char `AI/E5/G1` and 3-char
  `MIT/ECB/LSE` via token-prefix matching; golden fixtures cover them.
- `COUNT(*) OVER()` pattern: filter + count + LIMIT/OFFSET on a narrow sort/rowid
  CTE first, then join `paper_search` only for returned page rows (never buffer
  heavy JSON columns across AEA).
- **Dynamic dates**: precompute deadline rows/dates; compute `days_until_cfp` and
  relative labels at SSR/client (never cache stale relative values; keep HTML
  s-maxage short if relative labels are included).
- **Worker Cache API** (`caches.default`) in front of `/api/papers` and
  `/api/search` + existing HTML cache to protect D1 rowsRead from repeated/bot
  traffic.
- `authors_detail` kept in `page_*` payloads and paginated `/api/papers` (≤50
  rows); omitted only for bulk >50-row queries.
- Phase 5 static HTML prerender deferred.

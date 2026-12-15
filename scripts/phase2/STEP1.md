# Phase 2 Step 1 — offline verification (zero remote D1 writes)

Artifacts:
- `scripts/phase2/build_slim_v2.py` builds `/tmp/slim-v2.sqlite` (28 MB local) from the
  local canonical seed and prints exact row / rowsWritten / asset-file counts.
- `scripts/phase2/verify_slim_v2.py` runs EXPLAIN QUERY PLAN + `.scanstats`,
  the FTS incremental-delete test and the FTS prefix comparison.

No Cloudflare D1 writes were performed. One read-only `SELECT sqlite_version()`
attempt on `econ-conf-corpus` was rejected by D1 (`not authorized to use function:
sqlite_version`, code 7500), so the target D1 SQLite version could not be read.

## Answers to the 5 constraints

### 1. Asset file count (Free Tier cap 20,000 files)

Planned layout with hash-bucketed authors (`512` fixed buckets, FNV-1a of slug)
and bucket-aware pagination shards (only `p2.json+` when total > 40):

| Category | Files |
|---|---:|
| authors (24,596 rows) hash buckets | **512** |
| institution page files (3,971 institutions) | 3,971 |
| institution p2+ shards (167 institutions have >40 papers) | 434 |
| edition p2+ shards (102 editions, page size 40) | 456 |
| suggestion 2-char prefix shards (618 distinct prefixes) | 618 |
| suggestion <2-char file | 1 |
| JEL pages (679 exact + 20 letter + 131 level-2) | 830 |
| JEL pagination shards p2+ | 1,207 |
| conference/series/edition/deadline/JEL-landing pages | 60 + 102 + 60 + 679 |
| misc (manifest, counts, redirects, home/legal/indices) | 6 |
| **TOTAL (individual institution pages)** | **8,936 / 20,000 (44.7%)** |
| **TOTAL (if institution pages also hash-bucketed into 256 files)** | **5,221 / 20,000 (26.1%)** |

Either layout is well below the cap; bucketing institutions as well gives more
headroom but is optional. `PayloadRepository.getAuthor(slug)` /
`getInstitution(slug)` signatures stay unchanged. Only p2+ pagination files
are emitted for lists longer than the 40-row page size.

### 2. `paper_fts` incremental deletes / prefix test

- D1 blocked `sqlite_version()`, so we deliberately chose **external-content FTS5**:
  `content='paper_search', content_rowid='id', columnsize=0`. This is supported by
  portable SQLite and stores no duplicated text; `paper_search.search_text` is the
  single source of truth.
- Incremental update verified on a copy of `/tmp/slim-v2.sqlite`:
  1. `INSERT INTO paper_fts(paper_fts, rowid, search_text) VALUES('delete', 1, old_text)`
  2. update `paper_search.search_text`
  3. `INSERT INTO paper_fts(rowid, search_text) VALUES(1, new_text)`
  Result: match `occupational` count 80 → 79, row 1 1 → 0; new unique match row 1 = 1;
  `INSERT INTO paper_fts(paper_fts) VALUES('integrity-check')` passes.
  The incremental loader must retain/read the old `search_text` before a changed
  row is replaced (same mechanism in the external-content FTS5 delete command).
- Prefix comparison (same 19,426 docs, identical match counts for all sample
  queries including `ai*`, `mit*`, `ecb*`, phrase `"monetary policy"`):

| FTS option | shadow rows | DB bytes | short-query `ai*` hits |
|---|---:|---:|---:|
| no prefix | 871 | 29,057,024 | 640 |
| `prefix='2'` | 1,012 | 29,779,920 | 640 |
| `prefix='2 3'` | 1,712 | 30,949,376 | 640 |

`prefix='2 3'` is unnecessary. `prefix='2'` costs only **+141 shadow rows**
(+~0.72 MB local) over no prefix and keeps 2-char prefix MATCH queries indexed;
keeping `prefix='2'` is recommended for short-query speed. (Autocomplete itself
is now static prefix shards and does not use D1 FTS.)

### 3. JEL 1–2 char queries (`E`, `E5`)

Plans on `paper_jel_sort (jel_code, year DESC, edition_id, title, paper_rowid)`:

- exact `jel_code = 'E52'`: `SEARCH ... USING PRIMARY KEY (jel_code=?)` 25 rows +
  25 page + 25 PK lookups = **75 rows, no temp B-tree**.
- level-2 prefix range `jel_code >= 'E5' AND jel_code < 'E6'`: searches 771 rows +
  **`USE TEMP B-TREE FOR ORDER BY` (771)**.
- letter prefix range `E..F`: searches 2,083 rows + **TEMP B-TREE (2,083)**.
- `LIKE 'E5%'`/`LIKE 'E%'` plans were worse: `SCAN paper_jel_sort` over all **19,426**
  rows + temp B-tree.
- `IN ('E50'…'E59')` also produced a temp B-tree.

Conclusion: 1–2 char JEL browsing cannot meet `<100 rowsRead` / no-temp on the
single `paper_jel_sort`. Emit **static JEL shards** (exact codes, letter and
level-2 prefix pages, plus p2+ shards only when >40 papers) for default JEL
browsing and `/api/papers?jel=…` default listing. D1 `paper_jel_sort` remains
authoritative for exact full-code filters and combined/text filters.

### 4. Preserving CTE row order / `paper_id` UNIQUE / redirect map

- Pagination query uses `FROM page CROSS JOIN paper_search p ON p.id = page.paper_rowid`
  (no outer ORDER BY). Plans confirm: `CO-ROUTINE page` → `SEARCH sort USING PRIMARY KEY`
  → `SCAN page` → `SEARCH p USING INTEGER PRIMARY KEY (rowid=?)`; no outer sort.
- **Runtime `paper_id` lookup still exists:** `get_paper_authors_detail(p_paper_ids)`
  (used by `/api/papers?authorsFor=…`, and in the golden fixtures) looks up papers
  by `paper_id` list. Keep `paper_id UNIQUE` until that endpoint is reworked.
  - With UNIQUE: total estimated writes **112,834** (+7% ⇒ **~120,732**).
  - Without UNIQUE: saves 19,426 writes ⇒ **93,408** (+7% ⇒ **~99,946**, borderline
    under 100k/day). To drop it safely, serve `authorsFor` from static
    `paper-detail/<bucket>.json` shards (e.g. 64 files) or rework the endpoint to
    use rowids/embedded payload detail. Recommended later optimization, not for
    the first v2 schema cut.
- Old URL redirect map: 3,971 `inst_…` IDs + 2,172 `ror_…` IDs map to slugs =
  **6,143 entries**, ~334 KB JSON, **1 asset file** `redirects.json`. Worker returns
  301 for legacy `/institution/<old-id-or-ror>/…` routes. Author URLs are already
  `/author/<slug>`, so no author redirect map is needed.

### 5. Caching simplifications (accepted)

- `env.ASSETS` deploys atomically with the Worker → bake `PUBLISH_ID` into the
  Worker build/env and use it as the cache-key namespace; no runtime
  `/payloads/current.json` fetch.
- Immutable long TTLs on payload/cache keys; `caches.default` only (no
  background SWR assumption). Relative CFP dates computed client-side; short
  HTML cache TTL only where relative labels are rendered.

## Slim v2 D1 seed: exact estimate

| table | rows | indexes | est. writes |
|---|---:|---:|---:|
| `paper_search` (incl. UNIQUE `paper_id`) | 19,426 | 1 | 38,852 |
| `paper_institution_sort` | 34,118 | 0 | 34,118 |
| `paper_edition_sort` | 19,426 | 0 | 19,426 |
| `paper_jel_sort` | 19,426 | 0 | 19,426 |
| **normal total** | **92,396** | | **111,822** |
| `paper_fts` shadow (`data` 532 + `idx` 479 + `config` 1) | | | **1,012** |
| **TOTAL estimated rowsWritten** | | | **112,834** |
| with +7% calibration overhead | | | **~120,732** |

Still above Free Tier 100k/day → load v2 across **2 chunked days (~56–60k/day)**
or use the $5 Paid plan. After that, incremental diff publishing only writes
changed rows.

## Query plans verified locally (SQLite 3.51)

| Query | Plan summary | rows visited | temp B-tree |
|---|---|---:|---|
| institution page, limit 25 (`national-bureau-of-economic-research`) | sort PK 25 → page 25 → PK lookup 25 | **75** | no |
| edition page, limit 25 (`aea-2026`) | sort PK 25 → page 25 → PK lookup 25 | **75** | no |
| JEL exact `E52`, limit 25 | sort PK 25 → page 25 → PK lookup 25 | **75** | no |
| JEL prefix `E5` | PK range 771 + page/lookups | 771+ | yes |
| JEL prefix `E` | PK range 2,083 + page/lookups | 2,083+ | yes |
| FTS `monetary* AND policy*` count | FTS virtual table index 0:M1, 502 hits | 502 | no |
| FTS page, limit 25 | FTS 502 + `CROSS JOIN` PK lookups 502 + sort 502 | ~1,504 | yes (bounded to hits) |

`CROSS JOIN` preserves sort order without an outer sort; FTS broad-query temp
sort is bounded by the hit set (502 vs ~80k rows baseline) and cached in
Worker Cache API.

## Step 2 day-1 load (sort tables only, no `paper_search`)

Created blue-green DB `econ-conf-corpus-v2` (id `5e74f9d3-bf52-48ba-a1e2-062c31537d4c`,
WEUR) and loaded only schema + the three sort tables:
- schema: `rows_written=11`
- `paper_institution_sort`: 34,118
- `paper_edition_sort`: 19,426
- `paper_jel_sort`: 19,426
- **new-v2 total this run: 72,981 rowsWritten**
- `paper_search` = empty, `paper_fts` = empty (deferred to day 2; estimated
  ~39,864 writes + overhead ~42.7k).

Remote verification read immediately after failed because the account had
already exceeded the Free Tier **daily row read** limit (resets midnight UTC);
no further remote queries were issued. Note also that earlier same-UTC-day
partial Phase 2 sort loads into the old `econ-conf-corpus` DB (~62,985 writes)
precede this run, so account-wide writes today are ~136k even though the v2
load itself is 72,981.


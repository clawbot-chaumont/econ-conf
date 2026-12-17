# Production serving architecture

**Role of this file:** how the finished dataset is served online. The build is
`make serve-build` (`python -m serve.build`) → `data/serve/`. Architectural decision:
ADR-030. Technical contract: `docs/spec.md` §6b.

## Two stores, one source of truth

```
data/conferences.sqlite  (canonical build store, offline pipeline replays from data/raw/)
        │  make serve-build (read-only)
        ▼
data/serve/
   postgres/  schema.sql · load.sql · verify.sql · data/*.csv   → Supabase
   json/      pre-computed aggregates + search index            → CDN
   html/      static pages                                      → CDN
```

SQLite stays the build store; Supabase is the serving store. Both use the same
`v_approved_match` boundary, so the website can never show a `review`/`rejected` or
superseded affiliation.

## What is pre-computed (materialised)

These are identical for every visitor, so they are computed once (into the `mv_*` views
and the `json/` files):

| Aggregate | JSON file | Materialised view |
|---|---|---|
| Global JEL level-1/2 baseline | `global_jel_baseline.json` | `mv_global_jel_baseline` |
| Home deadlines table | `home_deadlines.json` | `mv_conference_summary` |
| Institution summary / top conferences / JEL profile | `institutions.json` | `mv_institution_*` |
| Conference summary / top institutions / JEL profile | `conferences.json` | `mv_conference_*` |
| Similar conferences (cosine on JEL level-2 shares) | `similar_conferences.json` | computed in build |
| JEL page and JEL-by-conference ranking | `jel.json`, `jel_by_conference.json` | `mv_jel_by_conference` |
| Unified autocomplete (conference/institution/JEL/author) | `search_index.json.gz` | `pg_trgm` indexes |

## What stays live (indexed SQL)

Combinatorial filters and row-level drill-downs are not materialised (they explode):

1. Multi-filter paper search (conference × JEL × author × country × text).
2. "Where else did this author present?" (author drawer).
3. Multi-JEL intersections (e.g. `E52 AND G21`).
4. Free-text keyword filter inside a page (`plainto_tsquery`).
5. Co-authorship / cross-institution overlap.
6. Institution A vs. B: charts from `mv_institution_*`, live query only for shared
   papers.

## Deploying to Supabase

```bash
make serve-build                         # writes data/serve/
psql "$SUPABASE_DB_URL" -f data/serve/postgres/schema.sql
cd data/serve/postgres && psql "$SUPABASE_DB_URL" -f load.sql   # \copy from data/*.csv
psql "$SUPABASE_DB_URL" -f verify.sql
```

- `load.sql` uses `\copy` (client-side) so no server-side file access is needed.
- `institution_alias` loads with `ON CONFLICT DO NOTHING`: SQLite allowed case-variant
  duplicates that `citext` merges; the build now blocks new cross-institution variants.
- Refresh the materialised views after any reload:
  `REFRESH MATERIALIZED VIEW CONCURRENTLY mv_institution_summary;` (etc.).
- Expose only the `v_*` and `mv_*` objects to the anon key; the base tables are never
  queried directly by the website.

## Edge Functions

The `supabase/functions/` directory holds the Deno Edge Functions. They are not part of
the SQLite→Postgres bundle; deploy them with the Supabase CLI after `supabase login`:

```bash
supabase functions deploy wrapped-card --project-ref weyuadbzizjiqolgzprc --yes
```

`wrapped-card` renders the 900×600 "Conference Wrapped" share card for an edition
(`/functions/v1/wrapped-card?series=pdfm&year=2026`) with `satori` + `resvg-wasm` and
serves `Cache-Control: public, max-age=86400, s-maxage=86400`. The edition page uses it as
its `og:image` / `twitter:image` so link previews show the card. Each request reads
`get_conference_wrapped(p_series, p_year)` (migration `0047`) so the card always reflects
the current indexed programme; the page appends `?v=<last_updated>` to bust the CDN when an
edition is re-indexed. Fonts (`.ttf`, via the Google Fonts static CDN) and flags
(`flagcdn.com/w40/{iso2}.png`, embedded as base64 data URIs) are cached per warm isolate.

**Deploying DDL to this project.** The remote database was initialised from a differently
named, timestamped migration history, so `supabase/migrations/0001…0051` are *not* tracked
remotely and `supabase db push` would try to re-apply all of them. Apply a single new
migration out-of-band instead — either `psql "$SUPABASE_DB_URL" -f <file>` or, with a
personal access token, the Management API run-query endpoint:

```bash
curl -X POST "https://api.supabase.com/v1/projects/weyuadbzizjiqolgzprc/database/query" \
  -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H "Content-Type: application/json" \
  --data-binary @<(jq -Rs '{query: .}' < supabase/migrations/0047_conference_wrapped.sql)
```

Migration `0047` (the `get_conference_wrapped` RPC) and the `wrapped-card` function are
already deployed to the project.


## CDN

`data/serve/json/` and `data/serve/html/` are static, content-hashed and safe to cache
for a long time. `manifest.json` lists every file's sha256 and size for cache-busting.

## Determinism and gates

- `serve-check` (`tests/test_serve.py`) asserts the PostgreSQL DDL is free of SQLite-only
  constructs (`group_concat`, `strftime`, `PRAGMA`), that the bundle and JSON are
  deterministic across two runs, and that the approved-only data reaches every output.
- No network, LLM or database writes are performed by the build.

## Cloudflare D1 (Workers corpus)

The Workers read a D1 copy of the corpus built from the same canonical SQLite file. To change
rows that are already live (corrections, additions, removals), use the row-level delta in
`docs/d1-delta-update.md` (`scripts/phase2/d1_delta.py`, ADR-037). Do not reload the whole
database: that rewrites about 200,000 rows and exceeds the free-tier daily write limit.

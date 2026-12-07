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

## CDN

`data/serve/json/` and `data/serve/html/` are static, content-hashed and safe to cache
for a long time. `manifest.json` lists every file's sha256 and size for cache-busting.

## Determinism and gates

- `serve-check` (`tests/test_serve.py`) asserts the PostgreSQL DDL is free of SQLite-only
  constructs (`group_concat`, `strftime`, `PRAGMA`), that the bundle and JSON are
  deterministic across two runs, and that the approved-only data reaches every output.
- No network, LLM or database writes are performed by the build.

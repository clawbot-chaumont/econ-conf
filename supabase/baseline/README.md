# D1 migration — Phase 0 baseline

This directory receives the **live Supabase** schema dump and golden API outputs
before any D1 schema is generated. The repo migrations (`supabase/migrations/`)
drift from the live project (see `supabase/DRIFT.md`), and the consolidated
`get_conference_edition` RPC is referenced by `web/lib/data.ts` and granted in
`0057`, but has no definition in the repo. Always capture the live database first.

## What is already in the repo

- `web/lib/repository/` — `DATA_BACKEND` repository abstraction:
  - `DATA_BACKEND=supabase` (default) uses the existing PostgREST client.
  - `DATA_BACKEND=d1` selects the D1 placeholder, which fails loudly per method
    until Phase 1/2 ports it.
- `web/scripts/capture_golden.ts` — captures representative RPC/table responses
  from the current Supabase REST API (read-only, service role). Run it while
  Supabase is reachable.
- `scripts/phase0/capture_schema.sh` + `capture_live_catalog.sql` — dumps the
  live schema, functions (including `get_conference_edition`), policies, grants,
  indexes, triggers, views and cron/role settings.
- `scripts/phase0/d1_fts_smoke.sql` — early D1 SQLite/FTS5/JSON/UPSERT probe.

## Exact commands to run

Prerequisites: `pg_dump` and `psql` (e.g. `brew install libpq` and add
`/opt/homebrew/opt/libpq/bin` to `PATH`), plus the Supabase **database
connection string** (pooler/direct URL with password, not the service-role key).

```bash
cd /Users/antoine/Projects/conferences2/econ-conf

# 1. Live schema + catalog capture (read-only)
export SUPABASE_DB_URL='postgresql://postgres.weyuadbzizjiqolgzprc:<PASSWORD>@<pooler-host>:5432/postgres'
scripts/phase0/capture_schema.sh

# 2. Explicit missing-function capture (also saved by step 1)
psql "$SUPABASE_DB_URL" -At -c "
  SELECT pg_get_functiondef(p.oid) || ';'
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'get_conference_edition';" \
  > supabase/baseline/live/get_conference_edition.sql

# 3. Golden outputs from PostgREST (requires reachable Supabase + web/.env.local)
node --env-file=web/.env.local web/scripts/capture_golden.ts
# If Supabase is temporarily unavailable, record failures without stopping:
# node --env-file=web/.env.local web/scripts/capture_golden.ts --allow-errors
```

`capture_schema.sh` writes to `supabase/baseline/live/`:

| File | Contents |
|---|---|
| `00_schema_public_extensions.sql` | `pg_dump --schema-only` for `public` + `extensions` (policies included) |
| `00_schema_full.sql` | Full database schema dump without privileges |
| `01_extensions.txt` | Installed extensions (`citext`, `pg_trgm`, `pg_cron`, `pg_net`) |
| `02_tables.txt` | Relations + RLS flags + approximate row counts |
| `03_columns.txt` | All column definitions/types/defaults/identity |
| `04_constraints.txt` | PK/FK/unique/check constraints |
| `05_indexes.txt` | All index definitions |
| `06_views.txt` | View and materialized-view definitions |
| `07_functions.sql` | Every `public` function definition (`pg_get_functiondef`) |
| `08_functions_meta.txt` | Function signature, security definer, volatility, config, ACL |
| `get_conference_edition.sql` | Explicit definition of the live-only RPC |
| `09_policies.txt` | All RLS policies |
| `10_grants.txt` | Table/view/matview/sequence grants |
| `11_function_grants.txt` | Function execute grants |
| `12_triggers.txt` | Non-internal triggers |
| `13_cron_and_roles.txt` | Cron jobs and role settings |

`capture_golden.ts` writes `supabase/baseline/golden/*.json` plus
`manifest.json` (sha256 + byte size per case). It covers every RPC called by
`web/lib/data.ts` and the edge functions, table snapshots, and the live-only
`get_conference_edition`.

## D1 capability smoke test (Phase 1, early)

After creating the D1 database (`DB_CORPUS`):

```bash
cd web
npx wrangler d1 execute econ-conf-corpus --remote --file ../scripts/phase0/d1_fts_smoke.sql
```

It validates SQLite version, JSON1, FTS5 basic + trigram tokenizer, folded
`LIKE`, and `UPSERT ... RETURNING` — the capabilities `search_papers`,
`search_entities`, and the alert tables depend on. If FTS5 trigram is missing,
fall back to precomputed folded columns + indexed n-gram/prefix tables.

## Safety rule for D1 (Phase 1)

Keep user/write tables **completely separate** from the corpus refresh:

- `DB_CORPUS` — serving corpus tables + precomputed `mv_*` tables; refreshed by
  the publish pipeline (`make serve-build` + D1 loader), can be wiped/replaced.
- `DB_ALERTS` — `subscribers`, `alert_logs`, `correction_requests`,
  `rate_limits`; only migrated/backed up, never touched by corpus refresh.

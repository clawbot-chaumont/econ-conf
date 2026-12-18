# econ-conf-corpus-v2 migrations

D1 migrations for the slim serving database `econ-conf-corpus-v2`
(`5e74f9d3-bf52-48ba-a1e2-062c31537d4c`). Every migration has a paired
`.down.sql` that only removes objects introduced by that migration; existing
tables, columns and indexes are never dropped or renamed.

Apply a migration with the cf CLI against the **v2** database id. `0002`
(`paper_listing_totals`) was applied during the Dec 15 incident; `0001` builds
~73k index rows and should be applied on a fresh daily write-budget window (the
runtime is correct before it: the WITHOUT ROWID PKs already cover the listing
order and static counts/totals fall back safely).

```bash
cf d1 query 5e74f9d3-bf52-48ba-a1e2-062c31537d4c \
  --sql "$(cat web/migrations/corpus-v2/0001_listing_covering_indexes.sql)"
```

Revert:

```bash
cf d1 query 5e74f9d3-bf52-48ba-a1e2-062c31537d4c \
  --sql "$(cat web/migrations/corpus-v2/0001_listing_covering_indexes.down.sql)"
```

Free-tier D1 allows 100k rows written per day. `0001` builds ~73k index rows;
`0002` builds ~15k total rows. If the writes are split across days, the runtime
falls back to cached counts / covering-table lookups until `0002` is applied.

`0003_filter_sort` (ADR-039) builds about 73k rows. Apply it on a day with no other writes:

```bash
.venv/bin/python scripts/phase2/d1_delta.py migrate web/migrations/corpus-v2/0003_filter_sort.sql
```

The web Worker is correct without it: filtered listings fall back to the previous queries.

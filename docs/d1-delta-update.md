# Incremental update of the Cloudflare D1 corpus

**Role of this file:** runbook for changing the live Cloudflare D1 corpus
(`econ-conf-corpus-v2`, the database bound as `DB_CORPUS` for the web and API Workers)
without a full reload. Decision: ADR-037. Tool: `scripts/phase2/d1_delta.py`.
Background on the serving stores: `docs/serve.md`. Quota incident: `docs/d1-quota-incident.md`.

## When to use it

Use it when a few rows are wrong, missing or obsolete in the live corpus: an affiliation
correction, a new paper, a paper removed from the canonical build. Do **not** wipe or
recreate the database for this; see "Why not a full reload" below.

The live database was last updated on 2026-12-17 with 2,634 row operations (146 corrected
papers, 144 SFS papers replaced). That is the reference case for this runbook.

## Pipeline

```
data/conferences.sqlite          canonical build (the only source)
   │  .venv/bin/python web/scripts/d1_make_seed.py          → workers/api/src/corpus/seed.sqlite
   │  .venv/bin/python scripts/phase2/build_slim_v2.py      → /tmp/slim-v2.sqlite   (slim tables)
   │  .venv/bin/python scripts/phase2/d1_delta.py <step>    → live D1, by row
   ▼
econ-conf-corpus-v2 (remote)
```

The static payloads under `web/public/payloads/v1/` are generated from the seed
(`generate_static_tables.py`, `generate_rpc_payloads.ts`). They are served by the web
Worker, so they reach users only after a web deploy. They are not part of the D1 delta.

`d1_make_seed.py` must read `data/conferences.sqlite`. Do not point it at
`data/serve/supabase/live.sqlite`: that is a stale snapshot of an older canonical build.

## Steps

Run from the repository root. Set the token in the shell only, never in a file:

```bash
export CLOUDFLARE_API_TOKEN=...          # wrangler login is not needed when this is set

.venv/bin/python web/scripts/d1_make_seed.py
.venv/bin/python scripts/phase2/build_slim_v2.py
.venv/bin/python scripts/phase2/d1_delta.py delta      # slim build vs mirror, no D1 reads
.venv/bin/python scripts/phase2/d1_delta.py rehearse   # replays the parts on a copy of the mirror
.venv/bin/python scripts/phase2/d1_delta.py apply      # checks the affected rows, then writes
.venv/bin/python scripts/phase2/d1_delta.py verify     # re-reads those rows, updates the mirror
```

Then change `DATA_VERSION` in `web/cloudflare.config.ts` and deploy the web Worker (with
regenerated static payloads if needed). Without this, cached pages stay up to seven days old.

The mirror is `data/d1-delta/mirror.sqlite`, a local copy of the live tables.

- **First time:** `d1_delta.py init-mirror` copies `rehearsal.sqlite`, the expected state after
  the last update. It reads nothing from D1.
- **`delta`** writes SQL parts in the order FTS deletes → deletes → updates → inserts → FTS
  inserts. A corrected title or author name deletes the old FTS text and inserts the new one.
  It warns above 90,000 writes; split the parts across days in that case.
- **`rehearse`** must print `rehearsal matches the slim build` before `apply` will run.
- **`apply`** stops if a row it is about to change differs from the mirror. Rerunning skips
  finished parts. Never rerun a part by hand: FTS `'delete'` commands are not idempotent.
- **`verify`** must pass before the next `delta`.
- **Schema change:** `d1_delta.py migrate web/migrations/corpus-v2/<file>.sql` applies it to
  live and to the mirror.
- **Mirror in doubt** (manual edit, failed run): `d1_delta.py pull` rebuilds it, paged by key.
  It reads each row once (about 170k reads).

## Rules the tool relies on

- **Stable ids.** A paper keeps its live `paper_search.id`, which is also its key in the
  sort tables and FTS. New papers get ids above the live maximum. Never copy the
  builder's ids: the slim builder numbers rows by position, so one insertion renumbers
  about 17,700 papers and forces a rewrite of every sort table and FTS row.
- **FTS deletes need the old text.** A removed or re-keyed paper is deleted from
  `paper_fts` with `'delete'` and the exact `search_text` already stored live.
- **No `INSERT OR IGNORE` on existing data.** It silently keeps stale rows. Updates are
  explicit `UPDATE` statements, and the drift check guards them.
- **Budget.** Free tier: 100,000 rows written per day. The reference delta wrote 2,634.

## Limits (the tool stops or does not cover these)

- The drift check covers only the rows a delta changes; `pull` checks everything.
- Only `paper_search`, `paper_edition_sort`, `paper_jel_sort`, `paper_institution_sort`,
  `paper_filter_sort` and `paper_listing_totals` are diffed. Anything else in the slim build is not updated.
- The slim builder and the seed script write to fixed `/tmp` paths
  (`/tmp/slim-v2.sqlite`). This is a project convention; the delta tool reads that path
  by default (`--slim` overrides it).
- Author slugs: 158 of 42,567 author entries have no slug, in both live and the slim
  build. This predates the update and is not fixed by it.
- The legacy `econ-conf-corpus` database and `econ-conf-alerts` are not touched.

## Why not a full reload

- The loader uses `INSERT OR IGNORE`, so a reload does not correct existing rows unless
  the tables are wiped first.
- Wiping and re-importing rewrites about 200,000 rows (sort tables, FTS, every paper).
  That spans several days of the free-tier quota, and the live site serves partial data
  in the meantime.
- Recreating the database changes its ID, which means redeploying the web and API
  Workers, and the export-based backup fails on FTS5 tables.

## Not covered by this runbook

- The web Worker's static payloads (`web/public/payloads/v1/`): regenerate them from the
  seed, then deploy the web Worker. Both are separate, user-approved steps.
- Supabase (`docs/serve.md`): `make serve-build` output is loaded there separately.

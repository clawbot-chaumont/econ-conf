# `serve/` — production materialisation for the online site

**Status:** implemented. Run `make serve-build`; `make serve-check` covers it.

**Role of this package:** turn the canonical SQLite database (`data/conferences.sqlite`)
into everything the public website serves: a PostgreSQL (hosted, e.g. managed
Postgres) schema plus
ready-to-serve, content-hashed JSON and static HTML for a CDN.

This is a **build/output stage**, not part of the collect → extract → normalize → app
pipeline. It reads SQLite read-only and never writes back. Running it is one command:

```bash
make serve-build                 # Postgres bundle + JSON + HTML into data/serve/
make db-export-postgres          # only the Postgres DDL + COPY data bundle
```

## What it produces

| Path | What | Served by |
|---|---|---|
| `data/serve/postgres/` | `schema.sql` (tables, `citext`, triggers, `v_*` views, `mv_*` matviews), `load.sql`, `data/*.csv` (COPY-ready) | one-time SQL migration + load |
| `data/serve/json/*.json` | Pre-computed aggregates (global JEL baseline, per-institution, per-conference, JEL pages) + gzipped search index | CDN / object store |
| `data/serve/html/` | Static HTML for home, institution, conference and JEL pages | CDN / object store |
| `data/serve/manifest.json` | SHA-256 + row counts for every artefact | cache-busting, integrity |

## Rules

- Only approved affiliations (`affiliation_match.status IN ('auto','confirmed')`, not
  superseded) reach any output — the same `v_approved_match` boundary as the CSV export.
- Every JSON/HTML file is deterministic: two runs on the same database produce
  byte-identical files (no wall-clock timestamps inside content; timestamps live only in
  the manifest).
- No network, no LLM, no writes to the canonical database.
- JEL level-1 is the letter (`letter`); level-2 is `letter || substr(code, 2, 1)`.

See `docs/serve.md` for the serving architecture and ADR-030 in `docs/decisions.md`.

## Acceptance

- `make serve-build` writes a PostgreSQL bundle, pre-computed JSON and static HTML that
  obey the approved-only rule.
- The PostgreSQL DDL contains no SQLite-only constructs (`group_concat`, `strftime`,
  `PRAGMA`).
- Two runs on the same database produce byte-identical output.
- `pytest tests/test_serve.py` passes offline.

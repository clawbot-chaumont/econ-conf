# econ-conf — economics conference presentation tracker

**Role of this file:** project overview, quick start and documentation map. The
detailed target and acceptance model are in `PROJECT_GOAL.md`; live task status is in
`TODO.md`; technical design and schema are in `docs/spec.md`.

## What it does

Answer, for an institution and a year:

> Which papers did researchers affiliated with institution X present at tracked
> economics conferences, and where?

The read-only app returns conference edition, session, paper, authors and
affiliations. The engineering value is the pipeline behind it: every record is
traceable to captured source bytes, rebuilds are replayable, and heterogeneous
program formats are normalised into one append-only schema.

Primary users are academic and institutional economists; the first pilot users are
the owner's colleagues.

## Status at a glance (2026-12-07)

- **54 registered editions:** 52 `extracted`, 0 `collected`, 2 `gone`.
- **9,125 papers**, 2,673 sessions and 18,624 author rows in SQLite.
- **17,081 non-empty affiliation occurrences**, all resolved to a current match;
  1,543 author rows have no affiliation in the source.
- **19,264 current matches:** 18,945 `auto` and 319 `review` (122 distinct strings);
  1,584 ROR-matched and 1,168 local-unmatched institutions are kept rather than
  guessed.
- **8 CSV tables + `manifest.json`** exported (incl. `paper_jel.csv`); the current
  manifest contains 72,414 rows and matches the final database.
- **All 9,125 papers are JEL-classified by the model** (9,007 `typesafe-ai/jev`,
  118 `pplx-decider-v1.3`); no rule-based placeholder codes remain.
- **Production bundle in `data/serve/`:** Supabase PostgreSQL schema + COPY data,
  pre-computed JSON and static HTML for the CDN (`make serve-build`, ADR-030).
- Remaining work and owner inputs are listed in `TODO.md`.

The database is the authority for edition status, not the status column in
`registry/conferences.yaml`; use `make status-report` to reconcile.

## Quick start

```bash
make install     # create .venv and install dev extras
make verify      # full project gate (lint, tests, build, coverage, all stage checks)
make web         # launch the Next.js site (web/) on localhost:3000
```

The app expects a populated `data/conferences.sqlite`. A fresh clone is checked with
`make install && make verify`; the test suite is offline and does not require network
access.

## Documentation map

| File | Use it for |
|---|---|
| `README.md` | This entry point: what the project is, quick start, where everything lives. |
| `PROJECT_GOAL.md` | The vision, scope, delivery phases, acceptance model and definition of done. |
| `TODO.md` | The only live progress list: what is done, active, blocked and next. |
| `CLAUDE.md` | Working card for coding agents: commands, boundaries, conventions, pitfalls. |
| `docs/spec.md` | Technical contract: architecture, schema, storage, stage interfaces. |
| `docs/serve.md` | Production serving: Supabase PostgreSQL, pre-computed JSON/HTML. |
| `docs/d1-delta-update.md` | Runbook: row-level updates of the live Cloudflare D1 corpus (`scripts/phase2/d1_delta.py`, ADR-037). |
| `docs/decisions.md` | Architecture decision log (ADR-001…ADR-025) and owner decisions. |
| `docs/ror-validation-2026-12-06.md` | Random ROR matching audit and corrected cases. |
| `<package>/README.md` | Short contract for `schema/`, `collect/`, `extract/`, `normalize/`, `app/`. |
| `legacy/README.md` | What the frozen pre-refactor code contains and why it is read-only. |

Read order for a new session: `PROJECT_GOAL.md` → `TODO.md` → `CLAUDE.md` → the
package README for the code you will touch.

## Repository layout

```
registry/   conferences.yaml: the sole human-editable conference list
schema/     data model, migrations, views, CSV export
collect/    download and archive raw sources (network boundary)
extract/    raw files -> sessions, papers and authors (offline)
normalize/  raw affiliations -> ROR or flagged local institutions (offline)
app/        read-only Streamlit interface and query layer
serve/      production build: PostgreSQL schema, pre-computed JSON and static HTML
data/       raw archive, SQLite DB, program copies, exports (not versioned)
tests/      unit/integration tests and frozen baseline fixtures
docs/       spec, decision log and focused reports
legacy/     frozen pre-refactor implementation (read-only reference)
```

## Why are there several `README.md` files?

There is only **one top-level project README** (this file). The other
`README.md` files are intentionally local:

- `schema/`, `collect/`, `extract/`, `normalize/` and `app/` each document that
  package's contract, acceptance criteria and commands;
- `registry/README.md` documents how to edit conference metadata;
- `legacy/README.md` explains the frozen snapshot and what not to run.

Generated cache files such as `.pytest_cache/README.md` are not project
documentation; they are gitignored and safe to delete.

They are not alternative project plans and must not restate the roadmap. Project-level
direction belongs in `PROJECT_GOAL.md`, live status in `TODO.md`, and agent procedure
in `CLAUDE.md`.

## Data and outputs

- `data/raw/<edition>/` — immutable, content-addressed source bytes plus metadata.
- `data/programs/<edition>/` — readable program PDFs and sidecars.
- `data/conferences.sqlite` — the local database (WAL mode; read-only for the app).
- `data/exports/` — seven CSV tables and a hashed `manifest.json`.
- `data/conferences/` — frozen legacy per-conference output, used as reference only.

All generated data is local and gitignored. The versioned sources of truth are
`registry/conferences.yaml`, `schema/migrations/`, the code and the tests.

## Scope boundary

V0 is local-only and single-user-friendly: SQLite, CSV export and a minimal Streamlit
page with an optional shared password. Accounts, payments, scheduled crawls, cloud
sync, LLM-dependent matching and a production front end are out of scope until the
owner asks for V1. See `PROJECT_GOAL.md` for the current delivery phases.

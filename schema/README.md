# `schema/` — data model and migrations (Stage 0)

**Status:** skeleton. First code to be written; every other stage imports it.

## Responsibility

- Own the SQLite schema described in `docs/spec.md` §6.
- Own ordered migrations in `migrations/` (`0001_init.sql`, …) and
  `migrate.py` which applies them and records them in `schema_migration`.
- Provide the connection helper that enforces `PRAGMA foreign_keys = ON` and
  offers a read-only URI for the app and tests.
- Provide typed record definitions (dataclasses or pydantic) matching the tables.

## Rules

- Append-only tables never receive `UPDATE` or `DELETE`; install triggers that abort.
- Current-state mutations go through helpers that also write `audit_event`.
- `NULL` means "not present in the source"; never substitute a guess.
- Migrations are append-only too: never edit an applied migration, add a new one.

## Acceptance (owner criteria, README §4 Stage 0)

1. `schema.migrate` creates `data/conferences.sqlite` from an empty file.
2. An example series → edition → raw_file → session → paper → paper_author →
   affiliation_match can be inserted and joined back to `raw_file.sha256`.
3. `UPDATE`/`DELETE` on `paper` abort; re-running migrations is idempotent.
4. `docs/spec.md` matches the implemented columns.

## Do not

- Do not parse program content or touch the network here.
- Do not import `collect/`, `extract/`, `normalize/` or `app/`.

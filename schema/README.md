# `schema/` — data model and migrations (Stage 0)

**Status:** implemented (Stage 0). `0001_initial.sql` plus the migration runner,
connection helpers, audit helpers and rebuild are covered by `tests/test_schema.py`.

## Responsibility

- Own the SQLite schema described in `docs/spec.md` §6.
- Own ordered migrations in `migrations/` (`0001_initial.sql`, …) and
  `migrate.py` which applies them and records them in `schema_migration`.
- Provide `db.connect()`: `PRAGMA foreign_keys = ON`, WAL for writable connections and
  a `mode=ro` URI for the app and tests.
- Provide `audit.py` helpers for edition/institution mutations; SQL triggers append
  the corresponding `audit_event` rows.
- Provide `rebuild.py`: wipe the database file and replay migrations (raw archive is
  never touched).

## Rules

- Append-only tables never receive `UPDATE` or `DELETE`; install triggers that abort.
- Current-state mutations go through helpers that also write `audit_event`.
- `NULL` means "not present in the source"; never substitute a guess.
- Migrations are append-only too: never edit an applied migration, add a new one.

## Acceptance (owner criteria, README §4 Stage 0)

1. `schema.migrate` creates `data/conferences.sqlite` from an empty file and records
   each applied migration in `schema_migration`; a rerun is a no-op.
2. An example series → edition → raw_file → session → paper → paper_author →
   affiliation_match can be inserted and joined back to `raw_file.sha256`.
3. `UPDATE`/`DELETE` abort on every append-only table; a changed applied migration is
   rejected.
4. Edition/institution current-state mutations append to `audit_event`.
5. `PRAGMA foreign_key_check` is empty; a `mode=ro` connection cannot write.
6. `schema.rebuild` wipes the database and replays migrations to an identical schema.
7. `docs/spec.md` matches the implemented columns.

## Commands

```bash
make db-migrate     # python -m schema.migrate
make db-rebuild     # python -m schema.rebuild
make schema-check   # pytest -q tests/test_schema.py
```

## Do not

- Do not parse program content or touch the network here.
- Do not import `collect/`, `extract/`, `normalize/` or `app/`.

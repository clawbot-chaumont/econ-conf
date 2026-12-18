# CLAUDE.md — coding-agent working card

**Role of this file:** how to work safely in this repository. It does not repeat the
vision (`PROJECT_GOAL.md`), the technical design (`docs/spec.md`) or live task status
(`TODO.md`). Read those first; use this card while editing.

## Absolute priority: minimise Cloudflare D1 reads

This comes first whenever you modify or **run** anything here. The free plan allows 5M rows
read per day; past that, search fails until 00:00 UTC (it happened on 2026-12-17).

- Before running anything against live D1 (scripts, queries, tests, `curl` probes of
  econwip.eu), estimate its rows read, say so, and prefer a local copy
  (`/tmp/slim-v2.sqlite`, the delta mirror, miniflare).
- Never read a whole table or page with `OFFSET`. Look rows up by key.
- A new or changed query needs `EXPLAIN QUERY PLAN` and a measured `meta.rows_read`; its
  cost should follow the rows returned or matched, not the table size.
- Data changes only on publish: serve static payloads or cache instead of querying.
- Check with `web/scripts/verify-zero-d1.mjs` (local) that static pages make 0 D1 queries.
- Never turn a failed query into an empty result or cache it. Details: ADR-039.

## Read before changing code

1. `PROJECT_GOAL.md` — scope, phases and definition of done.
2. `TODO.md` — the only live progress list; pick work from there.
3. `docs/spec.md` — schema and stage contracts for the area you will touch.
4. The package `README.md` (`schema/`, `collect/`, `extract/`, `normalize/`, `app/`, `serve/`)
   for local acceptance criteria and commands.
5. `docs/decisions.md` before reopening an owner decision.

If a request conflicts with `PROJECT_GOAL.md` or an accepted ADR, flag the conflict
and ask; do not silently weaken a gate.

## Non-negotiable rules

1. Raw data is immutable: never modify or delete anything under `data/raw/`.
2. Derived records are append-only: rescans insert new rows/versions; never update or
   delete existing session, paper, author, run or match rows.
3. Collection never parses; extraction never uses the network. Keep the package
   boundaries enforced by `tests/test_layout.py`.
4. A rebuild from raw archives must reproduce identical canonical output; no uncached
   LLM or network dependency.
5. Every derived row links to its `raw_file_id`; every raw file links to URL, capture
   time and sha256.
6. Never publish an uncertain institution match silently. Low-confidence matches are
   `review`; the app and views expose only `auto`/`confirmed` and non-superseded rows.
7. Never invent data. Missing source fields stay `NULL`; extracted text must be
   verifiable against the raw source.
8. Respect sources: robots.txt, terms, rate limits and honest identification. A
   forbidden source is `gone` with evidence, not bypassed.
9. `legacy/` and the applied `0001_initial.sql` baseline are read-only. Add new code or
   a new migration instead.
10. Do not lower a paper minimum, accuracy threshold or coverage floor without a new
    hand count and an ADR.

## Workflow

1. Pick one item from `TODO.md`; keep its acceptance ID in the branch/commit notes.
2. Read the relevant package contract and existing tests.
3. Write or update the test that defines correctness before implementation.
4. Implement in the smallest coherent change; never edit `legacy/`.
5. Run the per-change gate, then the specific stage gate if you touched a database,
   extractor, matcher or export.
6. Update `TODO.md` immediately with what changed and what remains.
7. Record architectural choices in `docs/decisions.md`; update `docs/spec.md` when the
   schema or contract changes.

## Commands

```bash
make install        # create/use .venv and install dev extras
make check          # per-change gate: lint + all tests + package build
make test           # full pytest suite
make lint           # ruff, zero errors
make coverage       # final coverage gate (>= 80% overall)
make verify         # final project gate: check + coverage + all stage checks

make registry-check # YAML registry invariants
make data-audit     # frozen dataset baselines
make schema-check   # migrations, triggers, audit, rebuild
make stage1-check   # registry sync, raw registration, terminal status
make stage2-check   # Document contract, persistence, extraction evidence
make stage3-check   # ROR matching, review policy, accuracy fixtures
make stage4-check   # approved-only views and export
make app-check      # read-only query layer
make export-check   # regenerate and verify CSV + manifest
make serve-check    # serving-build tests

make db-migrate     # apply migrations
make db-rebuild     # wipe and rebuild the DB schema
make status-report  # reconcile extracted statuses with DB evidence
make web            # launch the Next.js site (web/) on localhost:3000
make serve-build    # production bundle: PostgreSQL DDL/COPY + JSON + static HTML
```

Optional extras: `pip install -e '.[collect]'`, `.[extract]`, `.[normalize]`,
`.[app]`. Playwright also needs `playwright install chromium`.

## Boundaries and conventions

- `collect/` is the only package allowed to use the network. `extract/`,
  `normalize/` and `app/` must stay offline; `app/` opens SQLite with `mode=ro`.
  `web/` (the live site) is a separate server-side consumer that reads Supabase, not
  SQLite, and never writes to either store.
- IDs are deterministic content hashes, never list positions or timestamps.
- Timestamps are UTC ISO-8601; missing values are `NULL`.
- Preserve `affiliation_raw` verbatim; store method, confidence, evidence and
  supersession for every match.
- Do not port the legacy `split_affiliations`: it created 383 false splits (ADR-014).
  Split only on unambiguous separators and known-institution conjunctions.
- Keep the V0 scope in ADR-024: occurrence-level `paper_author`; no `person`,
  `participation` or Parquet.
- Use the local ROR v2.16 snapshot; no ROR download at runtime (ADR-025).
- `registry/conferences.yaml` is the sole conference list; never read the retired
  workbook.
- Tests must be offline, deterministic and use real archived fixtures where possible.

## Owner constraints that change implementation choices

- **Two stores**: SQLite (`data/conferences.sqlite`) is the canonical offline build
  store; Supabase is the live serving store read by `web/`. The offline pipeline
  (collect → extract → normalize → classify) writes only SQLite; publishing is a
  separate step (`make serve-build` → `data/serve/postgres/`, then load into Supabase
  and `REFRESH MATERIALIZED VIEW` on the `mv_*` views — see `docs/serve.md`). Do not
  edit Supabase out of band; regenerate from the canonical build instead.
- `settings.default_year: 2025`; registered editions are mostly 2026, plus
  `ec2-2025`.
- Confirmed mappings: Dauphine is `https://ror.org/052bz7812`; Banque de France is
  `https://ror.org/0088v6m32`; ACPR belongs to Banque de France.
- ConfTool collection is authorized only for EFA unless a new owner authorization is
  recorded in an ADR.
- Unmatched affiliations stay visible as flagged local institutions; they are not
  dropped or silently merged.

## Pilot editions

Validate every pipeline-wide change against these three:

| Pilot | Registry id | Family |
|---|---|---|
| AFSE 2026 | `afse-2026` | sciencesconf (PDF/HTML) |
| AEA/ASSA 2026 | `aea-2026` | custom JavaScript-rendered |
| EEA 2026 | `eea-2026` | static HTML (Drupal) |

All registered editions must remain terminal at the end; the pilots are the minimum
regression set, not the full delivery scope.

## Known pitfalls

- `data/conferences/` is frozen legacy output, not the new raw archive.
- The database, not the registry YAML, is the authority for `extracted` status after
  reconciliation.
- The export manifest must be regenerated after normalization changes; a stale
  manifest is not evidence.
- Review counts change as aliases/overrides are added; always query the DB or run
  `make stage3-check` rather than trusting a prose count.
- A comma string can describe one institution plus a location. Do not split
  `Miami University, Ohio` or `Queen's University, Kingston` into separate
  institutions.

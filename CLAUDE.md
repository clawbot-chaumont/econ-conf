# CLAUDE.md — session start card

> Read `README.md` (the owner's plan), `PROJECT_GOAL.md` (definition of done and
> acceptance ids) and `docs/spec.md` before coding.
> If anything here conflicts with `README.md`/`PROJECT_GOAL.md`, flag the conflict and ask the owner.

## Mission

Answer: **"For institution X, which papers did its researchers present at economics
conferences, and where?"** — papers, authors, session, conference edition, year.

First users: the owner's colleagues (pilot). The hard part is the pipeline
(traceability, replayability, tolerance to messy sources), not the UI.

## Non-negotiable rules (violating one is a bug, even if tests pass)

1. Raw data is immutable — never modify or delete an archived raw file.
2. Structured data is append-only — a rescan creates new records, never overwrites.
3. Collection never parses; extraction never touches the network.
4. Rebuilds from raw archives must reproduce identical results (LLM calls cached by hash).
5. Every structured record links to URL, capture timestamp and raw file id.
6. Low-confidence institution matches go to a review queue, never silently published.
7. Never invent data — missing fields are `null`, extraction is verifiable against raw text.
8. Respect sources: robots.txt, rate limits, honest crawler identity. Never bypass a
   forbidden source. In autonomous mode, mark that edition `gone` with evidence
   (ADR-016), log the decision, and continue; ask the owner only outside autonomous
   mode.

## Repository layout (current)

```
registry/conferences.yaml   human-editable registry: series + editions (44 editions, 3 pilots)
schema/                     data model + SQL migrations            [Stage 0 — next]
collect/                    registry loading, download, raw archive [Stage 1]
extract/                    raw file -> structured records          [Stage 2]
normalize/                  institution consolidation (ROR later)  [Stage 3]
app/                        minimal read-only Streamlit interface  [Stage 4]
data/                       raw archive + SQLite database (NOT versioned)
  conferences/              frozen legacy per-conference output (read-only reference)
  raw/                      new immutable raw captures (gitignored)
  conferences.sqlite        new database (gitignored)
tests/                      all new tests + frozen baselines
docs/spec.md                target design, schema proposal
docs/decisions.md           architecture decision log (ADR-001…)
legacy/                     frozen pre-refactor code and tests — never modify
```

## Current status

- **Phase 0 done**: code frozen under `legacy/`, five-folder skeleton, registry YAML,
  spec + decision log, baseline tests. `legacy/` is read-only reference.
- **ConfTool collector + extractor implemented**: `collect/conftool.py` archives
  day/session pages (owner-authorized, 1.5 s delay); `extract/conftool.py` maps each
  author to their own numbered institution. EFA 2026 re-run: 93 sessions, 243 papers,
  641 unique authors, 0 validation errors (`docs/efa-2026-conftool.md`).
- **CEPR + GDRE extractors implemented (2026-12-05)**: `extract/cepr.py` parses the
  CEPR Paris Symposium and ESSFM PDFs (owner-supplied; cepr.org is behind a Cloudflare
  challenge) into sessions/papers/authors/chairs/discussants. `extract/sciencesconf.py`
  parses GDRE 2026 from the archived `program/details` + week pages (22 sessions, 65
  papers, 0 validation errors). `collect/sciencesconf.py` best-effort archives the
  login-gated contribution pages for co-author enrichment.
- **CEPR Paris HTML path (2026-12-05)**: `collect/cepr_browser.py` renders the two
  public Paris event pages in headless Chromium past the Cloudflare challenge and
  archives them under `data/raw/ceprps-2026/`; `extract/cepr_paris_html.py` parses
  them offline into 47 sessions, 63 papers, 135 participants (0 validation errors),
  published to `data/conferences/ceprps2026/`. ESSFM was abandoned for now (ADR-018);
  the extractor and fixture remain for a future re-add.
- **Five more extractors implemented (2026-12-05)**: `extract/ecb_html.py` (ECBARC
  2026: 5 sessions/8 papers; MPRC 2026: 6 sessions/17 papers), `extract/frbsf.py`
  (ACMRF: 3 sessions/7 papers), `extract/dgf_pdf.py` (GFA/DGF programme PDF: 31
  sessions/96 papers), and `extract/paris_december.py` (PDFM: 24 sessions/78
  papers). All publish to `data/conferences/{ecbarc2026,mprc2026,ac-mfr,gfa2026,pdfm2026}/`
  with 0 validation errors and full/high affiliation coverage; registry entries set
  to `extracted`. Makefile targets `parse-{ecbarc,mprc,acmfr,gfa,pdfm}`.
- **Stage 0 done (2026-12-05)**: `schema/migrations/0001_initial.sql` implements
  `docs/spec.md` §6; `schema/migrate.py` applies ordered migrations with a checksum
  ledger; `schema/rebuild.py` wipes and replays; append-only triggers and audit
  triggers are in place; `schema/db.py` opens `mode=ro` for read-only consumers.
  `tests/test_schema.py` covers S0-01…S0-10 at 100% schema coverage.
- **Stage 1 closeout done (2026-12-05)**: `collect/conftool.py` loads the edition,
  base URL and dates from the registry; the 8 legacy `extracted` editions were
  demoted to `collected` because they have no `extraction_run`/paper rows; the DB is
  the authority for `extracted` (`collect/status.py`, `make status-report`). Current
  DB: 43 collected, 1 gone (`csra-2026`), 0 discovered. `collect/` coverage 86%.
- **V0 storage decisions (ADR-024)**: occurrence-level `paper_author` only; no
  `person`/`participation` tables and no Parquet in V0. `0002` adds paper source fields
  and a nullable `role`/`is_presenter`; Stage 4 exports CSV + `manifest.json`.
- **Stage 2 in progress (2026-12-05)**: `extract/document.py` is the shared Document
  contract; `extract/persist.py` validates and writes one `extraction_run` plus
  session/paper/author rows (failed validation writes a failed run and no partial
  rows); `extract/router.py`, `extract/adapters.py` and `python -m extract --edition`
  wire the offline family output into SQLite. DB now has 9 `extracted` editions
  (EFA, IFABS, ACMFR, CEBRA, ECBARC, GDRE, GFA, MPRC, PDFM) with succeeded runs and
  per-edition minimums in `tests/fixtures/extraction_minimums.yaml`. CEPRPS fails
  validation on one no-author paper. `make stage2-check` audits DB evidence.
- **Next**: finish Stage 2 family extraction for the remaining V0 ten and the rest of
  the registry, then Stage 3 normalization, views/export and the app.
- Stage 2/3/4 packages carry their contract; families beyond ConfTool/PDF/HTML are
  implemented offline against archived fixtures.

## Pilot editions (validate every change against these three)

| Pilot | Registry id | Legacy folder | Family |
|---|---|---|---|
| AFSE 2026 | `afse-2026` | `afse2026` | sciencesconf (PDF/HTML) |
| AEA/ASSA 2026 | `aea-2026` | `aea2026` | custom (JS-rendered) |
| EEA 2026 | `eea-2026` | `eea2026` | drupal (static HTML) |

Aliases are searchable: AEA is also known as ASSA. All 44 editions stay in the
registry; the three pilots are the only ones that must pass the full test suite.

## Owner decisions already made

- **Local only.** SQLite for the database; Supabase is abandoned (no cloud sync).
- **Python 3.11+**, `pytest` for tests, no external services required to run tests.
- Registry is YAML (human-editable) and the sole conference list; the legacy xlsx workbook was retired (ADR-017).
- `settings.default_year: 2025` — app default filter year, as instructed by the owner.
- ROR will be the canonical institution source **later**; do not download it now.
- Keep all legacy conference folders (45 on disk); do not delete legacy data. The registry tracks 44 editions (SEA/MEA/EEA_AMERICA/ESSFM excluded per ADR-018; EEP 2026 added in ADR-022).
- ConfTool collection is authorized for EFA only; `--ignore-robots` is tied to that
  permission (ADR-015) and must not be reused for another host.

## Commands

```
make install        # create/use .venv, install dev extras
make check          # per-change gate: lint + tests + build
make test           # full suite
make lint           # ruff, zero errors
make build          # sdist + wheel
make coverage       # final gate: ≥80% overall
make verify         # final gate: check + coverage + all project checks
make registry-check # registry YAML invariants
make data-audit     # legacy dataset baselines (pilots + all editions)
make schema-check   # migrations/triggers/audit/rebuild tests (0001+0002)
make stage1-check   # Stage 1 registry-sync + raw-registration + status tests
make stage2-check   # Document contract/persistence tests + DB evidence audit
make status-report  # reconcile extracted statuses and print per-edition status
make db-migrate     # apply schema/migrations to data/conferences.sqlite
make db-sync        # sync the YAML registry into SQLite (audit events)
make db-register    # register raw files and drive edition statuses
make stage1-load    # rebuild schema + registry + raw archive in one step
make db-rebuild     # wipe the DB and replay migrations
make conftool-check # ConfTool collector/extractor tests
make crawl-conftool # archive EFA 2026 (robots override, owner-authorized)
make parse-conftool # offline parse into data/outputs/efa-2026
```

Optional extras for later stages: `pip install -e '.[collect]'`,
`.[extract]`, `.[normalize]`, `.[app]`. Playwright also needs
`playwright install chromium`.

## Conventions

- IDs are deterministic content hashes (see `legacy/econ_conf/utils/ids.py` for the
  reference implementation); never positional or timestamp-based.
- Timestamps are UTC ISO-8601 (`2026-12-04T21:00:00+00:00`).
- Do not port the legacy `split_affiliations`: it produced 383 false multi-affiliations
  dataset-wide (ADR-014). Match compound names whole; split only on unambiguous
  separators and known-institution conjunctions.
- Anything under `legacy/` is read-only. Port logic into the new packages; never edit it.
- Network code belongs in `collect/` only. `extract/` and `normalize/` read local files.
- Every stage ships with tests first; report acceptance numbers, not impressions.
- When a source's terms or a schema choice is ambiguous, ask the owner.

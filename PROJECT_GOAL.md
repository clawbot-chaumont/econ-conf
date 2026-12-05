# PROJECT_GOAL.md — Definition of Done

> **Audience:** an autonomous coding agent working in this repository.
> **Authority:** `README.md` is the owner's plan. This file turns it into testable
> acceptance criteria. If they conflict, stop and record the conflict in
> `docs/decisions.md`; do not silently weaken a criterion.
> **Decision log:** the autonomous prompt's `DECISIONS.md` means `docs/decisions.md`.
> **Task list:** create and maintain `TODO.md` at the repository root.

## 0. Autonomous execution protocol

1. Read `README.md`, this file, `docs/spec.md`, `docs/decisions.md` and `CLAUDE.md`
   before changing anything.
2. Create `TODO.md` from §11, with one item per acceptance criterion or sub-task.
   Update it after every step (done / in progress / blocked + reason).
3. Work until every criterion in this file is verified. Do not ask for confirmation
   between steps.
4. After **every** change run the per-change gate:
   ```bash
   make check          # lint + full test suite + package build
   ```
   If it fails, fix and rerun. Do not move on until green.
5. Write tests for every new feature before or alongside implementation. Tests must
   be offline (no network) and deterministic.
6. Never edit `legacy/`, never delete or overwrite `data/raw/`, never weaken a test
   to make it pass. Legacy is read-only reference.
7. At the end, do a review pass: refactor, edge cases, security, performance, docs.
   Add new `TODO.md` items for anything found and complete them.
8. If blocked: choose the most reasonable assumption, record it as an ADR in
   `docs/decisions.md`, and continue. Do not bypass robots.txt, terms of service,
   licences or owner-only authorization. A forbidden source is marked terminal with
   evidence; the rest of the project continues.
9. Only call `attempt_completion` when **every** criterion in §10 is checked and
   `make verify` passes.

## 1. Mission

Answer, for an institution and a year:

> **Which papers did researchers affiliated with institution X present at tracked
> economics conferences, and where?**

The app must return every paper presented by an affiliated author at a tracked
conference edition, with conference, session, title, authors and affiliations.
The hard part is a pipeline that is traceable, replayable and tolerant of unstable,
heterogeneous sources — not the UI.

## 2. Scope and terminal states

### 2.1 Minimum finished product (README V0)

- **10 diverse editions**, one year of data, processed end to end.
- Formats covered: at least one PDF, one static HTML, one ConfTool, one
  sciencesconf/editorial-express, one JavaScript-rendered source, and one series whose
  URL changed between years.
- All stage criteria below met with measured numbers.
- App used by at least 5 colleagues (owner-collected feedback; not a code test).

### 2.2 Owner extension: the whole registry

The owner directed that **all registered editions** must be accounted for, not only
the V0 ten. At the end, every edition in `registry/conferences.yaml` has exactly one
**terminal state**:

| Terminal state | Meaning | Evidence required |
|---|---|---|
| `extracted` | Program collected and extracted; all quality gates pass | raw_file + extraction_run + rows |
| `gone` | No usable program can be obtained: removed, unreachable, robots/terms forbid collection, or program never published | `status_reason` + latest raw_file evidence + `last_scanned_at` |

`discovered`, `collected` or any `review` institution match at verification time means
the project is **not finished**. If a future program is simply not published yet, it
is `gone` with `status_reason=program_not_published` and the captured empty/placeholder
page as evidence; it is not silently skipped. SEA, MEA, EEA_AMERICA and ESSFM 2026 are
abandoned for now (ADR-018) and are not registered, so they are not required to reach
a terminal state.

### 2.3 V0 target set (minimum end-to-end)

| Edition | Family | Why it is required |
|---|---|---|
| `afse-2026` | sciencesconf (PDF/HTML) | pilot; no affiliations in source |
| `aea-2026` | custom JS (Playwright) | pilot; large program |
| `eea-2026` | static HTML (Drupal) | pilot |
| `efa-2026` | ConfTool | program published late; re-collected |
| `ifabs-2026` | ConfTool | second ConfTool; legacy shared-affiliation bug |
| `icmaif-2026` | PDF | PDF family |
| `3cmfi-2026` | editorial express | editorial-express family |
| `wfa-2026` | WFA portal | portal family |
| `nber-si-2026` | static HTML | legacy author objects stringified |
| `cea-2026` | static HTML | legacy author objects stringified |

The V0 set is a minimum, not a ceiling: all other registered editions must still reach
a terminal state per §2.2.

## 3. Non-negotiable invariants (binary)

A violation is a bug even if tests pass. Each invariant must have an automated check.

| ID | Invariant | Testable check |
|---|---|---|
| INV-01 | Raw data is immutable | Raw archive files never change; a rescan creates a new content-addressed file; test hashes all raw bytes before/after a run |
| INV-02 | Structured data is append-only | No `UPDATE`/`DELETE` on derived tables; triggers abort; rescan inserts new rows |
| INV-03 | Download and interpret are separate | `collect/` has no parsing imports; `extract/`, `normalize/`, `app/` have no network imports |
| INV-04 | Everything is replayable | Wipe derived DB, rebuild from raw, canonical output hash is identical |
| INV-05 | Everything is traceable | Every session/paper/author links to `raw_file_id` (URL, captured_at, sha256); FK check empty |
| INV-06 | No uncertain match is silent | Low-confidence affiliation matches are `review`; app exposes only `auto`/`confirmed`; review queue empty at finish |
| INV-07 | Never invent data | Missing source fields are `NULL`; extracted titles/names verified against raw text |
| INV-08 | Respect sources | robots.txt/terms checked; owner authorization recorded (ADR-015); sequential, rate-limited, honest UA |

## 4. Global acceptance gates and exact commands

This is a **Python project**. There is no `package.json`; `npm test`, `npm run lint`
and `npm run build` do not apply. The exact equivalents are:

| Purpose | Command (must pass) | Raw equivalent |
|---|---|---|
| Install / fresh venv | `make install` | `python3 -m venv .venv && .venv/bin/python -m pip install -e '.[dev]'` |
| **Per-change gate** | `make check` | `make lint && make test && make build` |
| Lint (zero errors) | `make lint` | `.venv/bin/python -m ruff check schema collect extract normalize app tests` |
| Full test suite | `make test` | `.venv/bin/python -m pytest -q` |
| Package build | `make build` | `.venv/bin/python -m build` |
| Coverage gate | `make coverage` | `.venv/bin/python -m pytest -q --cov=schema --cov=collect --cov=extract --cov=normalize --cov=app --cov-report=term-missing --cov-fail-under=80` |
| **Final gate** | `make verify` | `make check coverage registry-check data-audit docs-check schema-check conftool-check` (plus replay/app checks added in Stage 1/4) |
| Registry invariants | `make registry-check` | `pytest -q tests/test_registry.py` |
| Legacy data baselines | `make data-audit` | `pytest -q tests/test_pilot_dataset.py tests/test_dataset_snapshot.py` |
| Docs/layout contract | `make docs-check` | `pytest -q tests/test_docs_contract.py tests/test_layout.py` |
| ConfTool tests | `make conftool-check` | `pytest -q tests/test_conftool_extract.py tests/test_conftool_collect.py` |
| Schema/DB tests | `make schema-check` | `pytest -q tests/test_schema.py` |
| Migrate / rebuild | `make db-migrate`, `make db-rebuild` | `python -m schema.migrate`, `python -m schema.rebuild` |
| ConfTool collect/parse | `make crawl-conftool`, `make parse-conftool` | see `collect/README.md`, `extract/README.md` |

### 4.1 Quality thresholds

| Gate | Threshold |
|---|---|
| Test suite | 100% pass; 0 unexpected skips; new pipeline has 0 xfails |
| Lint | `ruff check` reports 0 errors |
| Build | sdist + wheel build successfully |
| Coverage | **≥ 80% statements overall**; `schema/`, `collect/`, `extract/`, `normalize/` each **≥ 75%**; `app/` ≥ 60% (UI wrappers) |
| Tests network | 0 network calls; all fixtures local |
| Determinism | Two consecutive runs produce identical canonical hashes |
| Fresh install | passes from a clean `.venv` on Python 3.11+ |
| Secrets | no credentials or service keys in the repo |

> Baseline on 2026-12-04: `make check` green, `make coverage` **69.44%**. The final
> gate is expected to stay red until Stage 0/3/4 code and tests exist. That is the
> point of the gate; do not lower the threshold.

## 5. Stage acceptance criteria

Work in stage order, but a later stage may be prototyped against a fixture without
claiming its acceptance criteria. Every criterion below needs an automated test.

### Stage 0 — Schema (`schema/`)

| ID | Acceptance criterion | Verification |
|---|---|---|
| S0-01 | `schema/migrate.py` creates `data/conferences.sqlite` from an empty file, applies ordered migrations and records them in `schema_migration` (version, checksum, applied_at) | migration test on a temp DB; rerun is a no-op |
| S0-02 | Tables exist: `series`, `series_alias`, `edition`, `raw_file`, `session`, `paper`, `paper_author`, `institution`, `institution_alias`, `affiliation_match`, `extraction_run`, `schema_migration`, `audit_event` | inspect `sqlite_master`; schema test |
| S0-03 | Every derived record has `raw_file_id` NOT NULL: `session`, `paper`, `paper_author`, `extraction_run`, `affiliation_match` | FK + NOT NULL constraints |
| S0-04 | Append-only tables abort `UPDATE` and `DELETE` (`raw_file`, `session`, `paper`, `paper_author`, `extraction_run`, `affiliation_match`) | trigger tests expecting `sqlite3.IntegrityError` |
| S0-05 | Current-state changes (`edition.status`, `institution`/alias) are recorded in `audit_event`; there is no unaudited mutation helper | audit test |
| S0-06 | `edition` records `status` ∈ {`discovered`,`collected`,`extracted`,`gone`} and a terminal reason/evidence (`status_reason`, `status_evidence_raw_file_id`) for `gone` | CHECK constraint + tests |
| S0-07 | An example series → edition → raw_file → session → paper → paper_author → affiliation_match can be inserted and joined back to `raw_file.sha256`/`storage_path` | end-to-end insert test |
| S0-08 | `PRAGMA foreign_keys=ON`; `PRAGMA foreign_key_check` returns no rows; read-only connections (`mode=ro`) cannot write | DB tests |
| S0-09 | `make db-migrate` and `make db-rebuild` exist; rebuild wipes derived tables, replays, and is tested | Make targets + test |
| S0-10 | Coverage of `schema/` ≥ 75%; migrations are never edited after being applied (new migration instead) | `make coverage`; migration ledger test |

### Stage 1 — Collection (`collect/`)

| ID | Acceptance criterion | Verification |
|---|---|---|
| S1-01 | Registry sync: all 44 series/editions load from `registry/conferences.yaml` and are inserted/updated with audit events; no hard-coded conference records | registry+DB test |
| S1-02 | Raw artifact metadata includes `source_url`, `final_url`, `captured_at`, `http_status`, `content_type`, `sha256`, `storage_path`, `byte_size`, `fetch_method`, `edition_id` | metadata schema test |
| S1-03 | Re-collecting identical bytes creates **no** new payload; changed bytes create a new payload and keep the old one; raw bytes are never modified/deleted | temp-archive tests; hash before/after |
| S1-04 | Every source is fetched sequentially with an honest UA, robots.txt check, per-host delay and exponential-backoff retries; no parallel crawl | unit tests with fake transport; code review |
| S1-05 | Unreachable/removed source → `edition.status='gone'`, `status_reason` set, evidence raw_file retained for a `robots_disallowed`, `unreachable`, `removed` or `program_not_published` outcome | status transition tests |
| S1-06 | All 44 editions are attempted at least once; each ends `collected` or `gone` with evidence; no `discovered` at final verification | registry-coverage test |
| S1-07 | V0 ten (§2.3) are collected from their real source; every remaining registered edition without a program is retried and resolved | per-edition status report |
| S1-08 | `collect/` imports no parsing library (`bs4`, `fitz`, `pymupdf`, `lxml`, `pypdf`) and does not import `extract/`/`normalize/`/`app/` | import-boundary test |
| S1-09 | `collect/` tests never hit the network; all transports are fakes/fixtures | test isolation check |
| S1-10 | Coverage of `collect/` ≥ 75% | `make coverage` |

### Stage 2 — Extraction (`extract/`)

| ID | Acceptance criterion | Verification |
|---|---|---|
| S2-01 | Contract `extract(raw_file) -> Document` validated by `schema/`; one extractor module per source family (`pdf`, `static_html`, `conftool`, `sciencesconf`, `editorial_express`, `wfa_portal`, `custom`) | contract tests per family |
| S2-02 | Extractors read only archived files; no URL fetch, socket or `collect/` import | import-boundary test; monkeypatched network raises |
| S2-03 | Every paper has a non-empty title and at least one author; every author has a non-empty name | dataset invariant test |
| S2-04 | Every author maps to their own institution(s): Conftool uses `<sup>N</sup>` markers; no paper-level institution list is copied to every author | Conftool test + all-family spot checks |
| S2-05 | If the source has an affiliation block, every author has ≥1 affiliation and zero unresolved superscripts; if the source has no affiliation block, `affiliation_raw` is `NULL` and the edition records the gap explicitly | validation report per edition |
| S2-06 | No author value is a Python-dict string (`"{'name': …"`), placeholder (`Author 1`, `TBA`, `N/A`) or HTML artefact (`&nbsp;`, `1:`); no compound institution is split on “and” | regression tests for NBER_SI, CEA, IAAE, JMA, MOFIR, IRMC, SCFICF, SWCFI, CSRA |
| S2-07 | Sessions with zero papers are allowed only for documented social/keynote sessions (coffee, lunch, reception, dinner, assembly, walk); all other empty sessions fail the run | per-edition sanity report |
| S2-08 | Every session/paper/author row is inserted with `raw_file_id`, `extractor_name`, `extractor_version`, `extracted_at`; an `extraction_run` records metrics, status and errors | DB + provenance test |
| S2-09 | Sanity checks per edition: paper count ≥ per-edition minimum, required fields present, no empty result, duplicate paper IDs = 0, duplicate titles documented | `extraction_run.status='failed'` tests |
| S2-10 | Measured on a hand-verified sample of 3–4 real sessions per V0 edition: ≥95% papers recovered and ≥98% fields correct | fixture-based accuracy report |
| S2-11 | Every raw call is deterministic; replaying the same raw file produces an identical Document (canonical hash) | replay test |
| S2-12 | All V0 ten editions extracted; every other collected edition extracted or terminally `gone` for a source-level reason (never “code failed”) | registry coverage test |
| S2-13 | Known legacy defects are not reproduced: EFA (done), IFABS shared affiliations, NBER_SI/CEA/IAAE/JMA/MOFIR dict-string authors, IRMC/SCFICF missing authors, SWCFI placeholders, CSRA inline affiliations | regression fixtures for each |
| S2-14 | Coverage of `extract/` ≥ 75%; golden Documents are committed per family | `make coverage`; golden files |

Per-edition minimum paper counts live in `tests/fixtures/extraction_minimums.yaml`
(to be created in Stage 2) and come from a hand-verified program count. A minimum may
not be lowered without an ADR and a new hand count.

### Stage 3 — Normalization (`normalize/`)

| ID | Acceptance criterion | Verification |
|---|---|---|
| S3-01 | The canonical institution list is materialized in `institution` with stable id, `canonical_name`, `country`, `source` (`ror`/`local`/`manual`); aliases in `institution_alias` are unique and point to one institution | DB integrity test |
| S3-02 | ROR is the reference source when available; until the owner approves a ROR download, a versioned local list is allowed (ADR-010). Every institution row declares its source | ADR + table check |
| S3-03 | 100% of distinct `affiliation_raw` strings have an `affiliation_match` row: `auto`, `review`, `confirmed` or `rejected`; no silent unmatched string | coverage query = 0 unmatched |
| S3-04 | No `review` match is exposed by the app; at final verification the review queue is empty (all confirmed/rejected) or each exception is documented | app query + review-count test |
| S3-05 | Accuracy on the 200 most frequent affiliations: ≥95% correct on a hand-checked sample; zero false splits (LSE, “University of Finance and Economics”, department+university strings) | hand-checked fixture report |
| S3-06 | Homonyms, campuses, department-level and multi-affiliation strings are handled; every author gets only their own mapped institutions | targeted fixtures |
| S3-07 | Confirmed decisions become permanent aliases; a rerun on the same input creates zero new review rows for confirmed aliases | idempotency test |
| S3-08 | LLM (if enabled) is schema-constrained, may answer `unknown`, and is cached by `sha256(prompt_version + input)`; replay makes zero LLM calls | cache test; no network |
| S3-09 | Every match stores `method` and `confidence`; low confidence → `review`; `affiliation_raw` preserved verbatim | schema + query tests |
### Stage 4 — App (`app/`)

| ID | Acceptance criterion | Verification |
|---|---|---|
| S4-01 | Streamlit app opens SQLite read-only (`mode=ro`); an attempted write fails | read-only test |
| S4-02 | Institution search with autocomplete over canonical names **and aliases** (typing `ASSA` finds AEA papers) | query test |
| S4-03 | Year filter defaults to `settings.default_year` (2025) and returns the selected edition year | query test |
| S4-04 | Results table shows conference, edition, session, paper title, authors and affiliations | query test |
| S4-05 | CSV export of the current result set | export test |
| S4-06 | Shared password for the pilot (env var, never committed) | config test |
| S4-07 | Only `auto`/`confirmed` matches are visible; `review`/`rejected` never appear | query test |
| S4-08 | Known cases confirmed by the owner: Paris Dauphine, European Central Bank, Harvard, AEA/ASSA | hand-checked expected rows |
| S4-09 | A query for a known institution returns correct results in ≤ 2 seconds on the V0 database | timing test (generous CI margin) |
| S4-10 | Coverage of `app/` ≥ 60%; tests do not launch a browser/network | `make coverage`; test isolation |

## 6. Edition coverage (all 44 registered)

`registry/conferences.yaml` is the source of truth. At final verification:

| Requirement | Test |
|---|---|
| Exactly 44 editions, 3 pilots, unique ids/folders | `make registry-check` |
| Every edition has a terminal state (`extracted` or `gone` + evidence) | registry↔DB query returns 0 non-terminal |
| V0 ten (§2.3) are `extracted` | per-edition test |
| Every `extracted` edition has ≥ its minimum paper count | `extraction_minimums.yaml` test |
| Every extracted paper has ≥1 author; every paper/author traceable | DB invariants |
| No edition is `extracted` with 0 papers, unresolved superscripts, dict-string authors or validation errors | QA query = 0 |
| `gone` editions have `status_reason` ∈ {`unreachable`,`removed`,`robots_disallowed`,`program_not_published`} and a raw evidence file | DB + file check |
| No registry folder is missing; the 4 abandoned editions (SEA, MEA, EEA_AMERICA, ESSFM) are excluded per ADR-018, not silently skipped | status test |
| The 10 legacy “program not published” editions are retried; if still empty, `gone` with evidence | status report |
| IFABS/SFS/other ConfTool editions use per-author institution mapping | regression fixture |
| All source families are represented and tested | family coverage test |

Known source-level gaps that must be resolved (not silently accepted): EFA (now done),
IRMC/SCFICF (papers with zero authors), SWCFI (Author 1..N placeholders), CSRA (inline
affiliations), NBER_SI/CEA/IAAE/JMA/MOFIR (dict-string authors), RES (123 sessions,
0 papers), EFA/CMRC participants-only legacy (EFA now done).

## 7. Data integrity, replay and traceability

| ID | Acceptance criterion | Verification |
|---|---|---|
| D-01 | `PRAGMA foreign_key_check` returns no rows; every derived row has a valid `raw_file_id` | DB test |
| D-02 | No raw payload is modified or deleted by any command; hashes before/after a full run are identical | archive hash test |
| D-03 | Wiping derived tables and rebuilding from `data/raw/` produces a byte-identical canonical export (excluding volatile timestamps) | `make db-rebuild` + hash test |
| D-04 | IDs are content-derived, never list-position or scrape-time based; two runs produce identical ids | id stability test |
| D-05 | Append-only triggers abort `UPDATE`/`DELETE`; rescan inserts new `extraction_run`/records | trigger tests |
| D-06 | Every structured record is traceable to URL, capture timestamp and raw file sha256 | join test |
| D-07 | No LLM/network call during extraction/normalization/app; LLM cache hits on replay if enabled | import + cache tests |
## 8. Documentation and change control

| ID | Acceptance criterion | Verification |
|---|---|---|
| DOC-01 | `docs/spec.md` matches the implemented schema and stage contracts | docs contract test + review |
| DOC-02 | Every architectural assumption/decision is an ADR in `docs/decisions.md` (the prompt's `DECISIONS.md`) | ADR count/status test; review |
| DOC-03 | `CLAUDE.md` reflects current status and exact commands | docs contract test |
| DOC-04 | `TODO.md` exists, is current, and every item links to an acceptance id | review |
| DOC-05 | `docs/scraper-status.md` is refreshed with final per-edition statuses | review |
| DOC-06 | README remains the owner's plan; this file is updated only to add detail, never to weaken a gate | review |

## 9. Current baseline (2026-12-04) and known gaps

This section is informational; §1–§8 are the target.

**Done**
- Phase 0: legacy frozen, five-package skeleton, YAML registry (44 editions, 3 pilots),
  spec/decision log/CLAUDE, baseline tests.
- ConfTool collector + per-author extractor; EFA 2026 re-run: 93 unique sessions,
  243 papers, 641 unique authors, 337 institutions, 0 validation errors.
- `make check` green; lint 0 errors; package builds.
- 139 tests passed, 3 xfailed (the xfails are the documented legacy affiliation
  splitter defect ADR-014; new pipeline must have zero xfails).

**Not done**
- Stage 0: **done** — `schema/migrations/0001_initial.sql`, checksum ledger,
  append-only/audit triggers, `mode=ro` connection and rebuild; schema coverage 100%
  (`tests/test_schema.py`, ADR-019). The DB is not yet populated from the pipeline.
- Stage 1: only ConfTool/EFA collected; 2 editions never attempted; 10 programs not
  published in the legacy capture; no status reasons/evidence in a DB yet.
- Stage 2: 32 legacy editions have papers but many defects: 2,140 of 8,579 papers need
  an author fix; 1,943 have dict-string authors (NBER_SI/CEA/IAAE/JMA/MOFIR), 163 have
  no authors (IRMC/SCFICF), 34 placeholders/mixed (SWCFI/CSRA); 12 legacy editions are
  empty; RES has 123 sessions/0 papers.
- Stage 3: no canonical institution table, no ROR, no matching/review queue. Legacy
  data has 383 false multi-affiliations (95 in AEA).
- Stage 4: no app.
- Coverage: **69.44%** (target 80%); `make verify` is red.

**Known data facts to preserve or fix**
- 8,579 legacy papers, 16,056 participant records, 45 editions with output.
- Daniel O'Connor (“Strategic Disintegration”, AEA) is correctly stored with one
  affiliation; do not regress.
- AFSE has no affiliations in the PDF source; leave `NULL`, do not invent.
- EFA 75 author slots have no affiliation because the source has no organisation block.

## 10. Final checklist — only then call `attempt_completion`

- [ ] `make install` from a clean clone on Python 3.11+.
- [ ] `make check` green: 0 lint errors, full suite passes, sdist+wheel build.
- [ ] `make coverage` ≥ 80% overall and package floors met (§4.1).
- [ ] Stage 0 S0-01…S0-10 verified by tests.
- [ ] Stage 1 S1-01…S1-10 verified; every edition terminal with evidence.
- [ ] Stage 2 S2-01…S2-14 verified; V0 ten extracted; known defects gone.
- [ ] Stage 3 S3-01…S3-10 verified; 100% affiliation coverage, ≥95% top-200 accuracy,
      0 exposed review matches, 0 false splits.
- [ ] Stage 4 S4-01…S4-10 verified; owner-confirmed known cases.
- [ ] D-01…D-08 verified: FK clean, traceable, replay hash identical, raw immutable,
      append-only, no network/secrets.
- [ ] `make verify` green (including the DB/replay/app targets added in Stage 0/1).
- [ ] `TODO.md` complete; review pass done; docs/ADRs current.
- [ ] Owner confirms the five-colleague pilot feedback (non-code, owner-supplied).

## 11. Initial TODO.md breakdown (expand before starting)

1. **Stage 0 schema** — migrations, tables, triggers, audit, db-migrate/db-rebuild,
   acceptance tests, schema coverage.
2. **Stage 1 collection** — registry sync, HTTP/PDF/JS/ConfTool collectors, status
   reasons/evidence, all 44 attempts, 10 unpublished resolutions,
   collection coverage.
3. **Stage 2 extraction** — contract, one extractor per family, golden fixtures,
   per-edition minimums, defect regressions, all collected editions, coverage.
4. **Stage 3 normalization** — canonical institution list, ROR/local source, exact/
   alias/fuzzy matching, confidence/review queue, permanent aliases, accuracy report.
5. **Stage 4 app** — Streamlit read-only, autocomplete, year filter, results, CSV,
   password, known-case tests, timing.
6. **Replay and integrity** — canonical export, rebuild hash, FK/append-only tests,
   raw immutability.
7. **Quality finish** — coverage ≥80, package floors, zero lint, build, fresh install,
   docs/TODO/ADRs, review pass.

## 12. Assumptions and owner decisions (do not reopen without new evidence)

- Editions are 2026; `settings.default_year` is 2025 (ADR-006).
- Local-only SQLite; Supabase/Drive abandoned (ADR-001, ADR-013).
- ROR is the future canonical source; no download until owner approval (ADR-010). A
  versioned local canonical list is acceptable for V0.
- ConfTool collection is authorized for EFA only (ADR-015); other hosts need explicit
  permission. Forbidden sources are `gone` with evidence, not scraped.
- **Autonomous interpretation of README rule 8:** if a source forbids collection and no
  owner authorization is recorded, do not crawl it; mark the edition `gone` with
  `status_reason='robots_disallowed'` and raw evidence, record an ADR, and continue
  with the rest. Never bypass robots/terms. This replaces “stop and ask” only inside
  the autonomous run requested by the owner; it does not weaken the rule.
- LLM use is optional, schema-constrained and hash-cached (ADR-011); no LLM call is
  required to finish V0.
- The legacy directory and datasets are frozen reference; never edited.
- `registry/conferences.yaml` is the sole runtime source of conference metadata
  (ADR-017). The legacy `data/Conferences_list.xlsx` workbook is retired and must not
  be read by `schema/`, `collect/`, `extract/`, `normalize/` or `app/`. Stage 1 must
  load `program_url`/dates from the YAML and remove the temporary hard-coded EFA
  defaults in `collect/conftool.py`.
- SEA, MEA, EEA_AMERICA and ESSFM 2026 are abandoned for now (ADR-018); they are not
  registered editions and are not required to reach a terminal state.
- The prompt's `DECISIONS.md` refers to `docs/decisions.md`.

## 13. References

- `README.md` — owner's plan (mission, invariants, stages, V0).
- `docs/spec.md` — architecture, schema proposal, stage contracts.
- `docs/decisions.md` — ADR-001…ADR-015.
- `docs/scraper-status.md` — per-conference legacy coverage and worklist.
- `docs/efa-2026-conftool.md` — ConfTool re-run evidence.
- `CLAUDE.md` — session-start card and commands.






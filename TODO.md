# TODO — PROJECT_GOAL execution

Updated: 2026-12-05. Owner plan: `PROJECT_GOAL.md` (acceptance ids) and `README.md`.
Status: Phase 0 + ConfTool + Stage 0 schema + **Stage 1 closeout** done; Stage 2
contract and persistence implemented, 9 editions extracted with DB evidence.
ADR-024 fixes the V0 storage/export scope (occurrence-level authors, CSV + manifest,
no person/participation/Parquet). `make check`, `make schema-check`,
`make stage1-check` and `make stage2-check` are green; `make verify` is still red on
overall coverage and the incomplete Stage 2/3/4 work.

Rules: link every item to an acceptance id; update after every step; do not ask for
confirmation between steps; if blocked, document the assumption in
`docs/decisions.md` and continue.

## Done

- [x] Freeze legacy under `legacy/`; five-package skeleton; registry YAML (44/3 pilots)
- [x] Retire workbook; YAML is the sole source (ADR-017); abandon SEA, MEA,
  EEA_AMERICA and ESSFM for now (ADR-018)
- [x] `docs/spec.md`, `docs/decisions.md` (ADR-001…015), `CLAUDE.md`
- [x] Legacy baselines + affiliation-quality audit (383 false splits documented)
- [x] ConfTool collector (`collect/conftool.py`) + offline extractor (`extract/conftool.py`)
- [x] EFA 2026 re-run: 93 sessions, 243 papers, 641 unique authors, 0 validation errors
- [x] `make check` (lint + tests + build) and `PROJECT_GOAL.md` contract tests

## Stage 0 — Schema (`schema/`) — done

- [x] S0-01 migrations + `schema_migration` ledger (checksum-guarded, idempotent)
- [x] S0-02 all tables
- [x] S0-03 NOT NULL `raw_file_id` on derived records
- [x] S0-04 append-only triggers
- [x] S0-05 `audit_event` triggers + helpers
- [x] S0-06 terminal status/reason/evidence
- [x] S0-07 traceability insert test
- [x] S0-08 FK + read-only connection
- [x] S0-09 `make db-migrate`, `make db-rebuild`
- [x] S0-10 schema coverage ≥75% (measured 100%; ADR-019)

## Stage 1 — Collection (`collect/`)

- [x] S1-01 registry sync to DB
- [x] S1-01b load YAML in collect/; remove hard-coded EFA defaults; test no workbook reads
- [x] S1-02 raw metadata contract
- [x] S1-03 content-addressed dedupe/immutability
- [x] S1-04 robots/delay/backoff (bounded concurrent fetches; ADR-021)
- [x] S1-05 `gone` reasons + evidence
- [x] S1-06 all 44 editions terminal (43 collected, 1 gone, 0 discovered after reconciliation)
- [x] S1-07 V0 ten + 2 missing + 10 unpublished resolved
- [x] S1-08/09 import/test boundaries; S1-10 collect coverage ≥75% (measured 86%)
- [x] S1-11 reconciliation: DB evidence is the authority for `extracted`; legacy
      8 demoted to `collected` with audit events and registry YAML updates

## Stage 2 — Extraction (`extract/`) — in progress

- [x] S2-01/02 shared `Document` contract, router and offline-only persistence
- [x] S2-03/04/05 paper/author/affiliation validation (per-author affiliations,
      no paper-level copy, placeholders/dict strings rejected)
- [ ] S2-06 full legacy defect regression set (IFABS mapping covered; NBER/CEA/IAAE/
      JMA/MOFIR/IRMC/SCFICF/SWCFI/CSRA still need family extractors and fixtures)
- [ ] S2-07 social/keynote empty-session policy
- [x] S2-08/09 provenance (`raw_file_id` per item) + failed-run/no-partial-row behaviour
- [ ] S2-10 ≥95% papers / ≥98% fields on hand-verified samples
- [x] S2-11 deterministic replay (canonical hash; identical rerun is idempotent)
- [ ] S2-12 all collected editions extracted (9 extracted so far: EFA, IFABS, ACMFR,
      CEBRA, ECBARC, GDRE, GFA, MPRC, PDFM; CEPRPS fails validation on one no-author
      paper; the remaining 33 need family extractors or verified sources)
- [ ] S2-13 all named defect regressions
- [ ] S2-14 extract coverage ≥75% + golden Documents per family

## Stage 3 — Normalization (`normalize/`)

- [ ] S3-01 canonical institution list + aliases
- [ ] S3-02 ROR/local source policy
- [ ] S3-03 100% affiliation coverage
- [ ] S3-04 empty review queue / no exposed review
- [ ] S3-05 ≥95% top-200 accuracy + zero false splits
- [ ] S3-06 homonyms/multi-affiliation fixtures
- [ ] S3-07 permanent aliases idempotency
- [ ] S3-08 LLM cache/offline
- [ ] S3-09 method/confidence/raw preservation
- [ ] S3-10 normalize coverage ≥75%

## Stage 4 — App (`app/`)

- [ ] S4-01 read-only SQLite
- [ ] S4-02 autocomplete + aliases
- [ ] S4-03 default year
- [ ] S4-04 results table
- [ ] S4-05 CSV
- [ ] S4-06 password
- [ ] S4-07 hide review/rejected
- [ ] S4-08 known cases (Dauphine, ECB, Harvard, AEA/ASSA)
- [ ] S4-09 latency ≤2 s
- [ ] S4-10 app coverage ≥60%

## Integrity / replay

- [ ] D-01 FK clean
- [ ] D-02 raw hashes unchanged
- [ ] D-03 rebuild hash identical
- [ ] D-04 stable content ids
- [ ] D-05 append-only
- [ ] D-06 URL/capture/sha traceability
- [ ] D-07 no network/LLM cache
- [ ] D-08 no secrets/cloud SDK

## Final

- [ ] `make verify` green (coverage ≥80%, all gates)
- [ ] fresh-clone `make install && make verify`
- [ ] TODO/docs/ADRs/review pass complete
- [ ] owner confirms 5-colleague pilot feedback
- [ ] `attempt_completion` only then

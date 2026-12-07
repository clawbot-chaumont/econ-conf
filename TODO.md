# TODO — live work status

**Role of this file:** the single source of truth for progress and next actions.
Vision and done criteria are in `PROJECT_GOAL.md`; commands and rules are in
`CLAUDE.md`; technical detail is in `docs/spec.md`. Do not duplicate this status in
those files.

**Updated:** 2026-12-07. **Current phase:** Stage 2 complete; production serving bundle
built; integrity/final gates and owner pilot feedback.

## Current snapshot

- Registry: **54 editions**, 3 pilots. Database: **52 `extracted`, 0 `collected`,
  2 `gone`** (`csra-2026` and `irmc-2026`, removed).
- Data: **9,125 papers**, 2,673 sessions, 18,624 author rows.
- Affiliations: 17,081 non-empty occurrences, all with a current match; 1,543 author
  rows have no affiliation in the source.
- Matches: **19,264 current** (18,945 `auto`, 319 `review` on 122 distinct strings,
  0 rejected tombstones); 1,584 ROR-matched and 1,168 flagged local-unmatched
  institutions.
- Export: 8 CSV tables + `manifest.json`; regenerated at **72,414 rows** and matching
  the final DB.
- JEL: **all 9,125 papers classified by the model** (9,007 `typesafe-ai/jev`,
  118 `pplx-decider-v1.3`); inferred rules retired to an offline fallback.
- Serving: `data/serve/` holds a Supabase PostgreSQL bundle (schema + COPY data),
  pre-computed JSON and static HTML, deterministic across runs (`make serve-build`).
- Gates: `make verify` is green after the ADR-026 replay and all Stage 2 extractions.

Finish line: all 54 editions terminal, every quality gate measured, replay verified,
docs current, fresh-install `make verify` green, and owner pilot feedback collected.

## Active work

### P0 — Close the local-unmatched sample audit (S3-05, S3-06)

- [x] Finish the 200-item random sample of local `ror_status='unmatched'` matches
      (seed `20261207`); classify each as genuinely non-ROR, matchable, or bad input.
      Result: 85 fixed, 44 non-ROR, 35 bad input, 25 review, 11 blocked; per-item
      evidence in `docs/ror-unmatched-sample-2026-12-06.csv`.
- [x] Add the comma single-token location guard so `Miami University, Ohio`,
      `Queen's University, Kingston` and similar strings are not split into a second
      institution. Regression cases added to `tests/fixtures/affiliation_accuracy.yaml`.
- [x] Add aliases or documented review overrides for clear misses; do not guess for
      ambiguous ones. 50+ aliases added; `University of Barcelona` and
      `University of Galway` moved out of review with unambiguous ROR targets.
- [x] Rerun `python -m normalize.run --refresh-unmatched` and
      `python -m normalize.audit` (`unmatched author rows=0`).
- [x] Run `make stage3-check`, `make export-check`, and `make verify` (all green).
- [x] Update `docs/ror-validation-2026-12-06.md` with the unmatched-sample result:
      sample size, matchable count, fixes, residual local-only count.

Residual from the sample: 35 bad-input strings are extraction defects (tracked under
Stage 2 defect regressions); 11 partially matchable multi-affiliation strings need a
unit/co-affiliation parser improvement; 25 remain documented review; 44 have no ROR
target.

## Remaining work

### A — Remaining Stage 2 quality work (S2-06, S2-07, S2-10, S2-14)

All 54 editions are terminal: 52 extracted, 0 collected, 2 gone. The remaining items
are contract-quality improvements, not missing editions.

- [x] Resolve `res-2026` by archiving and parsing the Oxford Abstracts GraphQL program;
      update DB status and `TODO.md` (ADR-028).
- [ ] Complete S2-06/S2-13 defect regressions: IFABS, CEA, IAAE, JMA, MOFIR, CSRA.
- [ ] Decide and test the S2-07 empty-session policy for social/keynote sessions.
- [ ] Complete S2-10 hand-verified accuracy samples (≥95% papers, ≥98% fields).
- [ ] Reach S2-14: extract coverage ≥75% and committed golden Documents per family.

### B — Integrity and replay (D-01…D-08)

- [ ] D-01 foreign-key check clean; every derived row has a valid `raw_file_id`.
- [ ] D-02 raw hashes unchanged before/after a full pipeline run.
- [ ] D-03 rebuild from raw produces an identical canonical export hash.
- [ ] D-04 content-derived IDs stable across two runs.
- [ ] D-05 append-only triggers proven on every derived table.
- [ ] D-06 URL/capture/sha traceability query passes for every paper/author match.
- [ ] D-07 no network or uncached LLM calls in extract/normalize/app.
- [ ] D-08 no secrets, cloud SDKs or credentials in the repository.

### C — Closeout

- [x] Regenerate the export and confirm the manifest matches the final DB.
- [ ] Run `make verify` green and `make install && make verify` from a fresh clone.
- [ ] Review docs: `README.md` (overview), `PROJECT_GOAL.md` (vision),
      `CLAUDE.md` (agent card), `docs/spec.md` (design), ADRs (decisions).
- [x] Refresh `docs/scraper-status.md` with final per-edition statuses.
- [ ] Owner: hand-check representative app queries (ECB, Harvard, Dauphine,
      Banque de France) and collect feedback from at least five colleagues.
- [ ] Only then mark the project complete.

## Recently completed

- [x] ADR-030: production serving bundle — `serve/` emits PostgreSQL DDL/COPY,
      pre-computed JSON and static HTML; added `make serve-build` / `serve-check`.
- [x] Closed all JEL gaps with the Perplexity model: the 17 artefact rows are now
      `pplx-decider-v1.3`; `classify.inferred` is an offline no-key fallback only.
- [x] Alias integrity: scoped alias writes block case-variant cross-institution
      duplicates (PostgreSQL `citext` parity); `paper_jel.csv` added to the export.
- [x] Regenerated the export/manifest (8 tables, 72,414 rows).
- [x] ADR-029: removed the duplicate `nber-si-2026` edition, added a dedicated
      NBER Summer Institute collector/extractor (52 sessions, 639 papers, one session
      per sub-conference), replayed the database and regenerated the export.
- [x] ADR-026: paper ids are now session + normalized title, never paper position.
      Fixed the CEPR Paris duplicate (63 papers), collapsed CEBRA's legacy duplicate
      (151 unique papers), corrected the CEBRA minimum, and rebuilt the database from
      raw with an identical export hash across two replays.
- [x] Extracted four Stage 2 holdouts from archived sources: EEP (27 sessions, 86
      papers), SCFICF (6 sessions, 18 papers), SWCFI (9 sessions, 25 papers) and CMRC
      (4 sessions, 11 papers). Added parsers, minimums and DB persistence.
- [x] Marked IRMC terminal `gone` (`removed`) with the 2027 call-for-papers page as
      evidence; the 2026 paper program is no longer on the live site.
- [x] Captured RES 2026 from the public Oxford Abstracts GraphQL program: 137
      sessions, 364 session-paper links, 734 participants and 755 affiliated author
      rows. Added `extract.oxford_abstracts`, minimum 363 and ADR-028.
- [x] Refreshed the frozen affiliation-quality and registry baselines for the four new
      outputs; `eep2026` is no longer a known-missing folder. ADR-027 records the decision.
- [x] Stage 3 ROR normalization: local snapshot, exact/alias/fuzzy matching,
      append-only review/supersession, aliases and regression fixtures.
- [x] ROR audits: 500-pair samples at 98.2% agreement; all identified errors fixed;
      report in `docs/ror-validation-2026-12-06.md`.
- [x] Stage 4: approved-only views, indexes, CSV+manifest export, read-only query
      layer and Streamlit page.
- [x] Extraction expanded to 47 editions, including 11 new programme-suite editions
      and the EC2 2025 Lugano replacement.
- [x] Stage 0/1 gates, docs contract, registry checks and frozen baselines updated.

## Blocked / needs owner input

- Five-colleague pilot feedback (non-code, owner-supplied).

## Useful commands

```bash
make status-report                  # reconcile edition statuses with DB evidence
make stage2-check                   # extraction contract + DB evidence
make stage3-check                   # ROR matching + review policy
make export-check                   # regenerate export and verify manifest
make verify                         # final project gate
```

# TODO — live work status

**Role of this file:** the single source of truth for progress and next actions.
Vision and done criteria are in `PROJECT_GOAL.md`; commands and rules are in
`CLAUDE.md`; technical detail is in `docs/spec.md`. Do not duplicate this status in
those files.

**Updated:** 2026-12-17. **Current phase:** Stage 2 complete; production serving bundle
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
- [ ] Complete S2-06/S2-13 defect regressions: CEA, IAAE, JMA, MOFIR, CSRA.
      IFABS confirmed-author regression is covered by the ConfTool plain
      `paper_organisation` fix (2026-12-16; real IFABS session-129 fixture).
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
- [x] Oligo Workshop added (2026-12-17): registry series `oligo` with `oligo-2026` (Pisa,
      10–12 June 2026, programme PDF) and `oligo-2027` (Budapest, 2–4 June 2027, no programme
      yet, status `collected` from the homepage only). Extractor `extract/oligo_pdf.py` reads the
      parallel-session grid by word position: 24 sessions, 75 papers, 75 presenters, all with an
      institution in the programme. Keynotes are excluded (not contributed papers). Persisted to
      `data/conferences.sqlite`; 96% of affiliation occurrences match ROR (75/78), 3 stay local
      by design. JEL: 75/75 classified with `perplexity/pplx-decider-v1.3` (ADR-038 for the
      alias fix). Tests in `tests/test_oligo_pdf.py`; `make parse-oligo`.
      Open: the AFA 2027 review strings still fail `normalize.audit` (pre-existing); the live
      site does not show Oligo until the seed, payloads and D1 are regenerated and deployed.
- [x] Live D1 corpus updated by row delta (2026-12-17, ADR-037): `scripts/phase2/d1_delta.py`,
      runbook `docs/d1-delta-update.md`; 2,634 rows written. Static payloads and web deploy not done.
- [x] IFABS 2026 affiliations fixed in the canonical DB (2026-12-17): the plain-block
      fix had not reached `data/conferences.sqlite` (195 IFABS, 75 EFA, 1 SFS authors
      unaffiliated). Validated full replay from `data/raw/` promoted; Accetturo →
      Bank of Italy (`ror_03v2nbx43`). 7 ambiguous acronyms documented as review
      exceptions. Pre-replay file: `data/conferences.before-conftool-replay-2026-12-17.sqlite`.
      Open: AFA 2027 "California State University - Los Angeles/Northridge" reviews
      undocumented (pre-existing); SFS 14 empty sessions (S2-07); Supabase not reloaded.
- [x] ConfTool plain (unnumbered) `paper_organisation` blocks: single-institution
      papers no longer silently lose affiliations (`extract/conftool.py`); real
      IFABS session-129 fixture added to `tests/test_conftool_extract.py`. Re-extracted
      EFA 2026, IFABS 2026 and SFS 2026 (0 unaffiliated author rows, 0 validation
      errors), replayed the canonical DB while remapping JEL by edition + normalized
      title, and regenerated export/serving artifacts.
- [x] Canonical host + SEO cleanup: single canonical origin `https://econwip.eu` (build env, schema, canonicals, sitemap index/children, robots Host/Sitemap, API/email defaults); strict 301 for `www.econwip.eu` / legacy `.com` / HTTP in `worker-entry.ts` (and Next redirects); absolute clean root favicon PNG from `public/icon.png`; explicit `Googlebot-Image` allow in robots.txt; removed remaining old `econWIP.com` title template; Share snapshot PNG is now generated in-browser on a canvas from the edition page data (no `wrapped-card` fetch).
- [x] Newsletter polish: `/newsletter` conference picker now searches and stores
      conference series (not editions) and shows full conference names (not
      acronyms/slugs) in chips, sample preview and confirmation/welcome emails
      (Worker resolves series/edition ids from the corpus); refreshed double
      opt-in confirmation + welcome email templates and clearer newsletter
      signup copy/steps.
- [x] Newsletter overhaul: flexible additive subscriber model (`jel_codes`,
      `conference_slugs`, `institution_slugs`, `author_queries`, `keywords`,
      `cadence`; migration `0076_newsletter_flexible.sql` + D1 mirror);
      contextual `<InlineNewsletterBox />` across conference, JEL, deadlines,
      institution, author, search and homepage (with progressive JEL/cadence
      pills); `/newsletter` builder + 4-block sample email preview;
      token-authenticated `/preferences`; `/alerts` redirects; Nav/Footer swap
      to Newsletter; Resend confirmation/welcome/digest templates moved to
      `shared/newsletter.ts`; pure contract/email tests in
      `web/scripts/newsletter.test.ts` (`npm run test:newsletter`). No D1 calls
      added on page render (static JEL taxonomy + cached payloads).
- [x] Institution page: **Top co-affiliated** (same author, both institutions) and
      **Top co-authoring** (two distinct authors, self included) charts, ADR-035.
- [x] Owner feedback round (front-end): `/conferences` now defaults to the
      soonest "Next Conference date" first (ascending date sort); "Latest from
      the corpus" cards label when each edition was added (`Added 2 days ago` up
      to 30 days, then `Added March 2nd, 2026`); institution pages gained
      **Closest peer institutions** (paper volume + JEL topic mix) and **Top
      co-authoring institutions** (same-paper co-authors), with peers added to
      the compare picker; conference editions gained **Other conferences with
      common presenters**; paper listings now paginate 20 rows per page. New
      D1 RPCs (`get_institution_relations`, `get_edition_common_presenters`) and
      Supabase migration `0075_page_relations_and_added_at.sql`; static RPC
      payloads regenerated at the new 20-row page size. Alerts: production no
      longer honours `DEV_EMAIL_MODE` (silent log-only), `/health` reports email
      configuration (`configured`, `missing`, `dev_log_only`) and the inline
      subscribe bar surfaces the real failure reason (e.g. `email_failed`).
- [x] EAYE Annual Meeting metadata refresh + 2027 edition. Updated the existing
      `mye` series (formerly SMYE) in `registry/conferences.yaml` to the EAYE
      Annual Meeting name/aliases/short name (`EAYE`), corrected `mye-2026` to
      Bilbao 18–20 May 2026 with the Drive PDF programme and real CfP lifecycle
      dates (submission 2025-12-28, decision 2026-03-01, registration 2026-03-31,
      preliminary programme 2026-04-27), and registered `mye-2027` (Lucca, IMT,
      22–24 May 2027, CfP deadline 2026-11-30). The 119-paper `mye-2026`
      extraction was left intact (it already matches the Drive programme); the
      series and edition metadata were synced to SQLite, `data/serve/` was
      regenerated, and the live Supabase rows + deadlines were updated in place
      and `refresh_analytics()` re-run. UI now at `/conferences/eaye/{2026,2027}`.
- [x] Conference Wrapped share card + Share Kit for edition pages. Added
      `get_conference_wrapped(p_series, p_year)` (migration `0047`) returning
      `meta`/`summary`/`top_institutions`/`top_topics` with ISO2 flags and relative
      topic shares; a `wrapped-card` Edge Function (satori + `@resvg/wasm`, 900×600)
      with TTF fonts and pre-fetched flag PNGs, `s-maxage=86400` + `?v=<last_updated>`
      busting; and a "Share snapshot" modal on `/conferences/[series]/[year]` (live
      preview, Download/Copy image, X/Bluesky/LinkedIn copy tabs, editable organizer
      handle, alt text). Verified render against real Postgres (pglite) and the modal
      end-to-end in-browser on `pdfm/2026`. **Deployed to production** (project
      `weyuadbzizjiqolgzprc`): migration `0047` applied via the Management API and
      `wrapped-card` deployed via the CLI; the live endpoint returns a 900×600 PNG and the
      edition page now uses it as `og:image` / `twitter:image`. (Remote DB uses a
      timestamped migration history, so apply future DDL out-of-band — see `docs/serve.md`.)
- [x] AEA/ASSA 2023-2025 (`aea-2023`, `aea-2024`, `aea-2025`): collected the archived
      `/conference/<year>/program` pages with the shared `collect.aea` collector (handles
      both `/program/<id>` and `/preliminary/<id>` detail links) and extracted with
      `extract.aea`: 2,275 / 2,163 / 2,235 papers; synchronization sessions dated
      Jan 6-8 2023, Jan 5-7 2024, Jan 3-5 2025. Affiliations normalized to ROR (29 new
      alias fixes, ambiguous acronyms documented in review). All papers are now
      JEL-classified (`pplx-decider-v1.3`, program-JEL hints harvested): 2,275 / 2,163 /
      2,235 of their papers. Also repaired a stale `aea-2026` extraction (missing start
      times and abstracts) by re-extracting from the current raw archive, re-classifying
      its 2,192 papers, and corrected the 2026/2027 meeting start dates to Jan 2 (the
      actual poster/event day) in the registry.
- [x] AFA 2027 (`afa-2027`): set `program_url` to the AFA management full schedule
      (`conference-link.php?p=full-schedule`), captured 86 pages (full schedule, 20
      special sessions, paper/poster session pages) via `collect.program`; edition now
      `collected`. Remaining: write an offline extractor for the AFA management pages
      (sessions, chairs, papers, authors, discussants) and move to `extracted`.
- [x] AEA/ASSA 2027 (`aea-2027`): captured the preliminary program via a new `collect.aea` collector (CSRF-authenticated Ajax listing + 628 archived session pages) and the `extract.aea` offline extractor: 472 sessions, 2,263 papers, 5,449 author rows (all with an institution), 2,252 abstracts. Normalized affiliations to ROR (60+ new alias fixes; 7 ambiguous acronyms documented in review), then JEL-classified all 2,263 papers (`pplx-decider-v1.3`, program-JEL hints harvested from poster pages). Export and serving bundle rebuilt.
- [x] ADR-030: production serving bundle — `serve/` emits PostgreSQL DDL/COPY, pre-computed JSON and static HTML; added `make serve-build` / `serve-check`.
- [x] Closed all JEL gaps with the Perplexity model: the 17 artefact rows are now `pplx-decider-v1.3`; `classify.inferred` is an offline no-key fallback only.
- [x] Alias integrity: scoped alias writes block case-variant cross-institution duplicates (PostgreSQL `citext` parity); `paper_jel.csv` added to the export.
- [x] Regenerated the export/manifest (8 tables, 72,414 rows).
- [x] ADR-029: removed the duplicate `nber-si-2026` edition, added a dedicated NBER Summer Institute collector/extractor (52 sessions, 639 papers, one session per sub-conference), replayed the database and regenerated the export.
- [x] ADR-026: paper ids are now session + normalized title, never paper position. Fixed the CEPR Paris duplicate (63 papers), collapsed CEBRA's legacy duplicate (151 unique papers), corrected the CEBRA minimum, and rebuilt the database from raw with an identical export hash across two replays.
- [x] Extracted four Stage 2 holdouts from archived sources: EEP (27 sessions, 86 papers), SCFICF (6 sessions, 18 papers), SWCFI (9 sessions, 25 papers) and CMRC (4 sessions, 11 papers). Added parsers, minimums and DB persistence.
- [x] Marked IRMC terminal `gone` (`removed`) with the 2027 call-for-papers page as evidence; the 2026 paper program is no longer on the live site.
- [x] Revived IRMC 2026 from its archived landscape-A4 programme PDF (`extract/irmc_pdf.py`): 28 sessions, 89 papers (plenaries, parallel A–D, posters, discussants), 0 validation errors; status is `extracted` again.
- [x] Added EWFS 2026 from the static timetable (`parse_ewfs`): 6 sessions, 13 papers.
- [x] Re-extracted SNB-FRB-BIS GRUV 2025 from the archived PDF: 11 papers (was 12). Recorded IRMC 2027 CFP submission deadline `2026-12-11`. ADR-034.
- [x] Captured RES 2026 from the public Oxford Abstracts GraphQL program: 137 sessions, 364 session-paper links, 734 participants and 755 affiliated author rows. Added `extract.oxford_abstracts`, minimum 363 and ADR-028.
- [x] Refreshed the frozen affiliation-quality and registry baselines for the four new outputs; `eep2026` is no longer a known-missing folder. ADR-027 records the decision.
- [x] Stage 3 ROR normalization: local snapshot, exact/alias/fuzzy matching, append-only review/supersession, aliases and regression fixtures.
- [x] ROR audits: 500-pair samples at 98.2% agreement; all identified errors fixed; report in `docs/ror-validation-2026-12-06.md`.
- [x] Stage 4: approved-only views, indexes, CSV+manifest export, read-only query layer and Streamlit page.
- [x] Extraction expanded to 47 editions, including 11 new programme-suite editions and the EC2 2025 Lugano replacement.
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

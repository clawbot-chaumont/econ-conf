# Architecture decision log

Format: one ADR per decision. New decisions are appended; superseded ADRs are kept
with `Status: superseded by ADR-xxx`. Owner decisions are marked **[owner]**.

---

## ADR-001 — Local-only architecture; SQLite as the database

**Status:** accepted (2026-12-04) **[owner]**

**Context.** The previous implementation pushed the aggregate JSON to Supabase and
kept a Google Drive/Sheets integration. The owner wants the project to run entirely
locally, without cloud accounts or service keys, while still being usable by a few
colleagues.

**Decision.** The database is a single local SQLite file
`data/conferences.sqlite`. The raw archive is local (`data/raw/`). No Supabase,
Google Drive, or other remote service is part of the pipeline. The app opens
SQLite read-only.

**Consequences.**
- No secrets or `.env` are required; tests never touch the network.
- Migration to Postgres remains possible later because access goes through a small
  data layer, but it is explicitly out of scope for V0.
- `legacy/econ_conf/utils/{sync_supabase,drive}.py` are reference only and must not
  be ported.

---

## ADR-002 — Five code folders plus `registry/` support directory

**Status:** accepted (2026-12-04)

**Context.** `README.md` prescribes `schema/ collect/ extract/ normalize/ app/` plus
`data/ tests/ docs/ legacy/` and `CLAUDE.md`. The conference registry needs a home
that is versioned and hand-edited, which excludes `data/` (machine-generated,
not versioned).

**Decision.** Create exactly the five code packages plus the support directories.
The human-edited registry lives in `registry/conferences.yaml` (new support folder,
documented in `docs/spec.md` §4). `data/` keeps only generated, non-versioned data.

**Consequences.**
- `pyproject.toml` declares the five packages explicitly.
- `tests/test_layout.py` fails if a folder disappears or a package is added without
  updating packaging.
- `registry/` is the only versioned YAML data file; everything else in `data/` is
  reproducible from raw plus migrations.

---

## ADR-003 — Registry is human-editable YAML; the workbook is frozen

**Status:** accepted (2026-12-04), amended by ADR-017 (2026-12-05) **[owner]**

**Context.** Conference metadata lived in `data/Conferences_list.xlsx`, read at
import time by `econ_conf/config.py`. The owner wants a file that a human can edit
directly and review in Git.

**Decision.** `registry/conferences.yaml` is the single source of conference
metadata (series + editions + settings). It was generated once from the workbook on
2026-12-04 and is now edited by hand. The workbook was retired on 2026-12-05
(ADR-017); it is no longer part of the repository or the test suite.

**Consequences.**
- Adding a conference or a new year is a YAML edit, reviewed like code.
- No runtime dependency on `openpyxl`; it was also removed from the dev extras.
- YAML must be validated by `tests/test_registry.py` before any collection run.

---

## ADR-004 — Freeze the old implementation under `legacy/`; do not modify it

**Status:** accepted (2026-12-04)

**Context.** The previous pipeline (`scraper → parsed JSON → normalized JSON →
published JSON`) is working data-wise but violates the plan's invariants
(collection parses, "raw" is derived JSON, tables are overwritten). Rewriting in
place would lose the only working extraction logic.

**Decision.** Move `econ_conf/`, `scripts/`, `run.py`, `Makefile`, `pyproject.toml`,
the old tests, the merge reports, and the two-file JSON seed registry under
`legacy/`. The directory is read-only reference: logic is ported, never edited.
The already-created snapshot `../econ-conf-legacy-20261204/econ-conf-snapshot.tgz`
remains the runnable archive of the pre-refactor state.

**Consequences.**
- `pytest` ignores `legacy/` (`norecursedirs`); old tests belong to the snapshot.
- Old entry points are not part of the new project; run them from a copy of the
  snapshot, not in place (paths resolve inside `legacy/`).
- Porting extraction logic is explicit work in Stage 2, not an import.

---

## ADR-005 — Pilot editions: AFSE, AEA/ASSA, EEA

**Status:** accepted (2026-12-04) **[owner]**

**Context.** The plan requires two pilots first, then a diverse set of about ten.
The owner asked to validate every change on AFSE, ASSA (American Economic
Association) and EEA.

**Decision.** The three pilot editions are `afse-2026` (sciencesconf, PDF/HTML
program), `aea-2026` (custom, JavaScript-rendered program) and `eea-2026`
(static/Drupal HTML). They are marked `pilot: true` in the registry and are the
only editions required to pass the full extract/normalize/app tests in Stage 1–4.
The other 44 editions remain registered, with legacy output available for porting.

**Consequences.**
- Tests are parametrized over the pilots first; widening to ten editions happens
  only after the pilots pass their acceptance numbers.
- AEA is the JS-rendered family (Playwright offline replay), EEA the static HTML
  family, AFSE covers the PDF/sciencesconf family — this covers the required format
  diversity early.

---

## ADR-006 — Edition year 2026, app default year 2025

**Status:** accepted (2026-12-04) **[owner]**

**Context.** `README.md` §4 says the app defaults to "previous year". The owner
stated "this year is 2025". The supplied workbook, however, contains only 2026
editions (47 rows, event dates in 2026), and the legacy scrapes are 2026 programs.

**Decision.** The registry keeps `year: 2026` for every edition because that is what
the sources say (never invent data). `settings.default_year: 2025` is the app's
default year filter, as instructed by the owner. The mismatch is visible and
configurable in one YAML line.

**Consequences.**
- The app will show an explicit empty state for 2025 until 2025 editions are added
  to the registry and collected. That is preferable to inventing a 2025 label for
  2026 data.
- Adding 2025 editions is a registry edit plus a collection run (no code change).

---

## ADR-007 — SQLite schema: content ids, append-only records, current-state tables

**Status:** accepted (2026-12-04)

**Context.** The plan requires append-only structured data and full traceability.
The legacy pipeline overwrote `normalized/` and `published/` on every run and stored
no `raw_file_id` on records.

**Decision.** Implement the schema in `docs/spec.md` §6:
- content-derived ids, UTC ISO timestamps, `NULL` for absent fields;
- append-only tables (`raw_file`, `session`, `paper`, `paper_author`,
  `extraction_run`, `affiliation_match`) protected by `BEFORE UPDATE/DELETE`
  triggers;
- current-state tables (`series`, `edition`, `institution`, `institution_alias`)
  whose mutations are written to `audit_event`;
- review decisions insert a new `affiliation_match` row with `supersedes`, and a
  confirmed match inserts a permanent `institution_alias`.

**Consequences.**
- A rescan adds rows; it never updates or deletes extracted records.
- "Which paper was extracted from which file" is a foreign-key join, not metadata.
- Storage grows with rescans, which is accepted for V0 (10 editions).

---

## ADR-008 — Raw archive is content-addressed; legacy `raw/` is not raw

**Status:** accepted (2026-12-04)

**Context.** The legacy per-conference `raw/<run>/source.json` contains the
scraper's parsed output (357 JSON files vs 3 PDFs). It cannot be replayed and does
not satisfy "collection never parses".

**Decision.** The new archive stores downloaded bytes only:
`data/raw/<edition_id>/<sha256>.<ext>` plus a `<sha256>.meta.json` manifest. Files
are never modified or deleted; identical content is not duplicated; changed content
creates a new file. Legacy `raw/` stays frozen for porting and is not treated as a
source of truth.

**Consequences.**
- Replayability comes from bytes, not from JSON snapshots.
- `data/raw/` is gitignored and must be backed up separately by the owner.
- The Stage 1 tests use local fixture files, never the network.

---

## ADR-009 — Python 3.11+, minimal base dependencies

**Status:** accepted (2026-12-04)

**Context.** The old `.venv` was Python 3.9 while `pyproject.toml` declared `>=3.11`;
most declared dependencies were not installed, and the build backend
(`setuptools.backends._legacy:_Backend`) was invalid, so `pip install -e .` could
not work.

**Decision.** Target Python 3.11. Use `build-backend = "setuptools.build_meta"`.
The base dependency is only `PyYAML`. Stage dependencies are optional extras:
`collect` (httpx), `extract` (beautifulsoup4, pymupdf, playwright), `normalize`
(rapidfuzz), `app` (streamlit), `dev` (pytest, ruff). Tests run with
`make install && make test`.

**Consequences.**
- The Phase 0 test suite needs only PyYAML and pytest.
- Heavy dependencies (Playwright, Streamlit) are installed per stage, not upfront.
- A future CI can install `.[dev]` and run the suite without network access.

---

## ADR-010 — ROR is the future canonical institution source; deferred for now

**Status:** accepted (2026-12-04) **[owner]**

**Context.** The plan names ROR as the reference registry. The legacy code instead
hash-IDs cleaned strings and auto-merged fuzzy matches without review.

**Decision.** Do not download or integrate ROR in this phase. Until then,
`normalize/` uses a local institution table seeded by deterministic matching and
manual aliases. ROR integration will be a separate ADR with its own licence and
refresh policy.

**Consequences.**
- Institution ids are local and stable; `institution.ror_id` stays `NULL`.
- No fuzzy match is published without a confirmation; the review queue exists from
  Stage 3 day one.
- Migrating to ROR later means filling `ror_id` and merging duplicates, not
  redesigning the tables.

---

## ADR-011 — LLM usage is optional, schema-constrained and cached

**Status:** accepted (2026-12-04)

**Context.** The plan allows LLMs for messy layouts and ambiguous affiliations, but
demands deterministic replays and no hallucinations.

**Decision.** No LLM call is implemented or authorised in Phase 0. When added:
- deterministic parsing first; LLM only for layouts/affiliations that fail it;
- structured output validated against the schema; abstention ("unknown") allowed;
- cache key `sha256(prompt_version + normalized_input)` on disk, so replays are free;
- extracted titles/names are verified against raw text, otherwise flagged.

**Consequences.**
- Tests and replays never depend on a remote model.
- The owner must approve provider, key handling and budget before Stage 2/3 uses it.

---

## ADR-012 — Frozen legacy baselines as tests, not quality targets

**Status:** accepted (2026-12-04)

**Context.** The owner asked for many tests verifying that the data makes sense
(paper counts, author counts, authors with two affiliations, …).

**Decision.** Snapshot the current legacy output in
`tests/fixtures/{pilot_stats,legacy_dataset_snapshot}.yaml` and test it exactly.
These baselines detect accidental dataset changes while the new pipeline is built.
They are not acceptance criteria: known gaps (AFSE has no affiliations, EEA has 137
participants without affiliation, AEA has 62 empty sessions) are documented in the
fixtures and must be re-measured, not assumed fixed, by the new pipeline.

**Consequences.**
- A red baseline test means "the frozen legacy data changed", never "improve the
  numbers to make it green".
- Stage 2/3 acceptance uses hand-verified samples and its own measured metrics.
- Updating a baseline requires an entry in this log.

---

## ADR-013 — Supabase removed; export is CSV from the local app

**Status:** accepted (2026-12-04) **[owner]**

**Context.** The legacy `Makefile` had `make push` and `sync_supabase.py` uploaded
the aggregate to a hosted Postgres instance with a service key.

**Decision.** Remove all cloud sync from the project. Sharing with colleagues is
done through the local read-only app, with CSV export for offline use. The
Supabase code stays in `legacy/` as reference only.

**Consequences.**
- No `.env`, no service key, no external account is needed anywhere.
- Large exports stay local; the owner controls distribution.
- A future hosted deployment requires a new ADR (database migration + auth).

---

## ADR-014 — The legacy affiliation splitter is defective; do not port it

**Status:** accepted (2026-12-04) **[owner]**

**Context.** The owner challenged the AEA multi-affiliation counts. Audit of the
frozen output shows the counts are real records but partly false: the legacy
`split_affiliations` splits on " and " whenever both fragments contain institution
keywords, turning one institution into two or three:

- "London School of Economics and Political Science" → LSE + "Political Science (LSE…)"
- "Shanghai University of Finance and Economics" → "Shanghai University of Finance" + "Economics"
- "Faculty of Business and Economics, University of Basel" → three entries

Measured on 2026-12-04: AEA has 4,527 participants, 4,257 with exactly one
affiliation (94.0%) and 270 multi-affiliation records (6.0%), of which **95 are
false splits** — only 148 of the 241 "two-affiliation" records are plausible. EEA:
69 multi, 16 false. Dataset-wide: 2,790 multi records, **383 false splits**. The
owner-reported case is stored correctly: Daniel O'Connor, "Strategic Disintegration"
(session "Geoeconomics, Trade and Industrial Policy") has exactly one affiliation,
University of Michigan.

**Decision.** Do not port `split_affiliations` to `normalize/`. Stage 3:
- matches compound names whole against aliases/ROR before attempting any split;
- splits only on unambiguous separators (semicolon, slash, spaced dash) and on
  ` & ` / ` and ` only when both sides are known institutions in the local registry;
- preserves the original string and sends low-confidence matches to review.

**Consequences.**
- The frozen legacy numbers stay as-is (immutable reference), but
  `tests/test_affiliation_quality.py` freezes the defect inventory and xfails
  `false_split_records == 0`; when Stage 3 runs on fresh data those xfails must go.
- Stage 3 acceptance adds "zero false splits on the pilot sample" to the plan's
  95% / review criteria.
- Institution counts in `data/outputs/ALL_CONFERENCES_2026.json` must not be
  quoted as correct; the new SQLite output is the reference.

---

## ADR-015 — ConfTool collection and per-author affiliation mapping

**Status:** accepted (2026-12-04) **[owner]**

**Context.** `https://www.conftool.com/robots.txt` returns `User-agent: *` /
`Disallow: /`. The owner explicitly confirmed permission to collect the EFA 2026
program. The legacy ConfTool parser reads the paper-level
`paper_organisation` string (`1: …; 2: …; 3: …`) and assigns the whole list to every
author; the normalizer then mangles it (`:&nbsp;` artefacts, false multi-affiliations).
On IFABS 2026, 96 of 174 multi-author papers have every author sharing the same ≥2
institutions. EFA was scraped on 2026-06-13 with `program_available: false`, before
the program was published, which is why it has 0 sessions despite 641 participants.

**Decision.** Collect ConfTool program pages only for sources the owner has
authorized (currently EFA 2026), with:
- sequential requests, 1.5 s minimum delay, retries with exponential backoff;
- honest User-Agent identifying the crawler;
- `robots.txt` checked by default; `--ignore-robots` is an explicit override tied to
  this permission and must not be reused for another host;
- bytes archived content-addressed under `data/raw/<edition_id>/`, never parsed in
  `collect/`.

Extraction stays offline and maps each author to only the institutions referenced by
their `<sup>` markers. It captures abstracts, discussants, PDF links and chair
institutions, and validates unresolved superscripts and HTML artefacts. The legacy
paper-level assignment is not ported.

**Consequences.**
- `collect/conftool.py` and `extract/conftool.py` implement the family; tests use the
  real EFA session 570 fixture.
- EFA needs a fresh crawl now that the program is published; IFABS and SFS need a
  re-extraction to fix author affiliations (their raw pages must be archived first).
- Any other ConfTool conference requires its own authorization before crawling.

---

## ADR-016 — Terminal edition states carry a reason and evidence

**Status:** accepted (2026-12-04) **[owner]**

**Context.** The owner wants every registered edition accounted for, including
editions whose source is unreachable, forbidden or never publishes a program. The
README status set (`discovered`, `collected`, `extracted`, `gone`) has no room for a
reason or evidence, so a silent gap could look like success.

**Decision.** Add nullable `status_reason` and `status_evidence_raw_file_id` to
`edition`. `gone` is used for a terminal source-level outcome and requires a reason
in {`unreachable`, `removed`, `robots_disallowed`, `program_not_published`} plus a
captured evidence file. `discovered`/`collected` are non-terminal at final
verification; extraction failures are never masked as `gone` — they must be fixed.

**Consequences.**
- Stage 0 migration includes the columns; Stage 1 sets them with an audited status
  transition.
- The final registry coverage query can prove that no edition is silently unhandled.
- The registry YAML remains human-editable; reasons/evidence live in the database and
  raw archive, not in the YAML.

---

## ADR-017 — The YAML registry is the sole conference list; the workbook is retired

**Status:** accepted (2026-12-05) **[owner]**

**Context.** `data/Conferences_list.xlsx` was generated from the owner's original
spreadsheet and used once to seed the registry. It duplicated the YAML, needed a
special dependency (`openpyxl`), and could drift from the hand-maintained registry.

**Decision.** Remove `data/Conferences_list.xlsx` from the repository.
`registry/conferences.yaml` is the official, hand-maintained list and the only
conference source for every stage. No test, build step or runtime package may depend
on the workbook or on `openpyxl`.

**Consequences.**
- `openpyxl` is removed from the dev extras; the workbook consistency test is gone.
- A layout test asserts the workbook is absent and that no package references it.
- Adding or changing a conference is a YAML edit within `registry/`.

---

## ADR-018 — Four editions abandoned for now

**Status:** accepted (2026-12-05) **[owner]**

**Context.** Four registered editions have no usable 2026 program: SEA (Southern
Economics Association), MEA (Midwest Economics Association), EEA_AMERICA (Eastern
Economics Association) and ESSFM (European Summer Symposium in Financial Markets).
Two have no legacy folder at all, and the others never published a program.

**Decision.** Remove these four editions from `registry/conferences.yaml` for now.
They are no longer part of the tracked edition set (47 → 43) and are not required to
reach a terminal state. Frozen legacy folders that exist on disk
(`sea2026`, `essfm2026`) are read-only reference and stay untouched.

**Consequences.**
- Registry and documentation counts drop from 47 to 43 editions; no folder is now
  missing relative to the registry.
- `extract/cepr.py` and its ESSFM fixture remain as tested capability for a future
  re-add; only the Makefile target and registry entry are removed.
- Re-adding any of them later is a registry edit plus collection/extraction run.

---

## ADR-019 — Stage 0 SQLite implementation: migration ledger, triggers, file rebuild

**Status:** accepted (2026-12-05)

**Context.** `docs/spec.md` §6 fixes the tables but leaves the mechanism open: how
migrations are ordered and protected, how append-only and audit rules are enforced,
and what "rebuild" means before Stage 1 has a raw-replay pipeline.

**Decision.**
- `schema/migrations/0001_initial.sql` defines all tables, constraints, indexes and
  triggers. Applied migrations are immutable; a change requires a new numbered file.
- `schema/migrate.py` creates the `schema_migration` ledger, applies files in filename
  order, records `(version, name, checksum, applied_at)`, skips applied versions, and
  rejects an applied file whose checksum changed.
- Append-only enforcement lives in `BEFORE UPDATE/DELETE` triggers on `raw_file`,
  `session`, `paper`, `paper_author`, `extraction_run` and `affiliation_match`.
- Current-state auditing lives in `AFTER INSERT/UPDATE/DELETE` triggers on `edition`
  (status, reason, evidence), `institution` and `institution_alias`; they append to
  `audit_event`. The helpers in `schema/audit.py` do not bypass these triggers.
- `schema.db.connect` enables `PRAGMA foreign_keys = ON` and WAL for writable
  connections; `readonly=True` opens `mode=ro`.
- `schema/rebuild.py` removes the SQLite file (and WAL/SHM sidecars) and replays all
  migrations. It never touches `data/raw/`.

**Consequences.**
- At Stage 0 a rebuild is a schema replay only. Stage 1 adds raw replay and Stage 2
  adds extraction replay after the migrations; the file-rebuild contract stays the
  same.
- Because triggers audit direct SQL, a future code path cannot mutate an edition or
  institution without an `audit_event` row.
- Rebuild costs a full re-seed of current-state and derived rows, which is acceptable
  locally and is what replayability requires.





## ADR-020 — Stage 1 registry sync, raw registration and terminal status policy

**Status:** accepted (2026-12-05)

**Context.** Stage 1 has to load 43 hand-edited YAML editions into SQLite, turn the
content-addressed archive into `raw_file` rows, and leave no edition `discovered`
without either collected bytes or a source-level reason.

**Decision.**
- `collect/registry.py` inserts every series, alias and edition and records an
  `audit_event` for each insert or changed field. Status merging is monotonic
  (`discovered` → `collected` → `extracted`); `gone` is terminal and is never applied
  from YAML alone because the schema requires a reason and an evidence raw file.
- `collect/register.py` inserts one `raw_file` row per `<sha256>.meta.json` sidecar.
  Raw-file ids are edition-scoped (`raw_<edition>_<sha256[:16]>`), and the existing
  `UNIQUE(edition_id, sha256)` makes registration idempotent. Sidecars written before
  this ADR default to `rendered` for the browser-captured editions and `static`
  otherwise; new sidecars record `fetch_method` directly.
- An edition is `collected` when at least one 2xx payload is ≥ 2000 bytes. Otherwise
  the edition is `gone` with evidence: the largest archived payload, or (when nothing
  was fetched) the newest fetch-run report written to
  `data/raw/<edition>/evidence/` as a `fetch_method='api'` artifact. Reasons are
  `program_not_published`, `removed`, `robots_disallowed` or `unreachable`.
- Generic program link discovery no longer follows paper, poster or presentation
  attachments (`/program/paper/`, `/program/powerpoint/`, `.pptx`, `.docx`, …).
  Those bytes are not program structure and made the AEA capture balloon.

**Consequences.**
- A re-sync is a no-op on unchanged YAML and can never downgrade collection progress.
- Every terminal status is traceable to an immutable archived artifact.
- `make db-sync` and `make db-register` reproduce the Stage 1 database from the YAML
  registry plus `data/raw/`; the raw archive is never modified or deleted.
- Fetch-run evidence is generated only for editions that produced no payload at all;
  it documents the failure, not program content. Evidence artifacts (`kind:
  evidence`, no HTTP status) are excluded from the "usable payload" test and from
  `_gone_reason`, so a rebuild re-derives the same status and reason instead of
  counting a large evidence JSON as `collected` or flipping `removed` to
  `program_not_published`.

---

## ADR-021 — Bounded concurrent fetching in the generic collector

**Status:** accepted (2026-12-05)

**Context.** A full re-crawl of `pdfm-2026` (Paris December) spent tens of minutes
downloading 55+ paper PDFs. Profiling showed the bytes were fetched over the network,
not read from local disk: `paris-december.eu` serves ~0.13 MB/s per connection, so a
single 1–3 MB PDF takes 5–8 s. The collector fetched every URL **serially**, so wall
time was the sum of all transfers, and the 1 s politeness delay was negligible next to
each download.

**Decision.**
- `collect/program.py` fetches each BFS frontier with a `ThreadPoolExecutor`
  (`--workers`, default 8) and processes outcomes in frontier order. Discovery stays
  sequential and deterministic.
- `PoliteFetcher` throttles per origin with a reserved-slot scheme guarded by a lock,
  so at most one request starts per `--delay` seconds per host regardless of worker
  count. Concurrency hides transfer latency; it does not raise the request rate.
- `archive_page` is safe under concurrent identical writes (first writer wins, others
  reuse the content-addressed payload and sidecar).
- `SOURCE_OVERRIDES` gains `workers`, `max_pages`, `skip_website` and per-edition
  `user_agent`, and records the `iaae-2026` (dead `iaae2026.org` → Editorial Express
  programme), `mye-2026` (parked `smye.org` → `eaye.info/eayeam/`), `cmfr-2026`
  (generic SEC DERA page → the two SEC agenda pages; sec.gov requires a declared
  contact in the User-Agent) and `sfwfir-2026` (404 event page → BSE programme PDF)
  substitutions with their evidence.

**Consequences.**
- The same crawl is ~8× faster on slow origins while remaining polite per host.
- Full re-crawl of all 42 edition sources yields 29 `collected`, 8 `extracted`, 6
  `gone`, and 0 `discovered`; every `gone` row carries a reason and evidence.
- Deterministic frontier ordering keeps run reports reproducible for a fixed source.

---

## ADR-022 — Add Encuentro de Economía Pública and recover removed sources

**Status:** accepted (2026-12-05)

**Context.** The owner supplied live program URLs for editions that Stage 1 had
classified `gone`, and asked to add the XXXIII Encuentro de Economía Pública (EEP)
2026. Several registry assumptions assumed a fixed 43-edition set with a legacy
output folder for every edition.

**Decision.**
- Add series `eep` / edition `eep-2026` (Valladolid, 21–22 May 2026, Universidad de
  Valladolid; program on Editorial Express). The registry is now **44 editions**.
- A new edition may be added without legacy output: `legacy.published_json` and
  `legacy.program_json_url` may be null, and a folder that does not exist on disk is
  tracked in `KNOWN_MISSING_FOLDERS` (`eep2026`) rather than created.
- Recovered sources are recorded in `SOURCE_OVERRIDES` with their evidence:
  `bfsr-2026` (BdI/Bocconi PDF), `cea-2026` (signed Wild Apricot PDF),
  `swcfi-2026` (`swiss-fi.com/past-conferences/2026`), plus `cmfr-2026` and
  `sfwfir-2026` from ADR-021.
- `bdpcepr-2026` and `mofir-2026` remain `gone`: their `cepr.org/system/files/*.pdf`
  links are behind a Cloudflare WAF that returns 403 to plain HTTP, browser-style
  headers, curl metadata and a real headless Chromium session (homepage passes, but
  event pages and `/system/files/` are blocked). The organizer mirrors
  (`bportugal.pt`, `mofir.univ-lyon2.fr`) are 403/NXDOMAIN and there is no Wayback
  snapshot. They require an owner-supplied PDF, like the CEPR Paris source.

**Consequences.**
- Registry/DB counts become 44 series and 44 editions; count assertions and the
  spec/coverage headings are updated from 43 to 44.
- After recovery the DB holds 33 `collected`, 8 `extracted` and 3 `gone` (0
  `discovered`); the remaining `gone` editions are `bdpcepr-2026`, `mofir-2026`
  (CEPR WAF) and `csra-2026` (still 404, no replacement source supplied).
- `cea-2026` is archived from a time-limited signed URL; the bytes are now immutable
  in `data/raw/cea-2026/`, so later expiry does not affect the archive.
- `bdpcepr`/`mofir` stay terminal `gone` with evidence until a fetchable copy exists.

---

## ADR-023 — Retain every program PDF; owner-supplied PDFs; csra legacy reference

**Status:** accepted (2026-12-05)

**Context.** Some programs are only reachable as PDFs, and some sources cannot be
fetched by automated clients (CEPR's Cloudflare WAF) or are delivered through
short-lived signed URLs. The owner supplied the bdpcepr and mofir program PDFs and
asked that every scraped program PDF be kept in a folder. csra's live program is gone
(HTTP 404) but an earlier scraped program exists.

**Decision.**
- New rule: whenever a program is obtained as a PDF, keep a readable copy under
  `data/programs/<edition_id>/<name>.pdf` with a `.meta.json` sidecar (sha256, source
  URL, size). The immutable content-addressed bytes still live under
  `data/raw/<edition>/<sha256>.pdf`; the readable copy is the owner-facing reference.
- `collect.program` saves that copy automatically when a program seed payload is a
  PDF. `collect/ingest.py` ingests owner-supplied local PDFs (used for
  `bdpcepr-2026`/`mofir-2026`) and can backfill from existing `data/raw` PDFs.
- `data/programs/` is local-only (gitignored like `data/raw/`); a `.gitkeep` keeps
  the folder in the tree.
- `csra-2026` stays `gone` (removed) because the live program no longer exists; its
  previously scraped program remains at
  `data/conferences/csra2026/published/data.json` as the reference, recorded in the
  series `notes`.

**Consequences.**
- `bdpcepr-2026` and `mofir-2026` are `collected` from the owner-supplied PDFs,
  bypassing the CEPR WAF offline.
- After this change the DB holds 35 `collected`, 8 `extracted`, 1 `gone` (csra) and
  0 `discovered`.
- Program PDFs survive source expiry or a WAF because they are retained locally.

---

## ADR-024 — V0 keeps occurrence-level authors; person, participation and Parquet are V1

**Status:** accepted (2026-12-05)

**Context.** Program sources do not provide reliable cross-conference person identity
or attendance lists. Homonyms make name-only merging unsafe, and the V0 app only needs
institution-and-year paper queries. A person/participation model would add ambiguous
identity work before the extraction and normalization bottlenecks are solved.

**Decision.**
- `paper_author` remains the author occurrence (one row per paper-author slot);
  `author_name_raw` is preserved verbatim and never merged across conferences.
- Affiliations resolve through `affiliation_match`; there is no separate person table
  and no participation/attendance modelling in V0.
- No Parquet, DuckDB or one-file-per-conference canonical export in V0. Stage 4
  exports query-governed **CSV tables plus `manifest.json`** using the Python standard
  library only; the canonical store is the single `data/conferences.sqlite` file.
- `schema/migrations/0001_initial.sql` stays byte-for-byte unchanged; later schema
  changes ship as new migrations (starting with `0002_stage2_source_fields.sql`).

**Consequences.**
- Cross-conference author counts are not authoritative: the same person may appear as
  several occurrence rows until V1 adds identity resolution.
- V1 can add `person`, `person_name`, `participation` and person links without
  rewriting existing occurrence rows.
- The app answers institution/year paper questions, not person profiles or attendance
  claims, unless a source explicitly states participation.

## ADR-025 — V0 uses the local ROR snapshot; unmatched institutions are kept and flagged

**Status:** accepted (2026-12-05), supersedes the "no ROR download in V0" decision for
affiliation reference data only.

**Context.** The owner wants affiliations resolved against ROR rather than a
hand-built reference alone. A local ROR v2.16 snapshot already exists at
`data/raw/ror/v2.16/` (57 MB CSV, 326 MB JSON); the raw archive is gitignored. Many
real conference affiliations are not in ROR (central-bank departments, programmes,
temporary institutes, misspellings), so dropping them would lose evidence.

**Decision.**
- `normalize/ror.py` reads the local ROR CSV offline. No network and no ROR API call.
- Matched institutions are inserted with `source='ror'`, their ROR id and
  `ror_status='matched'`.
- Every unmatched non-null `affiliation_raw` is still kept: a local institution row
  is created with `source='local'` and `ror_status='unmatched'` (migration 0003), plus
  an `affiliation_match` row preserving the raw string.
- Ambiguous ROR candidates stay `review` with evidence; unknown strings become a
  local flagged institution so the app can display them with an "unmatched" marker.
- No silent fuzzy auto-merge; thresholds are calibrated on the accuracy fixture.
- Person/participation modelling and Parquet remain V1 (ADR-024).

**Consequences.**
- Institution rows and exports carry provenance: ROR id when matched, explicit
  `ror_status='unmatched'` otherwise.
- The ROR snapshot is versioned by path/filename and must be re-copied on a fresh
  clone; `make stage3-check` fails with a clear message when it is absent.
- ROR aliases are imported only for institutions that actually occur, not the whole
  snapshot, keeping the DB small.

---

## ADR-026 — Paper ids use session + normalized title, never paper position

**Status:** accepted (2026-12-06)

**Context.** The Stage 2 persistence code built `paper_id` from the paper's position
inside its session. That made ids positional, contrary to the contract: inserting a
paper earlier in a session shifted every later paper to a new id. Two symptoms appeared
in the database. Re-persisting CEPR Paris after fixing a skipped author produced a
second row for the same paper, and CEBRA's legacy published output contains the same
poster twice with identical title, authors and legacy `paper_id`, which the old scheme
stored as two distinct papers.

**Decision.**
- A paper's identity is `(session_id, normalized title)`, where the title is trimmed,
  whitespace-collapsed and case-folded. `paper_identity()` owns this convention.
- `paper_id` no longer contains the paper index. Author ids remain derived from the
  resulting paper id, author position and raw name.
- Exact duplicate titles in the same session collapse to one paper. The two observed
  CEBRA rows are byte-identical apart from the legacy ordinal, so this is a correction,
  not data loss.
- The CEBRA extraction minimum is corrected from 152 source rows to **151 unique
  papers**; the legacy published JSON keeps its duplicate as historical evidence.
- Existing databases are repaired by a validated full replay from the raw archive, not
  by deleting append-only rows. This preserves the append-only guarantee.

**Consequences.**
- Adding or removing a paper no longer renames its siblings, and replay is idempotent
  across source-order changes.
- The canonical database drops the two duplicate paper rows and their three duplicate
  author rows: 8,966 papers and 18,323 author rows after replay.
- If a future source legitimately publishes two different papers with the same title in
  the same session, the identity rule must be extended with a source-provided id rather
  than reintroducing positional ids.

---

## ADR-027 — Recover EEP, SCFICF, SWCFI and CMRC; retire IRMC 2026

**Status:** accepted (2026-12-06)

**Context.** Four Stage 2 holdouts still had archived programs but no usable published
envelope: EEP's Editorial Express detailed-session page, SCFICF's PDF agenda, SWCFI's
Google Sites page and CMRC's conference timeline. IRMC's live site now advertises the
2027 edition and no longer exposes the 2026 paper program. RES's archived page links
its paper program only through the dynamic Oxford Abstracts portal, which is not in the
raw archive.

**Decision.**
- Extend `extract.program_suite` with offline parsers for EEP (Editorial Express HTML),
  SCFICF (PDF), SWCFI (Google Sites DOM) and CMRC (timeline DOM).
- Preserve source text rather than parse span-level word fragments: SWCFI and CMRC use
  BeautifulSoup block text; EEP skips the generic wrapped-line merger because its
  summary contains unbalanced parentheses.
- Set hand minima from the parsed programs: EEP 86 papers, SCFICF 18, SWCFI 25, CMRC 11.
- Mark `irmc-2026` terminal `gone` with reason `removed`, using the archived 2027
  call-for-papers page as evidence. The legacy 2026 titles had no authors and cannot be
  replayed into the contract.
- Keep `res-2026` `collected` until the Oxford Abstracts program can be captured or the
  owner confirms it is unavailable; do not call it gone on current evidence.
- Update the frozen dataset/affiliation baselines for the four new published outputs and
  clear `eep2026` from the known-missing-folder set.

**Consequences.**
- The DB now has 52 `extracted`, 1 `collected` and 2 `gone` editions; EEP, SCFICF,
  SWCFI and CMRC each pass their minimum.
- The published dataset is 57 folders with 9,357 papers; CMRC is no longer an empty
  edition.
- `res-2026` is the only remaining Stage 2 holdout and is explicitly blocked on a
  replayable capture of its paper program.

---

## ADR-028 — Capture RES 2026 from Oxford Abstracts GraphQL

**Status:** accepted (2026-12-06)

**Context.** ADR-027 left `res-2026` collected because its paper program lived only in
the dynamic Oxford Abstracts virtual-conference app. The app is publicly readable: it
obtains a short-lived public-event bearer token from
`https://app.oxfordabstracts.com/api/virtual/events/<event_id>/hasura-authenticate-event-tokens`,
then queries `https://graphql.oxfordabstracts.com/v1/graphql`. Its `fetch_sessions` and
`titles_page_search` operations expose the full session list and every accepted title
with all authors, institutions and session links.

**Decision.**
- Archive the GraphQL responses as content-addressed raw files under
  `data/raw/res-2026/`, with source URLs identifying the operation
  (`#fetch_sessions`, `#titles_page_search`), plus the rendered program PDF.
- Add `extract.oxford_abstracts`, an offline parser that reads those JSON payloads and
  publishes the standard envelope. It keeps all 137 sessions, maps the 363 unique
  titles to 364 session-paper links (one paper is cross-listed in two sessions), and
  preserves the 755 author-affiliation rows.
- Set the RES minimum to 363 unique titles; the cross-listed duplicate is retained in
  both sessions because paper identity is session-scoped.
- Update the registry to the actual Newcastle, 6–8 July 2026 event metadata and mark
  the edition `extracted`.

**Consequences.**
- Stage 2 is complete: 53 editions are `extracted`, none are `collected`, and 2 are
  `gone` (`csra-2026`, `irmc-2026`).
- The DB has 9,470 papers, 2,710 sessions and 19,263 author rows; RES contributes 364
  papers, 137 sessions and 758 author rows.
- The frozen published-dataset snapshot grows to 9,721 papers, 2,653 sessions and
  18,747 participants across the same 57 folders.
- RES adds three review strings; `KCL` was resolved to King's College London, while
  `Kingston University` and `Middlesex University` remain documented review cases.

---

## ADR-029 — One canonical NBER Summer Institute edition; scrape every sub-conference

**Status:** accepted (2026-12-06)

**Context.** The registry carried two series for the same NBER Summer Institute:
`sic` (legacy full programme) and `nber-si` (a newer partial capture). `sic-2026`
had 51 sessions / 640 papers; `nber-si-2026` had 49 sessions / 380 papers. The two
covered the same Summer Institute, but the NBER copy included schedule rows and bare
speaker names parsed as papers, and it dropped authors on many shared titles. The
Summer Institute is not one programme: it is roughly 50 sub-conferences, each with
its own printable agenda at `conference.nber.org/agenda/simple_printable?conf_id=...`.

**Decision.**
- Remove the duplicate `nber-si` series from `registry/conferences.yaml`; keep
  `sic-2026` as the sole registered Summer Institute edition. The immutable raw
  archive for `nber-si-2026` is retained as historical evidence but is no longer
  registered or extracted.
- Add `collect.nber`: it archives the Summer Institute index, every linked
  sub-conference page (including the two research boot camps) and every printable
  agenda. `sic-2026` now has 107 raw artifacts instead of 2 aggregate pages.
- Add `extract.nber`: one archived agenda becomes one session, named exactly as NBER
  prints it (for example `SI 2026 Development of the American Economy`). Paper
  authors and discussants carry their own affiliations and roles.
- Set the SIC minimum to 639 papers. The new extraction finds 52 sessions (48
  programme meetings, 2 lectures and 2 boot camps) with 639 papers and 2,167 author
  rows.
- Lower the CEPRPS minimum from 63 to 62: one source row has no authors and cannot
  satisfy the shared Document contract.
- Repair the canonical database by a full replay from the raw archive, not by
  deleting append-only rows. Re-import JEL classifications only where the edition
  and normalized title still match (9,065 of 9,507 old rows; the rest were the removed
  NBER duplicate and retitled SIC papers).
- Regenerate normalization and the CSV export from the replayed database.

**Consequences.**
- The registry has 54 editions: 52 `extracted` and 2 `gone` (`csra-2026`,
  `irmc-2026`). The database has 9,125 papers, 2,673 sessions and 18,624 author rows.
- The export manifest has 63,214 rows across the same seven tables.
- SIC now has per-sub-conference raw provenance and current titles. Its 104 retitled
  papers were classified by a targeted run that reused the classifier's resume logic;
  all 639 SIC papers now have a current JEL code. The other 17 unclassified rows are
  legacy extraction artefacts (bare keynote-speaker names), not research papers.

---

## ADR-030 — Production serving: Supabase PostgreSQL + CDN JSON/HTML

**Status:** accepted (2026-12-07) **[owner]**

**Context.** The project moves from a local Streamlit pilot to an online website on a
server. The owner chose Supabase (hosted PostgreSQL) as the serving database, and wants
every visitor-invariant aggregate pre-computed and served from a CDN rather than
recomputed per request. This supersedes the "no cloud" part of ADR-013 for *serving*
only; the canonical build store remains the local SQLite file that the offline pipeline
replays from `data/raw/`.

**Decision.**
- The canonical store stays SQLite; `make serve-build` (`python -m serve.build`) reads it
  read-only and writes `data/serve/`:
  - `postgres/` — `schema.sql` (tables, `citext`, `pg_trgm`, append-only + audit
    triggers, all `v_*` views, the `mv_*` materialised views, a read-only role),
    `load.sql` (`\copy` from `data/*.csv`), `verify.sql`.
  - `json/` — pre-computed aggregates: `global_jel_baseline`, `institutions`,
    `conferences`, `similar_conferences`, `jel`, `jel_by_conference`,
    `home_deadlines`, gzipped `search_index`.
  - `html/` — static home, institution, conference and JEL pages.
  - `manifest.json` — sha256 + byte size for every artefact.
- Convert SQLite idioms to PostgreSQL: `TEXT` timestamps → `timestamptz`, `INTEGER 0/1`
  → `boolean`, `group_concat` → `string_agg`, `strftime` → `now()`, `AUTOINCREMENT` →
  identity, alias keys → `citext` (so the case-variant duplicates SQLite allowed cannot
  recur), `PRAGMA` statements dropped, triggers rewritten as PL/pgSQL.
- Materialise only what is identical for every visitor (the `mv_*` list in the review):
  global JEL baseline, per-institution and per-conference summaries/top-N/JEL profiles,
  similar conferences (cosine on JEL level-2 shares), JEL pages, home deadlines and a
  unified search index. Row-level drill-downs (multi-filter search, author history,
  multi-JEL intersections, free-text, co-author overlap, live A-vs-B) stay as live
  indexed SQL — combinatorial filters are not materialised.
- Every output obeys the approved-only rule (`v_approved_match`) and is deterministic:
  no wall-clock values inside content, all ordered collections sorted.

**Consequences.**
- The site can serve static JSON/HTML from a CDN with ~0 DB round-trips for the common
  pages, and Supabase only for live drill-downs and autocomplete (`pg_trgm`).
- Two schemas now exist (SQLite build, PostgreSQL serve); both are generated from the
  same migrations and views, and a `serve-check` gate asserts the PostgreSQL DDL is
  free of SQLite-only constructs.
- All `paper_jel` gaps are closed by the model: the 17 remaining artefacts (bare
  speaker names, short posters) are classified by `pplx-decider-v1.3`. The
  `classify.inferred` rules remain only as an offline fallback that fires when no API
  key is present (`--only-if-no-key`), never to replace a model decision.

## ADR-031 — Add the International Symposium on Forecasting (ISF); presenter-only papers

**Status:** accepted (2026-12-10) **[owner]**

**Context.** The owner asked to track the International Symposium on Forecasting
(https://isf.forecasters.org/). Its programme is not an agenda but a *Book of Abstracts*:
a flat PDF where each abstract names a presenter with an institution, a list of
co-authors, and an abstract body. The book lists an institution only for the presenter,
not for the co-authors. The 2025 book (Beijing) prints each bold title directly above
its presenter; the 2026 book (Montreal/UQAM) is a re-export whose title blocks were
detached and reflowed, so a title can appear below the abstract it belongs to.

**Decision.**
- Register one `isf` series with `isf-2025` (Beijing, Jun 29–Jul 2), `isf-2026`
  (Montreal/UQAM, Jun 28–Jul 1) and `isf-2027` (Paphos, Cyprus, Jun 20–23) from the
  owner's research.
- Source family `pdf`; collect the two Book-of-Abstracts PDFs with the normal
  `collect.program` path (content-addressed archive under `data/raw/isf-2025|2026`).
- Add `extract/isf_pdf.py`, an offline extractor. It reads the 12pt bold spans as titles
  and the 10pt `Presenter:` lines as presenters, joins a presenter line whose institution
  wraps onto the next line, and records **only the presenter** as each paper's author
  (co-authors are dropped because they carry no institution). One synthetic session
  ("Book of Abstracts") holds every abstract, since the book has no session grid.
- On the mangled 2026 export, titles and presenters are paired by **reading order within
  a page** (one title per presenter, verified 1:1 on every page); a title fragment that
  wrapped onto its own line is folded back. A talk with two presenters sharing one exact
  title keeps a single paper with both presenters (and institutions), rather than
  dropping one.

**Consequences.**
- `isf-2025` (346 papers, 100% presenter-institution coverage) and `isf-2026`
  (258 papers, 259 presenter rows) are `extracted`; minimums are frozen in
  `tests/fixtures/extraction_minimums.yaml`. Two 2026 presenters have no printed
  institution and stay empty (never invented).
- A small number of 2026 titles lost their inter-word spaces in the source PDF and are
  kept verbatim rather than guessed.

## ADR-032 — Programmatic SEO surface: entity sitemaps, JSON-LD, authors noindex

**Status:** accepted (2026-12-10) **[owner]**

**Context.** Long-tail discovery ("[conference] programme 2027", "[institution] conference
papers", "[JEL code] conferences") is the biggest discovery lever. Before this ADR the web
app had a single dynamic sitemap with a fixed `lastModified`, listed only the latest edition
per series and the top 200 institutions, emitted no structured data, shipped generic page
titles, and let every `/author/<raw-name>` page be indexed — thousands of thin, un-merged
occurrence pages (ADR-024) with no canonical or sitemap governance. Crawlers that do not run
JavaScript saw only the server-rendered shell of the conference programme (the paper list
streams client-side).

**Decision.**
- **Canonical host** resolves via `NEXT_PUBLIC_SITE_URL` → `VERCEL_PROJECT_PRODUCTION_URL`
  → localhost, and never falls back to localhost in a deployed build. Canonical tags,
  sitemaps and OpenGraph URLs all derive from `siteUrl()`/`canonicalUrl()`.
- **Entity-split sitemaps** via `generateSitemaps` (`static`, `conferences`, `institutions`,
  `jel`), each capped at 50k URLs. `conferences` lists **every** live edition (historical
  editions rank for "programme <year>"); `institutions` lists **every** institution (paged
  past the PostgREST 1000-row cap); `jel` lists level-1/level-2 codes. A real `/sitemap.xml`
  index links the children (served through a rewrite from `/sitemap-index`, because a route
  folder named `sitemap.xml` collides with the metadata convention).
- **Per-page metadata**: self-canonical + `index, follow` on conference/institution/JEL;
  filter/pagination variants canonicalise to the clean path (and `*?*` is disallowed in
  robots). Titles carry the long-tail phrase ("<series> <year> programme", "JEL <code> ·
  <name> — conferences and papers", "<institution> — conference papers and JEL profile").
- **JSON-LD** `@graph` per page: `Event` (dates, location, host) + `ItemList` (sessions) +
  `BreadcrumbList` on conferences; `ResearchOrganization` (ROR `identifier`/`sameAs`) +
  `ItemList` + breadcrumb on institutions; `DefinedTerm` + `ItemList` + breadcrumb on JEL;
  site-level `WebSite` (+ `SearchAction`) and `Organization` in the root layout. Builders in
  `web/lib/seo.ts` omit any missing field — never invent data.
- **Crawlable prose**: each page renders a server-side "at a glance"/summary sentence and
  the key aggregates in initial HTML, so non-JS crawlers and AI extractors see the facts
  the JSON-LD mirrors without executing the client programme.
- **Authors stay out of search** (reinforces ADR-024): `/author/` is disallowed in
  `robots.txt`, absent from every sitemap, and emits `robots: noindex, follow`.
- **AI crawlers allowed** on the entity pages (GPTBot, OAI-SearchBot, PerplexityBot,
  ClaudeBot, Google-Extended, Applebot, etc.) via `robots.txt`; a small `/llms.txt` maps the
  primary sections.
- **Google Search Console** ownership verified through the `verification.google` metadata
  in the root layout.

**Consequences.**
- Conference, institution and JEL pages are eligible for indexing with rich, consistent
  metadata; actual indexing still requires a deploy to the canonical host and submitting
  `/sitemap.xml` in Search Console / Bing Webmaster Tools.
- Author pages remain crawlable (link equity) but never enter the index.
- Any future page type must set its canonical + robots and, if indexable, be added to the
  matching sitemap child.

## ADR-033 — pSEO hub architecture: deadlines, evergreen series hubs, slug URLs, thin-content guards

**Status:** accepted (2026-12-10) **[owner]**

**Context.** An SEO consultant specified four high-intent page templates (field×deadline
hubs, evergreen series hubs, "map-the-field" JEL hubs, institution radar) plus anti-thin
guardrails, richer structured data, and an internal-linking loop. ADR-032 shipped entity
metadata but the URL layer was edition-centric (`/conference/<editionId>`, bare `/jel/<code>`)
with no deadline or series-hub surfaces and no indexation threshold.

**Decision.**
- **URL architecture (consultant Tier 1–3), old URLs kept via 308:**
  - `/deadlines` (master) and `/deadlines/[code-slug]` — field deadline hubs. New
    `get_deadlines(p_jel, include_closed)` RPC scopes live/closed CFPs to a JEL code via the
    last programme's JEL profile; closed rows power a "recently closed / expect next around
    <Month>" section so a hub never looks empty.
  - `/conferences/[slug]` (evergreen series hub: active-CFP banner, programme size by
    edition, rising JEL topics, top institutions, edition index) and
    `/conferences/[slug]/[year]` (the edition programme/CFP). `get_series_hub(series_id)`
    returns the whole payload in one call. `/conference/[editionId]` now **308-redirects**
    here.
  - `/jel/[code-slug]` — the JEL research hub (top conferences by % share, top institutions,
    latest papers, open-deadline link, `Dataset`). A bare code (`/jel/G2`) **308-redirects**
    to the slug. Implemented inside the single `[slug]` dynamic route (two dynamic siblings
    are ambiguous).
  - `/conferences?jel=<code>` filters series whose **top-3** JEL codes include the code
    (`get_conferences_by_jel`), satisfying the "filter conferences by JEL" request while the
    filtered view stays under the `*?*` robots disallow.
- **Thin-content guard** (`lib/seo.ts` `isIndexable`): institutions `<5 papers and <2
  editions`, JEL `<5 papers`, programme editions `<5 papers` emit `robots: noindex, follow`
  and are excluded from sitemaps. Upcoming editions (no programme) and deadline hubs stay
  indexable.
- **Structured data:** add `Dataset` (methodology, series hub, JEL hub, deadline hub),
  keeping `Event`/`ItemList`/`BreadcrumbList`/`ResearchOrganization`/`DefinedTerm`.
- **GEO/readability:** deadline hubs render a semantic `<table>` with `<th scope>` and a
  dynamic TL;DR sentence; institution radar titles are question-shaped
  ("Where <Institution> economists present most", "Top research topics"); every page keeps a
  server-rendered prose summary.
- **Sitemaps** split into `static, series, editions, institutions, jel, deadlines`, with real
  `lastmod` and below-threshold entities excluded; `/sitemap.xml` index updated.
- **Internal-link loop:** deadline row → series hub + JEL hubs; JEL hub → open deadlines +
  `/conferences?jel=`; institution → series hubs; series hub → editions + institutions.

**Consequences.**
- Search equity for editions/JEL consolidates on the evergreen `/conferences/[slug]/[year]`
  and `/jel/[code-slug]` URLs; the old URLs 308 permanently (Google follows and transfers).
- Internal links in some client components still use `/conference/<id>` and 308-hop once;
  acceptable, and to be migrated to slug links opportunistically.
- Slug↔id resolution is built from the existing `series`/JEL caches (`lib/slugs.ts`); no new
  tables. Adding a new indexable page type means adding a sitemap child + a threshold.


## ADR-034 — Add EWFS 2026 and revive IRMC 2026 from real programmes; re-extract SNB-FRB-BIS 2025

**Status:** accepted (2026-12-11) **[owner]**

**Context.** ADR-027 retired IRMC 2026 as removed/`gone`; the European Winter Finance
Summit (EWFS) had only a placeholder. Both now publish real programmes: EWFS as a static
HTML timetable and IRMC as a landscape-A4 PDF with a plenary schedule plus parallel
tables (A–D), posters and per-paper discussants. The SNB-FRB-BIS GRUV 2025 edition had
an outdated paper count (12) against the archived programme (11).

**Decision.**
- **EWFS 2026** (`ewfs-2026`): scrape the static timetable with a dedicated parser in
  `extract/program_suite.py` (`parse_ewfs`). A session is `Session N - <theme>. Chair:
  Name (Inst)`; papers are the bold linked title plus presenter and optional discussant
  (`Name (Inst)`). Logistics rows (registration, coffee, dinner) are dropped. Result: 6
  sessions, 13 papers.
- **IRMC 2026** (`irmc-2026`) revived from `gone`: new PDF extractor `extract/irmc_pdf.py`
  reads the archived programme offline. It recovers the three plenary/keynote blocks
  (including talks printed in the tabular page footers), the A–D parallel sessions with
  per-column chairs and times, per-paper discussants, and the poster session (wrapped
  title/author lines merged on the closing `)`). Result: 28 sessions, 89 papers, 0
  validation errors. The `gone` status in `legacy` is overridden by re-registering the
  archived PDF and persisting a validated document (full `make stage1-load` then
  `extract.cli`).
- **SNB-FRB-BIS GRUV 2025** re-extracted from the archived programme PDF via
  `parse_snbgruv`: 7 sessions, 11 papers (down from the frozen 12), consistent with the
  11 rows in the programme.
- `tests/fixtures/extraction_minimums.yaml` gains `ewfs-2026: 13` and `irmc-2026: 89`;
  the dataset, registry and affiliation baselines are refreshed for the two added
  editions and the SNB recount.

**Consequences.**
- The served corpus grows to 64 published editions (from 62); `/conferences/irmc-2026`
  and `/conferences/ewfs-2026` now render real programmes while the existing 404/noindex
  thin-content guards still apply until paper thresholds are met.
- IRMC 2027's CFP submission deadline is recorded as 2026-12-11 in the registry (the
  deadline store is registry-only, not an `edition` column).





## ADR-035 — Split institution relations into co-affiliation and co-authorship

**Status:** accepted (2026-12-16)

**Context.** `get_institution_relations` (0075) returned one `coauthoring` list
built from `mv_paper_institutions`: any two institutions appearing on the same
paper counted, so a single author listing two affiliations created a
"co-authorship" edge, and a two-author paper with two affiliations each created
all six institution pairs. The label "co-authoring institutions" over-promised.

**Decision.**
- `get_institution_relations(p_id)` now returns two lists alongside `peers`:
  - `coaffiliation` — the same `paper_author` row has approved matches to both
    the target X and Y (one researcher is affiliated with both institutions).
  - `coauthoring` — two **distinct** `paper_author` rows on the same paper, one
    approved for X and the other for Y. Y may equal X (two different
    researchers from the same institution). Counts papers, not author pairs.
- Both exclude discussant/chair/organizer rows, keep only ROR-matched
  institutions on the Y side, and are capped at 8.
- Implemented in Supabase migration `0077_institution_coaffiliation.sql`
  (SECURITY DEFINER, body reads `v_approved_match`/`paper_author`) and mirrored
  in `shared/d1/functions/relations.ts` (D1 repeats the approved/superseded
  predicate on `affiliation_match`).
- Institution page renders the two lists as side-by-side bubble charts with an
  "i" explainer on each; the co-authorship chart includes the institution
  itself, not linked.

**Consequences.**
- The previous `coauthoring` numbers change: dual-affiliation papers no longer
  inflate co-authorship, and same-institution collaboration is now visible.
- A paper with two authors each holding two affiliations contributes to
  `coaffiliation` per author (up to two partner rows) and to `coauthoring` on
  the four cross-institution pairs, each still counted once per paper.

## ADR-036 — Root-level sitemap children, real lastmod and strict indexability filters

**Status:** accepted (2026-12-16)

**Context.** ADR-032/033 served child sitemaps at `/sitemap/<id>.xml`, listed by a
`/sitemap.xml` index, with `lastmod` set to request time, `<priority>`/`<changefreq>`
tags, and thin-content filtering that could drift from the page `noindex` rules.
Sitemaps.org scopes child sitemaps to URLs below the index's directory, and search
engines ignore `priority`/`changefreq`. Series hubs are standalone, self-canonical
`HTTP 200` pages; author pages are intentionally `noindex` (ADR-024).

**Decision.**
- Children live at root: `/sitemap-static.xml`, `/sitemap-series.xml`,
  `/sitemap-editions.xml`, `/sitemap-institutions.xml`, `/sitemap-jel.xml`,
  `/sitemap-deadlines.xml` (old `/sitemap/<id>.xml` 301s to the root form).
  `/sitemap.xml` lists only non-empty children; >50k URLs split into `-1.xml`, `-2.xml`.
- All sitemap XML uses the sitemaps.org namespace, XML declaration and
  `Content-Type: application/xml; charset=utf-8`; no `<priority>`/`<changefreq>`.
- `<lastmod>` comes only from real data timestamps (currently edition `last_updated`,
  propagated to a series hub as the max of its editions; omitted elsewhere). Index
  child `<lastmod>` is the max URL lastmod in that child; never request time.
- Editions use the same `isEditionIndexable` helper as page robots metadata: include
  published programmes >=5 papers or editions with verified dates/CFP; omit TBA stubs.
  Institutions/JEL use the existing >=3 papers-or-2-editions / >=5 papers thresholds;
  institutions require a persisted canonical slug. Deadline hubs are level-1/2 only.
  Authors stay out entirely.
- `scripts/verify-sitemaps.mjs` verifies index/child XML and every URL (200, canonical
  match, no noindex, canonical origin, no query strings); `scripts/sitemap.test.ts`
  unit-tests the XML contract.

**Consequences.** Crawlers receive only canonical, indexable, self-consistent URLs with
accurate freshness signals. Any new indexable page type must add a root-level child and
update the verifier.

---

## ADR-037 — Update the live D1 corpus by row-level delta, not by full reload

**Status:** accepted (2026-12-17)

**Context.** The Cloudflare D1 serving corpus (`econ-conf-corpus-v2`) had to receive
corrected affiliations (ConfTool plain-block fix, see `docs/efa-2026-conftool.md`) and a
replaced SFS session model. The first plan was a full reload from the slim build:
`INSERT OR IGNORE` of every table, about 200,000 rows written, spread over several days
under the 100,000-row free-tier limit, with the site serving partial data meanwhile.
Two further obstacles: `wrangler d1 export` cannot export FTS5 tables, and
`paper_search.id` is a positional integer, so one insertion renumbers about 17,700 papers
and rewrites every sort table and FTS row.

**Decision.**
- Update the live database with a delta computed against a fresh read of the live
  tables: `UPDATE` for changed papers, `DELETE`/`INSERT` for removed and added papers,
  and matching FTS `'delete'`/insert statements. Implemented in
  `scripts/phase2/d1_delta.py`; runbook `docs/d1-delta-update.md`.
- Keep each existing paper's live `paper_search.id`; assign new ids above the live
  maximum. Sort-table and FTS keys therefore change only for added or removed papers.
- Rehearse every delta on a local copy of the live state and require a match with the
  slim build before any remote write; refuse to apply if live drifted since the pull;
  record applied parts so a rerun skips them.
- Reject a delta that changes `search_text` until an FTS delete-and-insert path exists.
- Do not wipe, recreate or fully reload the database for corrections.

**Consequences.**
- The 2026-12-17 correction wrote 2,634 rows (146 updates, 144 SFS removals, 144
  insertions, and the sort-table and totals changes), against about 200,000 for a reload.
- The canonical-to-D1 path has an explicit rehearsal and verification gate; a no-op delta
  on an unchanged database is the regression test for the tool.
- Bugs found along the way are fixed at the source: `d1_make_seed.py` reads only the
  canonical build (not the stale `data/serve/supabase/live.sqlite`), and
  `build_slim_v2.py` reads the seed's author columns as the seed defines them (author
  slugs had been null).
- Static payloads and the web Worker are still separate steps; `docs/d1-delta-update.md`
  lists what the delta does not cover.

---

## ADR-038 — Curated aliases match the raw affiliation before place-token cleaning

**Status:** accepted (2026-12-17)

**Context.** `normalize/matcher.py` cleans each affiliation string before lookup, and the
cleaning drops a trailing place token (`", Chile"`). An owner-confirmed alias keyed on the
full string (`"Universidad de los Andes, Chile"`) therefore never matched and stayed in
`review`, because the bare name `Universidad de los Andes` is shared by four countries.

**Decision.** `resolve()` looks up curated aliases with the raw string first, then with the
cleaned string. Only exact alias keys are affected; fuzzy matching and the review policy are
unchanged.

**Consequences.** The Oligo Workshop 2026 affiliation resolves to ROR `03v0qd864`. Aliases
added for that edition (each checked in the ROR v2.16 snapshot): Federico II Naples, Reggio
Calabria, HSE, DiSSE Sapienza, Kozminski, ERI-CES (Universitat de València), Delhi School of
Economics (University of Delhi). Two-institution strings (`CSEF and University of Naples
Federico II`, `ZEW-Mannheim and University of Padova`, `Università di Pisa e Accademia
Nazionale dei Lincei`) stay local and flagged.

---

## ADR-039 — Cut D1 row reads: local mirror, filter table, cache until publish

**Status:** accepted (2026-12-18)

**Context.** The free-tier limit of 5M rows read per day was exhausted on 2026-12-17 and
searches failed until the reset. About two thirds of the reads were full-table `LIMIT/OFFSET`
copies made by the delta tool. On the site side, a JEL filter read every paper of the
conference or institution, and `/search` with no query read the corpus for a list it never
displayed.

**Decision.**
- `d1_delta.py` diffs against a local mirror and reads only the rows it changes. This replaces
  the "fresh read of the live tables" of ADR-037.
- Migration `0003_filter_sort` adds `paper_filter_sort`, a year index and year totals.
- `/search` queries papers only when a filter is present.
- Paper pages stay in the edge cache until `DATA_VERSION` changes; a request with a failed D1
  statement is never cached.
- Per-combination static files were rejected (asset count limit).

**Consequences.** The mirror is only right if every live write goes through the tool; `apply`
checks the rows it changes, and `pull` resyncs everything. The migration writes about 73k rows,
so it needs its own day of the 100k write budget.

## ADR-040 — Author pages are indexable; query-string variants are noindex

**Status:** accepted (2026-12-18) **[owner]**

**Context.** ADR-024 and ADR-032 made every `/author/<raw-name>` page `noindex` and
disallowed `/author/` in `robots.txt`. The owner now wants author pages indexed, and wants
only complex query-string URLs (for example `/jel/J?conference=rcea-2026`) kept out of the
index. Those query variants were `index, follow` with a canonical to the clean page.

**Decision.**
- Author pages render `index, follow` with a self-canonical to `/author/<slug>/`. Their
  `noindex` and the Person-schema exclusion comments are removed. The `/author/` disallow
  is removed from `web/app/robots.ts`; the `/search` and `/api/` disallows remain.
- Author pages are listed in a dedicated `/sitemap-authors.xml` child (`authors` in
  `SITEMAP_IDS`). Slugs are re-derived at sitemap time from the static `all_authors` table
  with the seed's `assignSlugs` call, so no payload rebuild is needed.
- Query-string variants on JEL and institution pages render `noindex, follow` through
  `entityRobots()` in `web/lib/seo.ts`, while the canonical still points to the clean URL.
  No `*?*` disallow is added to robots.txt, so crawlers can still see the directive.
- The thin-content thresholds in ADR-033 are unchanged (institutions below 3 papers and
  fewer than 2 editions; JEL below 5 papers; programme editions below 5 papers).

**Consequences.**
- `ADR-024`'s author-noindex rule and `ADR-032`'s "authors never indexed" rule are
  superseded for author pages. Their other rules still apply.
- Roughly 24k author URLs join the sitemap index. Their load on the origin should be watched
  after deploy (see the crawl-burst note in the former robots.ts comment).
- Static series and edition pages do not read `searchParams`, so their query variants still
  rely on the canonical tag only. Making them noindex needs a route-level change.

# Specification — Economics Conference Presentation Tracker

Status: Phase 0 baseline (2026-12-04). Owner: the economist running the project.
Source of truth for requirements: `README.md`. This file translates them into an
implementable design. Decisions and their rationale are in `docs/decisions.md`.

## 1. Objective

Answer one question for a given institution and year:

> Which papers did researchers affiliated with institution X present at tracked
> economics conferences, in which session, at which conference edition?

The app is read-only. The engineering effort goes into a pipeline that is
traceable (every record points to a captured source), replayable (rebuild from raw
archives gives identical output) and tolerant of unstable, heterogeneous sources.

## 2. Scope of V0

| Item | V0 |
|---|---|
| Editions ingested | 10 diverse editions (registry keeps all 44 as metadata) |
| Pilot editions | `afse-2026` (sciencesconf), `aea-2026` (JS-rendered), `eea-2026` (static HTML) |
| Years served | `settings.default_year: 2025` (owner instruction); registered editions are 2026 |
| Storage | Local SQLite (`data/conferences.sqlite`) + local raw archive (`data/raw/`) |
| App | Streamlit, read-only, shared password |
| Out of scope | accounts, payments, schedulers, autonomous agents, cloud sync |

Note: the registry currently contains only **2026** editions. The registry
therefore records `year: 2026` for every edition and `settings.default_year: 2025`
as the app's filter default. Collecting 2025 editions is a future registry edit,
not an invention of data.

## 3. Architecture

```
registry/conferences.yaml
        │  (series, editions, status)
        ▼
   collect/ ──────────► data/raw/<edition>/<sha256>.<ext>   immutable bytes
        │               + raw_file row (url, captured_at, http_status, sha256)
        ▼
   extract/  (reads raw files only) ──► session, paper, paper_author (+ extraction_run)
        │
        ▼
   normalize/ (no network) ──► institution, institution_alias, affiliation_match
        │
        ▼
      app/  (SQLite opened read-only)
```

Hard boundaries:

- `collect/` may use the network; it never parses program content.
- `extract/` reads only files recorded in `raw_file`; it never opens a socket.
- `normalize/` reads `paper_author.affiliation_raw` and local reference data only.
- `app/` opens the database with `mode=ro`.

In the plan's words: **collection never parses; extraction never touches the network.**

## 4. Repository layout

```
registry/   conferences.yaml (versioned, human-edited)
schema/     models + SQL migrations (built first; everything depends on it)
collect/    registry loading, edition discovery, download, raw archiving
extract/    raw file -> structured records; one extractor per source family
normalize/  ROR/local institution matching (deterministic, offline)
app/        minimal read-only Streamlit interface
data/       raw archive + SQLite DB (not versioned) + frozen legacy output
tests/      unit/integration tests + frozen baseline fixtures
docs/       spec.md, decisions.md
legacy/     frozen pre-refactor code and tests (read-only, never modified)
CLAUDE.md   session-start card
```

`registry/` is support data, kept out of `data/` because it **is** versioned and
hand-edited; `data/` holds only machine-generated, non-versioned artifacts.

## 5. Configuration and data stores

### 5.1 Registry YAML

`registry/conferences.yaml` is the single source of conference metadata:

- `settings.default_year` — app default year filter (2025).
- `settings.database` — `data/conferences.sqlite`.
- `settings.raw_archive` — `data/raw`.
- `series[]` — `id`, `name`, `short_name`, `aliases[]`, optional `notes`, `editions[]`.
- `editions[]` — `id`, `year`, `status`, `program_url`, `website_url`,
  `host_institution`, `location{city,country}`, `dates{start,end}`,
  `administrative{submission_deadline,acceptance_date,registration_deadline,program_publication}`,
  `source_family`, `last_scanned_at`, `legacy{…}`, optional `pilot: true`.

Invariants (enforced by `tests/test_registry.py`):

- one `series` per conference family, one `edition` per year;
- `edition.id == f"{series.id}-{edition.year}"`;
- `status` ∈ {`discovered`, `collected`, `extracted`, `gone`};
- unique series ids, edition ids, short names and legacy folders;
- `pilot: true` only on AFSE, AEA, EEA;
- `legacy.folder` points at the frozen per-conference directory; every registry
  folder exists on disk (no missing folders after ADR-018).

The legacy xlsx workbook (`data/Conferences_list.xlsx`) was retired on 2026-12-05
(ADR-017). `registry/conferences.yaml` is the sole source; all edits happen in the
YAML. Runtime code must read the YAML, never a workbook.

### 5.2 Raw archive (immutable)

```
data/raw/<edition_id>/<sha256>.<ext>      payload bytes, exactly as downloaded
data/raw/<edition_id>/<sha256>.meta.json  url, captured_at, http_status, content_type,
                                          redirect chain, headers, fetch method, edition_id
```

- Content-addressed: re-collecting identical bytes writes no new payload; a changed
  page writes a new file and the old one is kept.
- No process may modify or delete a file under `data/raw/`.
- Unreachable/removed sources set `edition.status = 'gone'`; nothing is deleted.
- Dynamic sites (ConfTool, JS pages) archive the rendered HTML and, where practical,
  the JSON responses used to render it.

### 5.3 SQLite database

- One file: `data/conferences.sqlite` (gitignored, WAL mode).
- `PRAGMA foreign_keys = ON` on every connection.
- Opened read-only (`mode=ro` URI) by `app/` and by any analytics/test code that
  must not mutate data.
- Migrations are ordered SQL files in `schema/migrations/`, applied by
  `schema/migrate.py`, recorded in `schema_migration`.

### 5.4 Frozen legacy output

`data/conferences/<folder>/{raw,parsed,normalized,published,candidates}` is the
pre-refactor pipeline output. It is **read-only reference** (see ADR-008):

- used to port extraction logic and as a data baseline;
- its `raw/` directories contain parsed JSON, not source bytes — they are not a
  valid raw archive for the new pipeline;
- it is never modified by the new code.

## 6. Proposed schema (Stage 0)

Conventions:

- SQLite 3, `TEXT` ids, UTC ISO-8601 timestamps, `NULL` means "not in the source".
- Content-derived ids (deterministic hashes), never list positions or scrape times.
- **Append-only tables**: `raw_file`, `session`, `paper`, `paper_author`,
  `paper_jel`, `extraction_run`, `affiliation_match`. No `UPDATE`, no `DELETE`.
- **Current-state tables**: `series`, `edition`, `institution`,
  `institution_alias`. Every mutation is written to `audit_event`.
- Workflow corrections never rewrite history: a review inserts a new
  `affiliation_match` row that supersedes the previous one, and a confirmed match
  inserts a permanent `institution_alias`.

### 6.1 Core entities

| Table | Columns (PK first) | Constraints / notes |
|---|---|---|
| `series` | `series_id`, `name`, `short_name`, `notes`, `created_at` | `short_name` unique; mirrors registry `series[]` |
| `series_alias` | `series_id`, `alias` | PK(series_id, alias); searchable names (ASSA, EEA-ESEM) |
| `edition` | `edition_id`, `series_id`, `year`, `status`, `status_reason`, `status_evidence_raw_file_id`, `program_url`, `website_url`, `host_institution`, `city`, `country`, `start_date`, `end_date`, `last_scanned_at`, `created_at` | FK series; `status` CHECK; `status_reason` required when `status='gone'`; UNIQUE(series_id, year) |
| `raw_file` | `raw_file_id`, `edition_id`, `source_url`, `captured_at`, `http_status`, `content_type`, `sha256`, `storage_path`, `byte_size`, `headers_json`, `fetch_method` | FK edition; UNIQUE(edition_id, sha256); `fetch_method` ∈ static/rendered/api; immutable |
| `session` | `session_id`, `edition_id`, `raw_file_id`, `name`, `starts_at`, `room`, `ordinal`, `extractor_name`, `extractor_version`, `extracted_at` | FKs; `raw_file_id` NOT NULL; append-only |
| `paper` | `paper_id`, `session_id`, `raw_file_id`, `title`, `abstract`, `paper_url`, `doi`, `external_paper_id`, `verify_status`, `extractor_name`, `extractor_version`, `extracted_at` | FKs; `title` NOT NULL; `paper_url`/`doi`/`external_paper_id` nullable (0002); `verify_status` ∈ verified/missing_from_raw; append-only |
| `paper_author` | `paper_author_id`, `paper_id`, `raw_file_id`, `author_name_raw`, `affiliation_raw`, `position`, `is_presenter`, `role`, `extractor_name`, `extractor_version`, `extracted_at` | FK paper; UNIQUE(paper_id, position); raw text preserved verbatim; `is_presenter` NULL = source did not state it; `role` ∈ author/presenter/discussant/chair/organizer/other only when the source labels it (0002); append-only. Rows with `role` ∈ discussant/chair/organizer are stored but excluded from author lists, the author index, authorship counts and institution paper counts (0007); `NULL` role counts as an author |
| `institution` | `institution_id`, `ror_id`, `canonical_name`, `country`, `source`, `ror_status`, `created_at` | `ror_id` UNIQUE NULL; `source` ∈ ror/local/manual; `ror_status` ∈ matched/unmatched (0003) |
| `institution_alias` | `alias`, `institution_id`, `source`, `created_at` | normalized alias PK; `source` ∈ exact/alias/manual/llm |
| `affiliation_match` | `affiliation_match_id`, `paper_author_id`, `raw_file_id`, `affiliation_raw`, `institution_id`, `method`, `confidence`, `status`, `evidence_json`, `supersedes`, `created_at` | FK paper_author; `raw_file_id` NOT NULL; `method` ∈ exact/alias/fuzzy/llm/manual; `status` ∈ auto/review/confirmed/rejected; `confidence` 0–1; append-only; `supersedes` → previous match |

### 6.2 Supporting tables

| Table | Purpose |
|---|---|
| `extraction_run` | one row per extractor execution: `run_id`, `edition_id`, `raw_file_id`, `extractor_name`, `extractor_version`, `status`, `metrics_json`, `started_at`, `finished_at`, `error` |
| `paper_jel` | append-only JEL classification: `paper_jel_id`, `paper_id`, `letter`, `code`, `code_description`, `confidence`, `letter_confidence`, `program_jel`, `program_jel_source`, `model`, `classified_at`, `supersedes` (0006). `v_current_paper_jel` exposes the chain head; `v_paper_jel` adds title, authors and score. Written only by the explicit `classify/` stage, never by collect/extract/normalize/app |
| `schema_migration` | `version`, `name`, `applied_at`, `checksum` — applied migration ledger |
| `audit_event` | `event_id`, `entity`, `entity_id`, `field`, `old_value`, `new_value`, `actor`, `created_at` — records every mutation of a current-state table |

### 6.3 Provenance chain (traceability requirement)

```
series ← edition ← raw_file ← session ← paper ← paper_author ← affiliation_match → institution
                                  paper.raw_file_id   paper_author.raw_file_id   affiliation_match.raw_file_id
```

- Every `paper`, `session`, `paper_author`, `extraction_run` and `affiliation_match`
  carries the exact `raw_file_id` it was derived from, plus extractor name/version
  and timestamp where applicable.
- `raw_file` carries URL, capture timestamp, HTTP status, sha256 and storage path.
- Walking `paper_author → raw_file` must always succeed (FK, tested).

### 6.4 Indexes

`paper(session_id)`, `paper_author(paper_id)`, `affiliation_match(paper_author_id)`,
`affiliation_match(status)`, `raw_file(edition_id)`, `raw_file(sha256)`,
`institution(canonical_name)`, `institution_alias(institution_id)`,
`session(edition_id)`, `paper_jel(paper_id)`, `paper_jel(code)`,
`paper_jel(supersedes)`.

### 6.5 Append-only enforcement

- SQL triggers `BEFORE UPDATE`/`BEFORE DELETE` raise `ABORT` on append-only tables.
- `tests/test_schema.py` scans migration SQL and fails on `DELETE FROM` /
  `TRUNCATE` / `DROP TABLE`, and the migration ledger rejects a changed checksum.
- No operation in the pipeline issues `UPDATE` on derived record tables; rescans
  insert a new `extraction_run` + new records.
- Current-state tables are audited by SQL triggers: `edition.status` (plus reason
  and evidence), `institution` and `institution_alias` writes append to `audit_event`.

### 6.6 Stage 0 acceptance test (implemented)

`schema/migrate.py` applies `schema/migrations/0001_initial.sql` and records it in
`schema_migration` (version, name, checksum, applied_at). `schema/rebuild.py` wipes
the database file and replays the migrations; the raw archive is never touched.
`tests/test_schema.py` inserts one series → edition → raw_file → session → paper →
paper_author → affiliation_match and verifies:

1. the join back to `raw_file.sha256`/storage path matches the captured file;
2. `UPDATE`/`DELETE` on every append-only table abort;
3. rerunning migrations is a no-op and a changed applied migration is rejected;
4. `PRAGMA foreign_key_check` is empty and a `mode=ro` connection cannot write;
5. rebuilding produces the same `sqlite_master` as a fresh migration.

Commands: `make db-migrate`, `make db-rebuild`, `make schema-check`.

### 6.7 Stage 4 views and export (migrations 0003–0004)

`0002_stage2_source_fields.sql` adds the nullable paper source fields and rebuilds
`paper_author` with a nullable `is_presenter` and a nullable `role`.
`0003_institution_ror_status.sql` adds the `institution.ror_status` flag (ADR-025).
`0004_views.sql` adds the views; they and every export expose **only**
`affiliation_match.status IN ('auto','confirmed')`, excluding rows superseded by a
newer match:

- `v_approved_match` — current approved matches (`auto`/`confirmed`, not superseded).
- `v_paper_authors` — one row per paper-author with edition/series/year, session,
  paper, raw author name, position, `is_presenter`, `role`, and aggregated approved
  institutions.
- `v_paper_author_institutions` — one row per approved paper-author-institution match,
  preserving `affiliation_raw`; the normalized CSV export source.
- `v_edition_summaries` — per-edition session/paper/author/affiliation/institution counts.
- `v_institution_papers` — approved institution → edition → session → paper → author;
  the app search view.

Exports are CSV tables plus `manifest.json` under `data/exports/`, written with the
Python standard library only (UTF-8, `newline=""`, stable column order, ISO-8601
timestamps, per-file row count and sha256). No Parquet in V0 (ADR-024). The eight
exported tables include `paper_jel.csv` (current JEL head per paper).

### 6b. Production serving layer (ADR-030)

`serve/` turns the canonical SQLite database into the artefacts the online site
serves; it is an output stage, never part of collect/extract/normalize/app.

- `serve/postgres` emits a Supabase schema: the same tables with `timestamptz`,
  `boolean`, `citext` aliases, the append-only + audit triggers, all `v_*` views and
  the `mv_*` materialised views, plus `load.sql` (`\copy` from `data/*.csv`).
- `serve/aggregates` computes every pre-computable aggregate once: global JEL
  baseline, institution and conference summaries, JEL pages, similar conferences and
  a search index. Row-level, multi-filter searches stay as live indexed SQL.
- Content-hashed JSON (CDN) and static HTML are deterministic: two runs on the same
  database are byte-identical.

## 7. Stage contracts and acceptance criteria

Working protocol: tests first, then implementation, then a report with measured
numbers. One stage or one source family at a time.

### Stage 1 — `collect/`

- Loads `registry/conferences.yaml`, validates it, and syncs series/editions to SQLite.
- `fetch(edition) -> raw_file`: honest `User-Agent`, robots.txt check, per-host rate
  limit, retries/backoff, stores bytes + metadata under `data/raw/<edition_id>/`.
- **ConfTool family (implemented in `collect/conftool.py`):** day-page discovery of
  `form_session` ids, sequential 1.5 s requests, content-addressed HTML archive and a
  fetch-run report. `robots.txt` is checked by default; `--ignore-robots` is only for
  the owner-authorized EFA source (ADR-015).
- Re-collecting unchanged content creates no duplicate (same sha256); changed content
  creates a new raw file and keeps the old one.
- Unreachable source marks the edition `gone`; nothing is deleted.
- **Stage 1 implementation:** `collect/registry.py` syncs all 44 YAML editions and
  aliases into SQLite with an `audit_event` per insert/change (monotonic status);
  `collect/register.py` inserts `raw_file` rows from the immutable `<sha256>.meta.json`
  sidecars and drives each edition to `collected` or `gone` with a reason and an
  evidence `raw_file_id`. `make db-sync` and `make db-register` are the entry points.
- **No program parsing in this package.**
- Acceptance: replaying a fetch does not duplicate; a changed fixture creates a new
  raw file; `gone` transition is recorded; a test asserts `collect/` never imports
  `extract/` and never calls `BeautifulSoup`/`fitz`.

### Stage 2 — `extract/`

- Contract: `extract(raw_file) -> Document` where Document = sessions, papers,
  authors (`author_name_raw`, `affiliation_raw`), validated against the schema.
- Paper identity is `(session_id, normalized title)`; ids never depend on the paper's
  position in the source, and exact duplicate titles in one session collapse to one
  paper (ADR-026).
- One extractor per source family: `pdf`, `static_html`, `conftool`, `sciencesconf`,
  `custom` (JS-rendered or API-backed, replayed from archived bytes). No network calls.
- **Oxford Abstracts family:** the public virtual-conference app is a Hasura GraphQL
  client. Archive its `fetch_sessions` and `titles_page_search` responses, then parse
  them offline with `extract.oxford_abstracts`; RES 2026 uses this path (ADR-028).
- **ConfTool family (implemented in `extract/conftool.py`):** each paper has a
  numbered affiliation list and each author carries `<sup>N</sup>` markers. Map each
  author to only their numbered institution(s); never assign the whole paper list to
  every author. Capture abstracts (joining paragraphs), discussants, PDF links,
  chair institution and external paper ids. Validate unresolved superscripts, missing
  mappings and HTML artefacts. Legacy evidence: IFABS 2026 has 96 of 174 multi-author
  papers with every author sharing the same ≥2 institutions (ADR-015).
- Every title/author is verified against the raw text; failures are flagged, not
  silently accepted. Sanity checks: minimum paper count per edition, required
  fields, no empty results, duplicate detection → an `extraction_run` with
  `status='failed'`, never partial silent data.
- Tests use real archived fixtures with hand-written expected output for 3–4
  sessions per pilot edition.
- Acceptance: ≥95% papers recovered, ≥98% fields correct on a hand-verified sample;
  zero/anomalous output raises an error.

### Stage 3 — `normalize/`

1. Reference registry: the local ROR v2.16 CSV (offline, no API; ADR-025) plus
   curated aliases and local additions for central banks/think tanks. Matched rows
   carry the ROR id; unmatched raw affiliations are kept and flagged.
2. Deterministic: exact → alias → fuzzy (accents, case, punctuation, abbreviations,
   language variants). Every match stores method and confidence.
3. LLM only for ambiguous candidates: structured output, may answer "unknown",
   cached by `sha256(prompt_version + input)`.
- Below-threshold matches get `status='review'` and are never exposed by the app.
- Confirmed decisions create permanent aliases reused later.
- **Known defect to avoid (ADR-014):** the legacy `split_affiliations` split compound
  names on "and" and produced 383 false multi-affiliations dataset-wide (95 in AEA;
  e.g. "London School of Economics and Political Science", "Shanghai University of
  Finance and Economics"). Match compound names whole first; split only on
  unambiguous separators and known-institution conjunctions; preserve the raw string.
- Acceptance: ≥95% of affiliations for the 200 most frequent institutions map
  correctly; zero false splits on the pilot sample; no low-confidence match
  published without review.

### Stage 4 — `app/`

- Streamlit, read-only SQLite (`mode=ro`).
- Institution search with autocomplete over canonical names and aliases.
- Year filter default `settings.default_year` (2025).
- Results: conference, edition, session, paper title, authors, affiliations.
- CSV export; shared password for the pilot.
- Acceptance: known-institution query returns correct results in seconds and the
  owner confirms a few cases by hand.

## 8. Test strategy and frozen baselines

- `tests/test_schema.py` — Stage 0 migrations/ledger, all tables, NOT NULL
  `raw_file_id`, append-only triggers, audit events, traceability, FK/read-only
  connection and rebuild.
- `tests/test_registry.py` — registry YAML invariants + consistency with the frozen
  registry (44 editions, 3 pilots, unique ids, valid statuses/URLs/dates).
- `tests/test_pilot_dataset.py` — exact statistics for AFSE/AEA/EEA: sessions,
  papers, author slots, unique authors, participants, participants without
  affiliation, two-affiliation authors, multi-affiliation authors, duplicate ids,
  sessions without papers. Plus structural invariants (every paper has an author,
  every author is a known participant, unique session/paper ids).
- `tests/test_dataset_snapshot.py` — dataset-wide baseline over all 45 published
  editions: totals, the 12 known empty editions, 1,267 participants without
  affiliation, 2,790 with ≥2 affiliations, 5 duplicate person ids.
- `tests/test_docs_contract.py` — spec/decisions/CLAUDE documents keep all required
  entities, ADRs and layout references.
- `tests/test_layout.py` — five-folder skeleton, packaging, ignore rules, no
  cross-stage imports, no cloud (Supabase) dependency.
- The pilot fixtures are a **frozen legacy baseline**, not a quality target. They
  change only when the new pipeline deliberately replaces the legacy output, and
  the change must be explained in `docs/decisions.md`.

Baseline (measured 2026-12-04 on the frozen legacy output):

| Pilot | Sessions | Papers | Author slots | Participants | No affiliation | ≥2 affiliations |
|---|---|---|---|---|---|---|
| AFSE | 39 | 129 | 129 | 128 | 128 | 0 |
| AEA/ASSA | 534 | 2,192 | 5,263 | 4,527 | 0 | 270 |
| EEA | 216 | 787 | 787 | 778 | 137 | 69 |

## 9. Open questions / deferred decisions

1. **ROR import** — resolved by ADR-025: V0 reads a local ROR v2.16 snapshot offline
   and keeps unmatched institutions as flagged local rows. Refresh policy and licence
   review remain for a later snapshot update.
2. **LLM provider and budget** — no LLM calls are implemented or authorised yet; the
   design reserves a schema-constrained, hash-cached adapter.
3. **2025 editions** — the registry currently contains only 2026; adding 2025 editions is a
   registry edit plus collection run, not a code change.
4. **Series names** — `series.name` was copied from the original workbook and may contain
   edition-specific text (e.g. "74e Congres"). Clean it up by hand when adding a
   second edition to a series.
5. **Legacy data removal** — `data/conferences/` (166 MB) stays for reference; a
   future decision will archive or drop it once the new pipeline reproduces the
   pilots.
6. **Person, participation and Parquet (V1)** — `person`, `person_name`,
   `participation`, cross-conference person identity and Parquet exports are deferred
   to V1 (ADR-024). V0 keeps occurrence-level `paper_author` rows and exports CSV plus
   `manifest.json`; the deferred design must not be treated as a Stage 0/2
   requirement.



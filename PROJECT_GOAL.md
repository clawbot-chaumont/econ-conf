# Project goal

**Role of this file:** the large vision, scope, delivery phases and definition of done.
It explains *what we are building and why*. Live progress belongs only in `TODO.md`;
technical detail belongs in `docs/spec.md`; agent procedure belongs in `CLAUDE.md`.

## Vision

Make visible, from public conference programmes, **which institutions are actually
presenting economics research, where, and with whom**.

The product answers questions that are currently answered by reading hundreds of
programme pages by hand:

- Which papers did researchers from institution X present this year, in which
  sessions and at which conferences?
- How do peer departments or central banks compare in conference footprint?
- Which conferences are genuinely international, and which are dominated by the
  organiser's network?
- Which institutions are active on a topic or method before it appears in journals?

The first users are academic and institutional economists, starting with the owner's
colleagues. The UI is deliberately small. The hard, valuable part is a pipeline that
is **traceable, replayable and tolerant of messy, disappearing sources**.

## Product definition

For a chosen institution and year, the read-only app returns every paper presented by
an affiliated author at a tracked conference edition, with:

- conference series and edition year;
- session name, date/time and room where available;
- paper title;
- authors and their raw affiliations;
- presenter/role flags when the source states them.

V0 is local: SQLite, a local immutable raw archive, CSV export and a minimal
Streamlit page with an optional shared password. No cloud dependency is required.

## What "done" means

The project is finished only when all of the following are true:

1. **Every registered edition is terminal.** Each of the 54 editions in
   `registry/conferences.yaml` is either `extracted` with database evidence and
   quality gates passed, or `gone` with a reason and captured evidence. No edition
   remains `discovered` or `collected` at final verification.
2. **The data is trustworthy.** Per-edition minimums pass, authors map to their own
   affiliations, every non-empty affiliation is matched or explicitly flagged, and
   no low-confidence match is silently exposed.
3. **The pipeline is replayable.** Rebuilding derived data from `data/raw/`
   reproduces the same canonical output, with no network or LLM dependency.
4. **The product works.** A known institution query returns correct results quickly,
   the owner has hand-checked representative cases, and at least five colleagues have
   used the pilot and returned feedback.
5. **The repository is clean.** `make verify` is green from a fresh install, docs and
   ADRs match the implementation, and no known defect is hidden.

A terminal edition is defined as:

| State | Meaning | Evidence |
|---|---|---|
| `extracted` | Program obtained, parsed and validated | raw file + succeeded `extraction_run` + session/paper/author rows |
| `gone` | No usable program can be obtained | `status_reason` + latest raw evidence + `last_scanned_at` |

## Architecture

```
registry/conferences.yaml
        │
        ▼
   collect/ ──────────► data/raw/<edition>/<sha256>.<ext>   immutable bytes
        │               + raw_file row (URL, captured_at, status, sha256)
        ▼
   extract/  (offline) ──► session, paper, paper_author (+ extraction_run)
        │
        ▼
   normalize/ (offline) ──► institution, institution_alias, affiliation_match
        │
        ▼
      app/  (SQLite mode=ro)  ──► search, results, CSV export
```

Hard boundaries:

- `collect/` may use the network; it never parses program content.
- `extract/` reads only archived files; it never opens a socket.
- `normalize/` uses the local ROR snapshot and curated aliases; no network.
- `app/` opens SQLite read-only and exposes approved matches only.
- `legacy/` is frozen reference code; it is never modified or imported.

## Delivery phases

### Phase 0 — Foundations (done)

Freeze the legacy implementation, define the repository layout, create the YAML
registry, document the spec and decisions, and establish the test and quality gates.

### Phase 1 — Collection (done)

Load the registry into SQLite, discover and download programme sources, archive raw
bytes immutably, and drive every edition to a terminal collection state with evidence
when a source cannot be obtained.

### Phase 2 — Extraction (in progress)

Implement one offline extractor per source family, validate a shared `Document`
contract, persist sessions/papers/authors with provenance, enforce per-edition
minimums, and reach every collected edition with either extracted rows or a justified
terminal `gone` state.

Completion requires all registered editions to be terminal. The remaining editions and
their specific next actions are tracked in `TODO.md`, not here.

### Phase 3 — Normalization (done)

Materialise canonical institutions from the local ROR snapshot, apply deterministic
exact/alias/fuzzy matching, preserve unmatched strings as flagged local institutions,
support review/confirmation through append-only supersession, and prove accuracy on
curated and random samples. Residual unmatched-sample auditing is tracked in
`TODO.md`.

### Phase 4 — Product surface (done)

Expose approved-only views, CSV export with a hashed manifest, a read-only query layer,
and the Streamlit page with institution search, year filter and CSV download. The
remaining work is owner hand-checking of pilot cases.

### Phase 5 — Integrity and closeout (open)

Verify replay and traceability end to end, refresh documentation and ADRs, run the
final gate from a fresh environment, collect pilot feedback, and close every TODO
item.

## Acceptance model

Detailed, testable criteria are encoded in the test suite and the stage contracts.
The stable reference IDs are:

| Area | IDs | Proof |
|---|---|---|
| Non-negotiable invariants | `INV-01`…`INV-08` | import boundaries, trigger tests, replay hashes, FK checks |
| Schema | `S0-01`…`S0-10` | migration, traceability, append-only and audit tests |
| Collection | `S1-01`…`S1-10` | registry sync, raw metadata, status and boundary tests |
| Extraction | `S2-01`…`S2-14` | Document contract, persistence, minimums, replay and coverage |
| Normalization | `S3-01`…`S3-10` | coverage, review policy, accuracy fixtures and coverage |
| App and export | `S4-01`…`S4-12` | read-only query, views, export and latency tests |
| Integrity | `D-01`…`D-08` | FK, raw hashes, rebuild hash, stable IDs, no secrets |
| Documentation | `DOC-01`…`DOC-06` | spec/ADR/status consistency and docs contract tests |

An acceptance criterion may gain detail, but it may not be weakened. New architectural
assumptions go into `docs/decisions.md` as an ADR. A minimum paper count may not be
lowered without a new hand count and an ADR.

## Quality gates

Run after every change:

```bash
make check      # lint + full test suite + package build
```

Final gate:

```bash
make verify     # check + coverage + registry/data/docs/schema/stage/app/export checks
```

Individual gates:

```bash
make lint
make test
make build
make coverage
make registry-check
make data-audit
make docs-check
make schema-check
make stage1-check
make stage2-check
make stage3-check
make stage4-check
make app-check
make conftool-check
make export-check
```

| Gate | Threshold |
|---|---|
| Lint | 0 lint errors |
| Tests | 100% pass, 0 unexpected skips, 0 xfails in the new pipeline |
| Coverage | ≥ 80% overall; each pipeline package ≥ 75%; `app/` ≥ 60% |
| Build | sdist and wheel build successfully |
| Network | 0 network calls during tests |
| Determinism | two runs produce identical canonical output |
| Fresh install | `make install && make verify` works from a clean clone on Python 3.11+ |
| Secrets | no credentials or service keys in the repository |

This is a Python project. `npm test`, `npm run lint` and `npm run build` do not apply;
the `make` targets above are the equivalents.

## Constraints and owner decisions

- **Local only.** SQLite and local files; Supabase/cloud sync is abandoned.
- **Python 3.11+**, pytest, ruff; tests must run offline and deterministically.
- `registry/conferences.yaml` is the sole conference source; the legacy workbook is
  retired (ADR-017).
- ROR v2.16 is used from a local snapshot; no download at runtime (ADR-025).
- Unmatched institutions are kept as `source='local'`, `ror_status='unmatched'`, not
  guessed or deleted.
- Confirmed review decisions become permanent aliases; match history is append-only.
- ConfTool collection is authorized for EFA only; other hosts need explicit owner
  authorization (ADR-015).
- `settings.default_year` is 2025; the registry currently tracks 2026 editions plus
  `ec2-2025`.
- `legacy/` and the `0001_initial.sql` baseline are frozen; changes use new files or
  new migrations.

## Non-goals for V0

Accounts, payments, scheduled daily updates, autonomous maintenance agents, cloud
storage, a polished production front end, more than the registered conference set,
person-level deduplication across papers, participation tables, and Parquet export.

## References

- `README.md` — project overview and quick start.
- `TODO.md` — live progress and next actions.
- `docs/spec.md` — architecture, schema and stage contracts.
- `docs/decisions.md` — ADR-001…ADR-025 and owner decisions.
- `docs/ror-validation-2026-12-06.md` — ROR audit evidence.
- `tests/` — executable acceptance criteria and frozen baselines.

# PROJECT.md: Economics Conference Presentation Tracker

> Audience: an AI coding agent that will design and build this project with a human economist (the owner).
> Read this file at the start of every session. If anything here conflicts with a request, flag the conflict and ask before proceeding.

## 1. Mission

Build a data pipeline and a minimal web app that answers one question:

> "For institution X, which papers did its researchers present at economics conferences last year, and where?"

Users enter an institution name (e.g. Paris Dauphine, Harvard, European Central Bank). The app returns every paper presented by an affiliated author at tracked conferences (EEA, NBER Summer Institute, etc.) in a given year, with conference, session, title and authors.

**Users:** academic and institutional economists. The first users are the owner's colleagues (pilot).
**Why it is hard:** sources are unstable, formats are heterogeneous, affiliations are free text, and sources disappear. The engineering challenge is a pipeline that is traceable, replayable and tolerant of mess, not the UI.

## 2. Non-negotiable rules

These override convenience. Violating one is a bug, even if tests pass.

1. **Raw data is immutable.** Never modify or delete an archived raw file.
2. **Structured data is append-only.** Version records; never overwrite or delete them. A rescan creates new versions.
3. **Download and interpret are separate steps.** Collection never parses; extraction never touches the network.
4. **Everything is replayable.** Wiping all derived tables and rebuilding from raw archives must reproduce the same result (LLM steps must be cached by input hash so replays are deterministic and cheap).
5. **Everything is traceable.** Every structured record links to its source: URL, capture timestamp, raw file ID.
6. **Never publish uncertain matches silently.** Low-confidence institution matches go to a review queue.
7. **Never invent data.** If a field is not in the source, it is null. Extraction output must be verifiable against the raw text.
8. **Respect sources.** Check each site's terms and robots.txt, rate-limit requests, identify the crawler honestly. If a source forbids automated collection, stop and ask the owner.

## 3. Pipeline overview

```
registry ──► collect ──► raw archive ──► extract ──► structured records ──► normalize ──► app
(series,     (download,   (immutable      (per source   (papers, authors,     (institution    (search,
 editions)    no parsing)  files + meta)    family)      raw affiliations)      IDs)           export)
```

Repository layout (five code folders, plus support):

```
schema/      data models and migrations (built first, everything depends on it)
collect/     conference registry, edition discovery, download, raw archiving
extract/     raw files -> structured records, one extractor per source family
normalize/   institution consolidation (ROR + aliases + LLM for ambiguous cases)
app/         minimal read-only interface
data/        raw archives and databases (NOT versioned in Git)
tests/       unit tests, integration tests, fixtures
docs/        spec.md, decisions.md (architecture decision log)
legacy/      previous code: read-only reference, never modify
CLAUDE.md    short version of this file for session start
```

## 4. Stages

Work one stage at a time. For each stage: explain the design, wait for owner approval, write tests first, implement, then report against the acceptance criteria.

### Stage 0: Schema (`schema/`)

Define the data model before any other code. Proposed starting point (challenge it if you see problems, and record the decision):

| Entity | Key fields |
|---|---|
| `series` | id, name, aliases, notes (e.g. EEA, NBER Summer Institute) |
| `edition` | id, series_id, year, program_url, status (`discovered`, `collected`, `extracted`, `gone`), last_scanned_at |
| `raw_file` | id, edition_id, source_url, captured_at, content_type, sha256, storage_path, http_status |
| `session` | id, edition_id, name, datetime, room, raw_file_id |
| `paper` | id, session_id, title, abstract (nullable), raw_file_id, extractor_name, extractor_version, extracted_at |
| `paper_author` | id, paper_id, author_name_raw, affiliation_raw, position |
| `institution` | id, ror_id (nullable), canonical_name, country, aliases |
| `affiliation_match` | id, affiliation_raw, institution_id, method (`exact`, `alias`, `fuzzy`, `llm`, `manual`), confidence, status (`auto`, `review`, `confirmed`, `rejected`), created_at |

Notes:
- Raw affiliation text is always preserved next to the normalized link.
- Records carry extraction version and timestamp so older and newer versions coexist.
- A paper may have several authors, and an author may have several affiliations.

**Done when:** migrations run, the model is documented in `docs/spec.md`, and an example record can be inserted and traced back to its raw file.

### Stage 1: Collection (`collect/`)

**Registry:** a series table plus an edition table. The edition table absorbs URL changes between years (EEA 2025 and EEA 2026 are two editions of one series with different URLs).

**Edition discovery:** for each series, find the program URL of new editions (search, link following from the previous edition, known URL patterns). Discovery results are proposals logged for review, not silent assumptions.

**Download and archive:** fetch the page or file as-is, store it under `data/raw/` with URL, timestamp, HTTP status and sha256. For dynamic sites (e.g. ConfTool, JS-rendered pages), archive the rendered HTML and, where practical, the underlying data responses. Do not interpret content.

**Done when:**
- Given an edition URL, the module archives the raw content with full metadata.
- Re-collecting unchanged content creates no duplicate (same sha256) and changed content creates a new raw file, keeping the old one.
- A removed or unreachable source marks the edition `gone` without deleting anything.
- No collection code parses program content.

### Stage 2: Extraction (`extract/`)

One extractor per **source family** (PDF, static HTML, ConfTool, and others as discovered). Extractors read only from the raw archive.

**Contract:** `extract(raw_file) -> list of {session, paper, authors[{name, affiliation_raw}]}`, validated against the schema.

**LLM usage rules:**
- Use deterministic parsing when the structure allows it. Use an LLM for messy or inconsistent layouts.
- LLM output must be constrained to a schema (structured output) and validated.
- Cache LLM calls by hash of (prompt version, input) so reruns are free and deterministic.
- Verify extracted titles and names actually appear in the raw text. Reject or flag anything that does not.

**Sanity checks per extraction run:** minimum paper count per edition, required fields present, no empty results, duplicate detection. A run that fails checks produces a visible failure, never silently partial data.

**Done when:**
- Tests use real program pages with hand-written expected output for 3 to 4 sessions (provided by the owner).
- Measured on a hand-verified sample: at least 95% of papers recovered and at least 98% of fields correct.
- Zero or anomalous output triggers an explicit error.

### Stage 3: Normalization (`normalize/`)

Map each raw affiliation string to a canonical institution. Three layers, in order:

1. **Reference registry:** ROR (Research Organization Registry) as the source of canonical institutions and stable IDs, plus local additions for non-academic institutions it lacks (central banks, think tanks, etc.).
2. **Deterministic matching:** exact match, then alias table, then similarity matching (accents, case, punctuation, abbreviations, language variants such as "BCE" / "ECB" / "Banque Centrale Européenne").
3. **LLM for ambiguous cases only:** present candidate institutions and let the model choose or abstain. It must be allowed to answer "unknown".

Every match stores method and confidence. Matches below the confidence threshold go to a review queue. Confirmed manual decisions become permanent aliases and are reused.

**Beware:** homonyms (multiple "University of Washington" campuses), department-level strings ("Dept. of Economics, MIT"), multi-affiliation strings, and institutions that renamed or merged.

**Done when:** at least 95% of affiliations for the 200 most frequent institutions map to the correct entity, and no low-confidence match is exposed without review.

### Stage 4: App (`app/`)

Keep it minimal: Streamlit (or Gradio) reading the database in read-only mode.
- Institution search with autocomplete over the canonical registry.
- Year filter (default: previous year).
- Results table: conference, edition, session, paper title, authors.
- CSV export.
- Simple shared password for the pilot.

**Done when:** a query for a known institution returns correct results in a few seconds, and the owner confirms a few known cases by hand.

## 5. Working protocol

1. **First session only:** move existing code to `legacy/`, read it, summarize what is reusable and what is not, then **stop and wait for owner approval of your plan before writing new code.** Deliverables: summary of legacy code, `CLAUDE.md`, `docs/spec.md` (objectives, proposed schema, technical choices), empty folder skeleton, and a list of what you need from the owner (pilot conferences, sample pages, expected outputs).
2. **Prototype first:** build a complete minimal pipeline (stages 0 to 4) on **2 pilot conferences with different formats** before widening to about 10. This surfaces integration problems early.
3. **Pilot selection:** the 10-conference V0 set must be diverse in format, including at least one PDF, one static HTML, one ConfTool, and one series whose URL changed between years.
4. **Tests first:** write tests that define correctness before the implementation. Use real fixtures, not invented ones.
5. **Record decisions:** log architecture choices and their reasons in `docs/decisions.md`.
6. **Small steps:** one stage or one source family at a time. Report results against the acceptance criteria, with measured numbers rather than impressions.
7. **Ask, do not guess:** when a requirement is ambiguous, a source's terms are unclear, or a trade-off affects the non-negotiable rules, ask the owner.

## 6. V0 definition of done

- 10 diverse conferences, one year of data, processed end to end.
- All stage acceptance criteria met with measured results.
- Full rebuild from raw archives reproduces the same structured data.
- Every record traceable to URL, capture date and raw file.
- No raw file ever overwritten, including after a rescan.
- At least 5 colleagues have used the app, and their feedback is collected.

## 7. Out of scope for V0

User accounts, payments, scheduled daily updates, autonomous maintenance agents, polished design, more than about 10 conferences. Design so these can be added later (for example, rescans must already be safe because of the append-only rules), but do not build them now.

## 8. Known risks

| Risk | Mitigation |
|---|---|
| An unusual conference format consumes days | Limit V0 to common formats, document exceptions instead of forcing them |
| Institution homonyms and abbreviations corrupt consolidation | ROR IDs, confidence scores, review queue, reuse of confirmed decisions |
| LLM hallucinates during extraction | Schema-constrained output, verify against raw text, hand-checked samples |
| A source forbids or blocks scraping | Check terms and robots.txt first, rate-limit, ask the owner if unclear |
| A source silently changes layout | Per-source sanity checks that fail loudly, raw archive allows reprocessing |

## 9. Future (do not start without owner request)

1. Automated edition discovery and scheduled rescans with alerts.
2. Maintenance agents that work on Git branches and open pull requests, merging only when tests pass.
3. More conferences and more years.
4. Accounts, subscriptions and a production front end if usage justifies it.
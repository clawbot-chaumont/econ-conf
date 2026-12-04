# `legacy/` — frozen pre-refactor code (read-only reference)

**Status:** frozen 2026-12-04. **Never modify anything in this directory.**

This is the previous implementation, kept because it contains the only working
extraction logic for the 45 legacy editions and the historical pipeline behaviour.
It is reference material for porting into `collect/`, `extract/` and `normalize/`.

## Contents

```
econ_conf/        the old package: config, scrapers, pipeline, normalize, build, utils
scripts/          old launcher and one-off scripts (scripts/legacy = older one-offs)
tests/            the old tests (they belong to this snapshot; excluded from pytest)
run.py            old CLI (scrape -> normalize -> build)
Makefile          old targets (scrape, normalize, push, …)
pyproject.toml    old packaging (Python 3.9 venv, Supabase/Drive dependencies)
reports/          institution merge reports (YAML)
seed_registry_json/  the abandoned 2-edition JSON registry attempt (series/editions)
```

## Do not run in place

Path resolution inside `econ_conf/utils/paths.py` and `scripts/run_all_scrapers.py`
assumes the repository root is the parent of `econ_conf/`. After the move that root
is `legacy/`, which has no `data/`. Running from here would read an empty dataset
and could write into `legacy/`.

The runnable archive is `../econ-conf-legacy-20261204/econ-conf-snapshot.tgz`.
Extract it to a temporary directory (it includes its own `data/`) if you need to
execute the old pipeline for comparison.

## Why it is excluded from tests

`pyproject.toml` sets `norecursedirs = ["legacy", ...]`. The old tests import
`econ_conf` and need the workbook + data paths that no longer sit beside the code.
They are part of the archived snapshot, not of the new suite.

## What to port (summary)

| Legacy asset | Destination |
|---|---|
| `econ_conf/normalize/institutions.py` (`split_affiliations`, cleaning) | `normalize/` deterministic layer |
| `econ_conf/normalize/{canonical_map,abbreviations}.py` | seed data for aliases (audit first) |
| `econ_conf/scrapers/{conftool,sciencesconf}_scraper.py` | `extract/` families (parse half only) |
| `data/conferences/*/*.py` (41 scripts) | `extract/` family implementations |
| `econ_conf/pipeline/safe_artifacts._quality` | `extract/` sanity checks |
| `econ_conf/utils/ids.py` | id helpers in `schema/` |
| `econ_conf/utils/sync_supabase.py`, `utils/drive.py` | nothing — cloud is abandoned (ADR-013) |

## JSON layers — not exactly the same format

`data/conferences/<folder>/` holds three generations with different guarantees:

1. **`raw/<run>/source.json` (heterogeneous — 240 valid runs measured 2026-12-04):**
   - 177 use `{conference, scrape_metadata, sessions, participants}`;
   - 21 add `total_papers/total_sessions/total_participants`;
   - 3 add a `papers` array; 2 add both; 1 adds `source`; 1 is Conftool-shaped
     (`base_url`, `papers_flat`, `participants_by_name`);
   - 35 runs are `{"error": …}` payloads of rejected scrapes;
   - `paper.authors` is `list[str]` (37,273), empty (2,070) or absent (129);
   - affiliations appear as `institutions` list (48,170), `institution` string
     (25,365), `institution` list (446) or neither (128).

2. **`parsed/<run>/data.json` (191 runs):** always the four top-level keys. Produced
   by `parse_document` from the legacy shapes.

3. **`normalized/`, `published/` and the root `data.json` (45 editions):**
   byte-identical across the three locations. The envelope is uniform:
   - top level exactly `conference, scrape_metadata, sessions, participants`;
   - `conference` always a dict with `name, short_name, year, start_date, end_date,
     location, conference_id`; extras (`extras`, `website`, `edition`, `venue`, …) optional;
   - sessions always `session_title, papers, session_id`; `room/time/date/chair/
     session_type` optional (12 editions have zero sessions);
   - papers always `title, authors, paper_id, author_ids`; `presenter` optional;
     516 papers have an empty `authors` list;
   - participants always `name, institution, is_presenter, papers, institution_raw,
     institutions, institution_ids, person_id`; `country` optional;
   - **quirk:** `participant.institution` is a `str` for exactly one affiliation and a
     `list` for zero or ≥2 affiliations; always use `institutions` (always a list).

This is exactly why the new pipeline requires one extractor per source family and a
single validated `Document` contract (`docs/spec.md` §7), instead of assuming one
JSON shape everywhere.

## Known affiliation defect — do not port `split_affiliations`

The published multi-affiliation counts are partly wrong. `split_affiliations` splits
on " and " whenever both fragments contain an institution keyword, so compound names
become several institutions:

- "London School of Economics and Political Science" → LSE + "Political Science (LSE…)"
- "Shanghai University of Finance and Economics" → "Shanghai University of Finance" + "Economics"
- "Faculty of Business and Economics, University of Basel" → three entries

Measured 2026-12-04: AEA 270 multi-affiliation records of which **95 are false**
(241 "two-affiliation" records → only 148 plausible); EEA 69 → 16 false;
dataset-wide 2,790 → **383 false**. The AEA scraper itself stored the clean strings
(e.g. "Shanghai University of Finance and Economics"); the inflation is introduced
by the normalizer, which runs before publication.

The owner's reference case is correct: Daniel O'Connor, "Strategic Disintegration",
session "Geoeconomics, Trade and Industrial Policy", has exactly one affiliation
(University of Michigan). See `docs/decisions.md` ADR-014 and
`tests/test_affiliation_quality.py`.



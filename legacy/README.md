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

# Economics Conference Data Pipeline

Scrape, normalize, validate, and build a structured dataset of economics and finance conferences worldwide.

The only production data flow is:

```text
scraper → raw → parsed → normalized → published → final aggregate
```

## Dataset: `ALL_CONFERENCES_2026.json`

```json
{
  "ECB": {
    "conference_name": "European Central Bank Annual Research Conference",
    "year": 2026,
    "participants": [
      {
        "name": "Christine Lagarde",
        "institutions": ["European Central Bank"],
        "papers": ["Monetary Policy in a Changing World"],
        "sessions": ["Keynote Address"]
      }
    ]
  }
}
```

- **34 conferences** with participant data (44 tracked, 10 pending scrape)
- **~11,800 participant entries** grouped by conference
- **Multi-affiliation support**: `["Harvard University", "NBER"]`
- **Homonym-safe**: each `(name, conference)` is a separate entry
- **~2,600 normalized institution names**

## Project Structure

```
econ-conf/
├── econ_conf/             # Python package
│   ├── normalize/         # Institution name normalization
│   │   ├── institutions.py    # normalize_institution(), split_affiliations()
│   │   ├── canonical_map.py   # 150+ manual institution mappings
│   │   └── abbreviations.py   # ECB → European Central Bank, etc.
│   ├── build/             # Final aggregate builder
│   ├── pipeline/          # Staging, validation, and orchestration
│   ├── scrapers/          # Canonical platform-specific scrapers
│   ├── normalize/         # Institution normalization
│   ├── utils/             # Paths, schema, stable IDs, integrations
│   └── config.py          # Loader for data/Conferences_list.xlsx
├── data/
│   ├── conferences/       # Per-conference folders (data.json + scraper)
│   └── outputs/           # Built JSON files
├── scripts/
│   ├── run_all_scrapers.py # Scraper audit/launcher
│   └── legacy/             # Historical one-off scripts; not production
├── Makefile
└── pyproject.toml
```

## Conference registry

`data/Conferences_list.xlsx` is the single source of truth for conference
metadata and scraper routing. Its registry columns include `Scraper_type`,
`Data_folder`, `Scraper_script`, and `Scraper_url`. The Python loader contains
no conference records; changing the workbook changes the registry used by the
launcher and pipeline.

## Quick Start

```bash
# Install
pip install -e .

# Build the final JSON from published conference artifacts
make build

# Or directly
python -m econ_conf.build.json_builder

# Normalize a single institution name
python -c "
from econ_conf.normalize.institutions import normalize_institution
print(normalize_institution('Federal Reserve Board, USA'))
# → Federal Reserve Bank
"
```

## Adding a New Conference

1. Add a row to `data/Conferences_list.xlsx`
2. Create `data/conferences/<folder>/` with a scraper script
3. Run `make scrape KEY=<SHORT_KEY>`
4. Normalize and rebuild: `make normalize`

## Scraper launcher and coverage

Use the central launcher to run or inspect conference scrapers:

```bash
python3 scripts/run_all_scrapers.py              # run all conferences
python3 scripts/run_all_scrapers.py EEA           # run one conference
python3 scripts/run_all_scrapers.py --audit       # inspect scraper coverage
python3 scripts/run_all_scrapers.py --dry-run     # show commands only
```

The audit distinguishes dedicated scrapers, shared platform scrapers
(currently SciencesConf and Conftool), and conferences with no executable
adapter. Files such as parsers, cleaners, converters, and validators are not
run automatically just because they are Python files.

To add coverage, add a tested executable scraper path to the explicit
manifest in `scripts/run_all_scrapers.py`, or add a reusable adapter for the
conference's platform. Then run `--audit` and `--dry-run` before running the
scraper.

### Staged artifacts and stable IDs

Each run is stored under the conference directory:

```text
raw/<run-id>/source.json
parsed/<run-id>/data.json
normalized/data.json
published/data.json
```

Publication requires schema validation and regression checks. Snapshots and
best candidates remain available for rollback and audit.

Every entity has a deterministic ID: `conference_id`, `session_id`,
`paper_id`, `person_id`, `institution_ids`, and `author_ids`. IDs are derived
from semantic content rather than list position or scrape time.

Shared scraper implementations live under `econ_conf/scrapers/`; only
`run.py` and `scripts/run_all_scrapers.py` are production orchestration
commands. Historical scripts are documented in `scripts/legacy/`.

## Normalization Pipeline

Institution names go through:
1. **Diacritic stripping**: é → e, ü → u
2. **Abbreviation expansion**: ECB → European Central Bank, MIT → MIT
3. **Pattern cleaning**: trailing punctuation, double spaces, country suffixes
4. **Canonical mapping**: 150+ hand-curated rules (Fed Board → Federal Reserve Bank; Università Bocconi → Bocconi University)
5. **Affiliation splitting**: "Harvard University and NBER" → ["Harvard University", "NBER"]; "MIT; NBER" → ["MIT", "NBER"]

## Coverage

| Status | Count |
|--------|-------|
| Complete (participants + sessions) | 30 |
| Participants only | 2 |
| Sessions only | 2 |
| Not yet scraped | 10 |
| **Total tracked** | **44** |

## Related

- [econ-conf-search](https://github.com/clawbot-chaumont/econ-conf-search) — React frontend for browsing the data

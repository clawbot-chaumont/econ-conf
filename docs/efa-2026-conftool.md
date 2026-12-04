# EFA 2026 — ConfTool re-extraction

Run date: 2026-12-04. Source: `https://www.conftool.com/efa2026` (owner-authorized;
see ADR-015). Raw pages: `data/raw/efa-2026/` (local, gitignored). Parsed output:
`data/outputs/efa-2026/` (local, gitignored).

This supersedes the frozen legacy EFA output, which was scraped on 2026-06-13
before the program was published (`program_available: false`) and therefore had
**0 sessions / 0 papers / 641 participant-only records**.

## Crawl

| Day | Sessions discovered |
|---|---:|
| 2026-08-19 | 1 (Welcome Reception) |
| 2026-08-20 | 40 |
| 2026-08-21 | 32 |
| 2026-08-22 | 20 |
| **Unique sessions** | **93** |

- 95 session captures archived (two sessions were fetched twice during the smoke
  and full runs; both captures are kept, content-addressed).
- 5 day-page captures across 4 dates (20 August was fetched twice and its bytes
  changed); 100 HTML payloads total (95 session captures + 5 day captures).
- 0 network errors; sequential requests, 1.5 s delay, honest User-Agent.

## Extraction

| Metric | Value |
|---|---:|
| Unique sessions | 93 |
| Sessions with papers | **81** |
| Sessions without papers (social/keynote) | 12 |
| **Papers** | **243** |
| Author slots (co-authors counted per paper) | 707 |
| **Unique authors** | **641** |
| Authors with ≥1 affiliation | 632 slots (89.4%) |
| Authors without affiliation | 75 slots / 74 people (10.6%) |
| Distinct institution strings | 337 |
| Unique authors with ≥2 affiliations | 43 (33 with max 2, 9 with max 3, 1 with max 4) |
| Discussants captured | 243 (one per paper) |
| Validation errors | **0** |

Every paper has three presentations; 81 × 3 = 243 papers. The 12 empty sessions are
coffee breaks, lunches, receptions, the conference dinner, the general assembly and
the walking groups — correctly parsed and counted separately, not treated as parser
failures.

## Affiliation quality

- No `&nbsp;`, `1:` prefixes or generic field-word “institutions”.
- No pair of institutions where one contains the other (the legacy split signature).
- Compound names stay whole: “London School of Economics and Political Science”,
  “Copenhagen Business School”, “Baruch College, City University of New York”.
- Multi-affiliation mapping is per author, e.g. session 428:
  - Laura Bottazzi → University of Bologna + CEPR
  - Chiara Farronato → Harvard Business School + CEPR + NBER
  - Loriana Pelizzon → Leibniz Institute for Financial Research SAFE + CEPR
- 639 of 641 unique author names match the legacy EFA participant list (2 differences
  each way, likely name variants); the 641-person total matches exactly.

Example (the owner-provided session):

| Paper | Author | Institution |
|---|---|---|
| 272 | Julia Fonseca | UIUC Gies |
| 272 | Lu Liu | Wharton |
| 272 | Pierre Mabille | INSEAD |
| 469 | David Berger | Duke University |
| 469 | Jaehun Jeong | Duke University |
| 469 | Julie Marx | Copenhagen Business School |
| 469 | Maria Victoria Olesen | Copenhagen Business School |
| 469 | Fabrice Tourre | Baruch College, City University of New York |
| 1486 | Naser Hamdi | Equifax Inc |
| 1486 | Ankit Kalda | Indiana University |
| 1486 | David Sovich | University of Kentucky |

## The 75 authors without affiliation

They belong to papers whose source has **no** `paper_organisation` block
(`organisation_count = 0`), so the extractor leaves the affiliation `null` rather
than inventing one. Examples: papers 2128, 572, 417, 1816. This is a source gap, not
a mapping failure.

## Reproduction

```bash
make crawl-conftool   # 4 EFA days, owner-authorized robots override
make parse-conftool   # offline parse of data/raw/efa-2026
python -m extract.conftool --raw-dir data/raw/efa-2026 \
    --output-dir data/outputs/efa-2026
```

Output naming: `session-<date>-<form_session>-<sha8>.json`; duplicate captures of
the same session are retained, while `summary.json` deduplicates by session id using
the most recent capture.

## Remaining limitations

- The author split assumes ConfTool's comma-separated “First Last” form. An instance
  using “Last, First” would need a variant parser.
- Sessions with no papers are treated as valid empty captures; edition-level sanity
  checks must still require a minimum paper count for the program as a whole.
- IFABS 2026 and SFS 2026 still use legacy extraction; their author–institution
  mapping needs the same re-parse (96 of 174 multi-author IFABS papers were wrong).
- The raw archive and outputs are local-only and must be backed up separately.

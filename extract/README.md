# `extract/` — extraction (Stage 2)

**Status:** ConfTool extractor implemented; other source families pending.

## Contract

```
extract(raw_file) -> Document
Document = sessions[] { name, starts_at, room, papers[] }
           papers[]   { title, abstract, authors[] { author_name_raw, affiliation_raw, position } }
```

The result is validated against `schema/` before insertion. Each row stores
`raw_file_id`, `extractor_name`, `extractor_version`, `extracted_at`.

## Rules

- One extractor per source family: `pdf`, `static_html`, `conftool`,
  `sciencesconf`, `custom` (JS-rendered, Playwright offline replay).
- No network access; input is only the archived bytes.
- Verify titles and author names actually occur in the raw text. Flag
  (`verify_status`) rather than invent.
- Sanity checks per run: minimum paper count, required fields, no empty result,
  duplicate detection. Failures write `extraction_run.status='failed'`; never
  silently persist partial data.
- LLM (if ever used) is schema-constrained, may answer "unknown", cached by
  `sha256(prompt_version + input)`. Deterministic parsing comes first.

## Acceptance (README §4 Stage 2)

- Fixtures: 3–4 real sessions per pilot edition with hand-written expected output.
- ≥95% papers recovered, ≥98% fields correct on a hand-verified sample.
- Zero or anomalous output raises an explicit error.

## Implementation — ConfTool

`python -m extract.conftool` parses archived session HTML only (no network):

```bash
# one archived page
python -m extract.conftool data/raw/efa-2026/<sha>.html \
    --source-url '...form_session=570...' --expected-papers 3 --strict

# every archived session of an edition
python -m extract.conftool --raw-dir data/raw/efa-2026 \
    --output-dir data/outputs/efa-2026
```

ConfTool gives each paper a numbered affiliation list:

```html
<p class="paper_author">Julia Fonseca<sup>1</sup>, Lu Liu<sup>2</sup>, ...</p>
<p class="paper_organisation">1:&nbsp;UIUC Gies, USA; 2:&nbsp;Wharton, USA; ...</p>
```

The extractor maps each author to **only** the institutions referenced by their
`<sup>` markers. It never assigns the whole paper list to every author, unlike the
legacy scraper. It also captures abstracts (joining multiple paragraphs), discussants,
PDF links, chair institution, external paper IDs and validates unresolved
superscripts and HTML artefacts. Evidence for the legacy defect: IFABS 2026 has 96
of 174 multi-author papers where every author wrongly shares the same ≥2 institutions.

Tests in `tests/test_conftool_extract.py` use the real EFA 2026 session 570
(`HF 01: Household Debt`, papers 272/469/1486).

## Do not

- Do not fetch URLs, follow links, or import `collect/`/`httpx`.
- Do not update or delete previously extracted rows; insert a new run.

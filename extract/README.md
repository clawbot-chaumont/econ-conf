# `extract/` — extraction (Stage 2)

**Status:** skeleton.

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

## Do not

- Do not fetch URLs, follow links, or import `collect/`/`httpx`.
- Do not update or delete previously extracted rows; insert a new run.

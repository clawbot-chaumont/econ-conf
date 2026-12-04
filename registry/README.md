# `registry/` — conference registry (human-editable)

`conferences.yaml` is the single source of conference metadata. It is versioned and
edited by hand. The xlsx workbook in `data/` is frozen historical input; it was used
once to generate this file and is only used by a consistency test. **Runtime code
(`schema/`, `collect/`, `extract/`, `normalize/`, `app/`) must read this YAML, never
the workbook.**

## Structure

```yaml
settings:
  default_year: 2025        # app default year filter
  database: data/conferences.sqlite
  raw_archive: data/raw
series:
  - id: aea                # stable slug, one per conference family
    name: American Economic Association Annual Meeting
    short_name: AEA
    aliases: [ASSA, AEA Annual Meeting]   # searchable names
    notes: ...
    editions:
      - id: aea-2026       # must equal "<series id>-<year>"
        year: 2026
        status: discovered # discovered | collected | extracted | gone
        program_url: ...
        website_url: ...
        host_institution: ...
        location: {city: ..., country: ...}
        dates: {start: ..., end: ...}
        administrative:              # deadlines from the workbook, null when absent
          submission_deadline: ...
          acceptance_date: ...
          registration_deadline: ...
          program_publication: ...
        source_family: custom       # extraction family hint (Stage 2)
        last_scanned_at: null
        legacy: {folder: aea2026, ...}
        pilot: true                 # only AFSE, AEA, EEA
```

`administrative` keeps the remaining useful workbook fields (deadlines help
edition discovery in Stage 1). Leave them `null` when the workbook had no value.

## Editing rules

- Add a series with one edition; add a year by appending an edition to the same series.
  Never create a second series for a new year of the same conference.
- Keep `id` stable; it is referenced by the database and by the raw archive path.
- `status` only moves `discovered → collected → extracted`, or `→ gone`.
- `program_url` is the actual program source used for collection (a PDF or a
  platform URL such as ConfTool). `website_url` is the official conference site.
  They may differ: EFA’s program is `www.conftool.com/efa2026`, while its website is
  `efa2026.org`.
- `legacy.scraper_url` is the URL used by the old scraper; `legacy.scraper_type`
  identifies the family. Do not treat the legacy JSON links as current sources.
- Leave a field `null` when the source does not provide it. Never guess.
- `program_url` may contain a PDF or an HTML page; `source_family` is a hint that
  Stage 2 confirms.
- `legacy.*` records the frozen pre-refactor output used for porting; do not edit it
  except when the frozen data is replaced (see ADR-012).
- Run `make registry-check` after any edit.

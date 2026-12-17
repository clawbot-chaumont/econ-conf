# `extract/` — extraction (Stage 2)

**Status:** ConfTool, CEBRA, CEPR (PDF + Paris HTML), Sciencesconf and the 2026 programme-suite extractors implemented.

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

ConfTool also has a single-institution layout with no numbering and no author
`<sup>` markers:

```html
<p class="paper_author">Marco Gallo, Antonio Accetturo</p>
<p class="paper_organisation">Bank of Italy, Italy</p>
```

When a `paper_organisation` block has no numbered parts, the extractor keeps the
cleaned plain block as organisation `1` and assigns it to every author.

Otherwise the extractor maps each author to **only** the institutions referenced by
their `<sup>` markers. It never assigns a multi-institution paper list to every
author, unlike the legacy scraper. It also captures abstracts (joining multiple paragraphs), discussants,
PDF links, chair institution, external paper IDs and validates unresolved
superscripts and HTML artefacts. Evidence for the legacy defect: IFABS 2026 has 96
of 174 multi-author papers where every author wrongly shares the same ≥2 institutions.

Tests in `tests/test_conftool_extract.py` use the real EFA 2026 session 570
(`HF 01: Household Debt`, papers 272/469/1486).

## Do not

- Do not fetch URLs, follow links, or import `collect/`/`httpx`.
- Do not update or delete previously extracted rows; insert a new run.

## Implementation — CEBRA

`python -m extract.cebra` reads the newest fetch-run report and parses the archived
program, session and person pages offline. Session titles, tracks, dates, times,
rooms, chairs and presenting authors come from the paginated program; papers and
co-authors come from each session page; affiliations come from person profiles.
Co-authors without a linked profile keep `null`/empty institutions rather than an
invented value.

```bash
python -m extract.cebra   # writes data/outputs/cebra-2026/data.json + published
```

## Implementation — CEPR agenda PDFs (`extract/cepr.py`)

Offline parse of an archived CEPR agenda PDF for the Paris Symposium
(`ceprps-2026`). ESSFM (`essfm-2026`) remains supported by the parser and fixture but
is abandoned for now (ADR-018). PyMuPDF extracts word coordinates; words
sharing a baseline are grouped into cells split at wide gaps, and each cell is
snapped to a document-wide column anchor so parallel rooms line up even when one is
empty. A `Session` row registers one session per room column; slots open a paper,
wrapped title/author lines extend it, `with` marks co-authors and `*` marks the
presenter (Paris falls back to first author), `Discussant:` attaches to the paper in
its column, and `and CEPR` is dropped as a membership rather than a home institution.

```bash
# cepr.org is behind a Cloudflare challenge; the owner drops the PDFs in data/raw.
make parse-cepr    # ceprps-2026, strict
```

## Implementation — CEPR Paris web pages (`extract/cepr_paris_html.py`)

The Paris Symposium also publishes a full programme as ordinary HTML, which
`collect/cepr_browser.py` renders in headless Chromium past the Cloudflare JS
challenge and archives under `data/raw/ceprps-2026/`. Two pages are merged offline:
the event-series page (panels, conversations, keynotes, PhD posters, day
accordions) and the research-policy-networks page (the eight 2026 parallel paper
sessions). The parser breaks at the "2025" recap heading and keeps only
`2026-12-*` days. Reuses the PDF extractor's `Session`/`Paper` model and shared
`build` envelope, so it emits the same `author_ids`/`person_id`/institution shape.

```bash
make crawl-paris   # headless Chromium render + archive (honours robots.txt)
make parse-paris   # ceprps-2026 HTML, strict → data/conferences/ceprps2026/
```

## Implementation — Sciencesconf (`extract/sciencesconf.py`)

Offline parse of an archived Sciencesconf program (GDRE 2026). The list view
(`program/details`) gives one table per day: a session row (time, title, room,
chair) followed by its paper rows; the week view (`program/graphic/date/<day>`) is
merged in for anything the list view omits. Each paper exposes one scheduled
speaker (presenter) plus a free-text `Name, Institution, ...` field; institutions
are attached to that speaker verbatim and never split further, and missing
affiliations stay `null`. Panel sessions keep their panelists.

```bash
make parse-gdre    # requires data/raw/gdre-2026 to be collected first
```

## Implementation — ECB event pages (`extract/ecb_html.py`)

One parser for two ECB conference pages archived under `data/raw/ecbarc2026/` and
`data/raw/mprc2026/`: the ECB Annual Research Conference (ECBARC 2026) and the
ECB/IMF Conference on Financial Stability and Macroprudential Policy (MPRC 2026).
Each day is a `div.definition-list` block whose `<dl>` pairs a start time with an
entry carrying `<h3>`/`<h4>` headings, author `<li>`s (a `*` marks the presenter)
and `Discussant:`/`Chair:` lines; lightning sessions live in an `div.accordion`.

```bash
make parse-ecbarc
make parse-mprc
```

## Implementation — FRBSF macro-finance page (`extract/frbsf.py`)

The ACMFR (Conference on Macro-Finance Research, FRBSF) programme is a WordPress
page. `h4.wp-block-heading` rows introduce sessions and papers; papers are laid out
in 25%/75% label/value column pairs (`Speaker:`, `Chair:`, `Authors:`,
`Discussant:`), with the presenter marked by an underlined span and the institution
in `<em>`.

```bash
make parse-acmfr
```

## Implementation — DGF/GFA programme PDF (`extract/dgf_pdf.py`)

The German Finance Association (DGF, "GFA") annual-meeting programme is a
single-column PDF (programme from page 19). Each paper block is a time range,
title, `Authors with superscripts`, a numbered affiliation legend (`1: Inst; ...`),
`Discussant: Name (Inst)`, the abstract, and a `*.pdf` filename. The programme does
not mark a presenter, so the first author is treated as the presenter (same
fallback as the CEPR Paris PDF path). Break/registration/lunch rows are dropped.

```bash
make parse-gfa
```

## Implementation — RCFS Winter Conference (`extract/rcfs_pdf.py`)

The RCFS programme is a short single-column PDF. Sessions are `Session N (...)`
headers followed by the session title and a `Session Chair: Name, Institution`
line; each paper is `<title> by <Name>, <Institution>` with co-authors after
`joint with`/`with` (no affiliation in the source) and a `Discussant:` line. The
first author is the presenter. Registered as the `rcfs-2026` edition adapter, so
`python -m extract --edition rcfs-2026` builds the Document from the archived PDF.

```bash
python -m extract.rcfs_pdf --raw-dir data/raw/rcfs-2026 \
    --output-dir data/outputs/rcfs-2026 \
    --published data/conferences/rcfs2026/published/data.json --strict
python -m extract --edition rcfs-2026
```

## Implementation — Paris December Finance Meeting (`extract/paris_december.py`)

The PDFM programme is embedded in the site homepage as the `#pills-Program` tab
pane (archived under `data/raw/pdfm2026/`). Each paper session is an accordion card
with a `div.session` (`Presiding : Name (Inst)`) and one `div.paper` per paper
carrying explicit `Authors :`, `Presenter :` and `Discussant :` lines. Presenter
matching is token-set based so `Ma Hao` (authors) matches `Hao Ma` (presenter).

```bash
make parse-pdfm
```

## Implementation — 2026/2027 programme suite (`extract/program_suite.py`)

Fifteen editions added in the registry batches publish heterogeneous agendas. The
suite reads only the archived programme (PyMuPDF text for PDFs, BeautifulSoup text or
DOM for HTML), then dispatches to a per-edition parser. All parsers reuse the shared
CEPR `Author`/`Paper`/`Session` model and `build` envelope, so their published JSON
matches the rest of the corpus.

```bash
python -m extract.program_suite --all
python -m extract.program_suite --edition bde-2026
python -m extract.program_suite --edition ec2-2025
python -m extract.program_suite --edition ec2-2026
```

`tests/test_program_suite.py` replays every archived programme through its parser, so
the suite is covered end-to-end rather than only through helper units.

Covered editions: `bde-2026`, `cesee-2026`, `cnbw-2026`, `cmrc-2026`,
`dnbarc-2026`, `ecbforum-2026`, `eep-2026`, `freda-2027`, `sbm-2026`,
`scficf-2026`, `swcfi-2026`, `gfra-2026`, `nbb-2026`, `suerf-2026`, `ec2-2025`,
`ec2-2026`. The 2025 Lugano PDF supplies 14 sessions and 47 papers; the 2026
Aarhus single-page agenda (plenaries I-VIII, two poster sessions and the named
lectures) supplies 10 sessions and 47 papers, with no affiliations in the source.
`ec2-2026` is persisted through the `extract.ec2_html` adapter (`# start` times
come from the agenda; poster slots use the session line). The
EEP HTML, SCFICF PDF, SWCFI Google Sites DOM and CMRC timeline are parsed offline; the
SWCFI/CMRC DOM path preserves words split across Google Sites spans. The command writes
`data/conferences/<folder>/published/data.json` and
`data/outputs/<edition>/data.json`; persistence and normalization then use the normal
`python -m extract --edition ...` / `python -m normalize.run` flow.

## Implementation — Oxford Abstracts GraphQL (`extract/oxford_abstracts.py`)

RES 2026 publishes its paper program through the Oxford Abstracts virtual-conference
app. The archived program consists of the `fetch_sessions` and
`titles_page_search` GraphQL responses plus the rendered program PDF. The parser reads
only those JSON payloads and emits the standard envelope, preserving each author's
institutions and presenter flag.

```bash
python -m extract.oxford_abstracts --edition res-2026
python -m extract --edition res-2026
```

The RES response has 137 sessions, 363 unique titles mapped to 364 session-paper links
(one title is cross-listed in two sessions) and 755 affiliated author rows. Empty
sessions are retained; paper identity remains session-scoped. ADR-028 records the
capture endpoints and raw-file provenance.

## Stage 2 contract and persistence (`document.py`, `persist.py`, `router.py`)

All extractors converge on `extract.document.Document`:

- required: edition, session name, paper title, author name, author position;
- optional: abstract, room, time, paper URL, DOI, external paper id, affiliation raw,
  `is_presenter` (tri-state: `NULL` = source did not state it) and `role` (only when
  the source labels author/presenter/discussant/chair/organizer/other). Discussants,
  chairs and organizers are kept as `paper_author` rows but are excluded from paper
  author lists, the author index, authorship counts and institution paper counts;
- every session/paper/author carries the exact `raw_file_id` it came from; the
  document seed is only the single-file fallback;
- ids are content-derived (`stable_id`); paper ids use session + normalized title,
  never paper position, so source-order changes do not rename siblings (ADR-026);
- replaying identical content is idempotent, and exact duplicate titles in one session
  collapse to one paper.

`extract.persist.persist_document` validates first, then writes one `extraction_run`
plus `session`/`paper`/`paper_author` rows in one transaction. Validation failure
writes a failed run and no partial rows. `affiliation_match` is Stage 3's job.

```bash
python -m extract --edition efa-2026 --dry-run --json   # validate, no DB writes
python -m extract --edition efa-2026                    # persist + mark extracted
python -m extract.audit                                 # DB evidence gate
```

Per-edition minimum paper counts live in `tests/fixtures/extraction_minimums.yaml`.

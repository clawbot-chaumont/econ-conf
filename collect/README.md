# `collect/` — collection (Stage 1)

**Status:** implemented. `collect/program.py` captures every registered edition,
`collect/registry.py` syncs the YAML registry to SQLite with audit events, and
`collect/register.py` turns archived sidecars into `raw_file` rows and drives each
edition to `collected` or `gone` with evidence.

## Responsibility

- Load and validate `registry/conferences.yaml`; sync series/editions to SQLite.
- Fetch edition sources and archive the bytes, untouched, under `data/raw/`.
- Record `raw_file` metadata: URL, captured time, HTTP status, content type,
  sha256, storage path, byte size, fetch method.
- Mark unreachable/removed editions `gone` without deleting anything.

## Rules

- **Collection never parses.** No HTML/PDF interpretation, no field extraction.
- Honest `User-Agent`, robots.txt check, per-host rate limit with bounded
  concurrent fetches, retry with backoff.
- Content-addressed archive: same sha256 → no duplicate; changed bytes → new file.
- Dynamic sites: archive rendered HTML and, when practical, the JSON responses.
- Only this package may import `httpx` or open a socket.

## Acceptance (README §4 Stage 1)

- Given an edition URL, raw content + full metadata is archived.
- Re-collecting unchanged content creates no duplicate; changed content creates a
  new raw file and keeps the old one.
- A removed/unreachable source marks the edition `gone`.
- A test proves no parsing library is imported by this package.

## Implementation — ConfTool

`python -m collect.conftool` downloads day overviews and session pages, discovers
`form_session` ids, and writes content-addressed artifacts:

```
data/raw/<edition_id>/<sha256>.html       payload bytes
data/raw/<edition_id>/<sha256>.meta.json  url, captured_at, http_status, sha256, ...
data/raw/<edition_id>/fetch-runs/<ts>.json  one report per crawl
```

```bash
# one day, first two sessions (safe smoke test)
python -m collect.conftool --edition efa-2026 --date 2026-08-20 \
    --max-sessions 2 --ignore-robots

# full EFA program (owner-authorized; robots.txt currently disallows)
python -m collect.conftool --edition efa-2026 --ignore-robots
```

- Sequential requests only, `delay=1.5 s`, retry with exponential backoff.
- Honest User-Agent (`econ-conf/0.3 ... owner-authorized`).
- `robots.txt` is checked by default; `--ignore-robots` is only allowed because the
  owner confirmed permission (ADR-015). Do not reuse the override for another host.
- Discovery reads only `form_session` links. No title, author, paper or affiliation
  is parsed here.

**Registry-driven:** `collect/conftool.py` requires `--edition` and loads the base
URL and program dates from `registry/conferences.yaml` via
`collect.registry.load_registry`. There is no built-in default edition. Pass
`--date`/`--dates` only to narrow a run to specific days. Runtime code reads the
YAML; the retired workbook is never read.

## Implementation — registry sync and raw registration

```bash
make db-sync      # python -m collect.registry
make db-register  # python -m collect.register
```

- `collect/registry.py` inserts every series, alias and edition and appends an
  `audit_event` for each insert or changed field. Status merging is monotonic, so a
  resync never downgrades `collected`/`extracted` and never overwrites `gone`.
- `collect/register.py` reads every `<sha256>.meta.json` sidecar (including browser
  captures) and inserts a `raw_file` row; `UNIQUE(edition_id, sha256)` makes reruns
  idempotent. `fetch_method` is recorded as `static`, `rendered` or `api`.
- It then drives status: one usable 2xx payload (≥ 2000 bytes) means `collected`;
  otherwise the edition becomes `gone` with `status_reason` and an evidence
  `raw_file_id`. When nothing could be fetched, the newest fetch-run report is
  retained under `data/raw/<edition>/evidence/` as the evidence artifact.

## Implementation — generic program capture (`collect/program.py`)

```bash
python -m collect.program --edition pdfm-2026 --ignore-robots --workers 8
make crawl-all   # every edition except EFA (already collected)
```

- BFS over same-host program links in deterministic waves. Each wave is fetched by a
  bounded `ThreadPoolExecutor` (`--workers`, default 8), and results are processed in
  frontier order, so link discovery and page ordering stay deterministic.
- Politeness is unchanged: `PoliteFetcher` reserves one request slot per host every
  `--delay` seconds. Concurrency hides per-request transfer latency (the dominant cost
  on slow origins such as `paris-december.eu`, ~0.13 MB/s per connection) without
  sending requests faster than the delay allows.
- `archive_page` tolerates two workers archiving identical bytes at once: the first
  creates the payload/sidecar, the rest reuse it.
- `SOURCE_OVERRIDES` records every source substitution with its evidence (dead
  `program_url`, parked domain, ConfTool base). Overrides may set `program_url`,
  `extra_urls`, `family`, `conftool_base`, `workers`, `max_pages`, `skip_website`, and
  a per-edition `user_agent` (used for `sec.gov`, which requires a declared contact).
- Evidence artifacts (fetch-run JSON, `kind: evidence`) are never counted as usable
  payloads, so a rebuild re-derives the same status and reason.

## Program PDF retention (`data/programs/`)

- Whenever a program is obtained as a PDF (scraped or owner-supplied), keep a
  readable copy at `data/programs/<edition_id>/<name>.pdf` with a
  `<name>.pdf.meta.json` sidecar (sha256, source URL, size). The immutable
  content-addressed bytes still live at `data/raw/<edition>/<sha256>.pdf`.
- `collect.program` saves this automatically when a program seed payload is a PDF.
- Owner-supplied files: `python -m collect.ingest --edition <id> --pdf <path>
  [--name <file>] [--source-url <url>]`. Because `gone` is terminal in the DB,
  re-derive statuses with `make stage1-load` after ingesting a recovered program.
- `data/programs/` is local-only (gitignored like `data/raw/`); `.gitkeep` keeps it.

## Do not

- Do not write `session`/`paper` rows or import `extract/`.
- Do not edit or delete existing files under `data/raw/`.

## Implementation — CEBRA (authenticated dynamic site)

`python -m collect.cebra` drives Chromium through Playwright because
`cebra-events.org` requires a login and serves `session-detail` / `person-profile`
behind Cloudflare. It logs in with `CEBRA_USER` / `CEBRA_PASS` from the environment
(never stored in the repo), walks the paginated `full-conference-program-2026`
(pages discovered from the pager, no empty trailing page), then archives every
session page and one profile per unique person id. A re-run resumes from the last
fetch-run report and skips already captured URLs.

```bash
CEBRA_USER=... CEBRA_PASS=... python -m collect.cebra --edition cebra-2026
```

## Sciencesconf contributions (`collect/sciencesconf.py`)

Best-effort co-author enrichment. The public program index lists only the scheduled
speaker; the per-contribution pages that would list every author are frequently
login-gated or empty for anonymous visitors. The collector archives each
`/program/contribution/<id>` page reachable from `program/details`, records robots,
HTTP status and whether the page mentions authors, and never aborts the batch:

```bash
python -m collect.sciencesconf --edition gdre-2026 --program-url https://gdre-2026.sciencesconf.org/program/details
```

## CEPR event pages via a real browser (`collect/cepr_browser.py`)

cepr.org answers plain HTTP clients (curl, webfetch, jina) with a Cloudflare JS
challenge (HTTP 403), so the only reproducible route to its public event pages is a
real browser. This collector drives Playwright's headless Chromium, waits out the
challenge and archives the rendered DOM exactly like `collect.program` does for
static pages — content-addressed bytes plus a fetch-run report, no parsing. It is
owner-authorized, fetches one page per URL, rate-limited (`--delay`) and honours
robots.txt. Extraction is offline in `extract/cepr_paris_html.py`.

```bash
python -m collect.cepr_browser --edition ceprps-2026
```

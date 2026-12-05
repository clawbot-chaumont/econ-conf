# `collect/` — collection (Stage 1)

**Status:** ConfTool collector implemented; other source families pending.

## Responsibility

- Load and validate `registry/conferences.yaml`; sync series/editions to SQLite.
- Fetch edition sources and archive the bytes, untouched, under `data/raw/`.
- Record `raw_file` metadata: URL, captured time, HTTP status, content type,
  sha256, storage path, byte size, fetch method.
- Mark unreachable/removed editions `gone` without deleting anything.

## Rules

- **Collection never parses.** No HTML/PDF interpretation, no field extraction.
- Honest `User-Agent`, robots.txt check, per-host rate limit, retry with backoff.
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

**Transitional limitation:** the EFA base URL/dates in `collect/conftool.py` are
temporarily hard-coded. Stage 1 must load `program_url`/dates from
`registry/conferences.yaml` and remove these defaults. Runtime code reads the YAML;
the retired workbook is never read.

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

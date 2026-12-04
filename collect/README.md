# `collect/` — collection (Stage 1)

**Status:** skeleton.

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

## Do not

- Do not write `session`/`paper` rows or import `extract/`.
- Do not edit or delete existing files under `data/raw/`.

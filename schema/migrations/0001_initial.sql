-- 0001_initial — Stage 0 schema (docs/spec.md §6).
--
-- Conventions:
--   * TEXT ids, UTC ISO-8601 timestamps, NULL = "not present in the source".
--   * raw_file, session, paper, paper_author, extraction_run and affiliation_match
--     are append-only: BEFORE UPDATE/DELETE triggers abort.
--   * series, series_alias, edition, institution and institution_alias are
--     current-state tables: their mutations are written to audit_event.
--   * The schema_migration ledger is created by schema/migrate.py before this file.
--
-- Never edit this file after it has been applied; add a new migration instead.

CREATE TABLE series (
    series_id   TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    short_name  TEXT NOT NULL UNIQUE,
    notes       TEXT,
    created_at  TEXT NOT NULL
);

CREATE TABLE series_alias (
    series_id   TEXT NOT NULL REFERENCES series (series_id),
    alias       TEXT NOT NULL,
    PRIMARY KEY (series_id, alias)
);

CREATE TABLE edition (
    edition_id                    TEXT PRIMARY KEY,
    series_id                     TEXT NOT NULL REFERENCES series (series_id),
    year                          INTEGER NOT NULL,
    status                        TEXT NOT NULL
                                  CHECK (status IN ('discovered', 'collected', 'extracted', 'gone')),
    status_reason                 TEXT
                                  CHECK (status_reason IS NULL OR status_reason IN
                                         ('unreachable', 'removed', 'robots_disallowed', 'program_not_published')),
    status_evidence_raw_file_id   TEXT REFERENCES raw_file (raw_file_id),
    program_url                   TEXT,
    website_url                   TEXT,
    host_institution              TEXT,
    city                          TEXT,
    country                       TEXT,
    start_date                    TEXT,
    end_date                      TEXT,
    last_scanned_at               TEXT,
    created_at                    TEXT NOT NULL,
    UNIQUE (series_id, year),
    CHECK (status <> 'gone' OR (status_reason IS NOT NULL AND status_evidence_raw_file_id IS NOT NULL))
);

CREATE TABLE raw_file (
    raw_file_id   TEXT PRIMARY KEY,
    edition_id    TEXT NOT NULL REFERENCES edition (edition_id),
    source_url    TEXT NOT NULL,
    final_url     TEXT,
    captured_at   TEXT NOT NULL,
    http_status   INTEGER,
    content_type  TEXT,
    sha256        TEXT NOT NULL,
    storage_path  TEXT NOT NULL,
    byte_size     INTEGER,
    headers_json  TEXT,
    fetch_method  TEXT CHECK (fetch_method IS NULL OR fetch_method IN ('static', 'rendered', 'api')),
    UNIQUE (edition_id, sha256)
);

CREATE TABLE session (
    session_id        TEXT PRIMARY KEY,
    edition_id        TEXT NOT NULL REFERENCES edition (edition_id),
    raw_file_id       TEXT NOT NULL REFERENCES raw_file (raw_file_id),
    name              TEXT NOT NULL,
    starts_at         TEXT,
    room              TEXT,
    ordinal           INTEGER,
    extractor_name    TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    extracted_at      TEXT NOT NULL
);

CREATE TABLE paper (
    paper_id          TEXT PRIMARY KEY,
    session_id        TEXT NOT NULL REFERENCES session (session_id),
    raw_file_id       TEXT NOT NULL REFERENCES raw_file (raw_file_id),
    title             TEXT NOT NULL,
    abstract          TEXT,
    verify_status     TEXT NOT NULL DEFAULT 'verified'
                      CHECK (verify_status IN ('verified', 'missing_from_raw')),
    extractor_name    TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    extracted_at      TEXT NOT NULL
);

CREATE TABLE paper_author (
    paper_author_id   TEXT PRIMARY KEY,
    paper_id          TEXT NOT NULL REFERENCES paper (paper_id),
    raw_file_id       TEXT NOT NULL REFERENCES raw_file (raw_file_id),
    author_name_raw   TEXT NOT NULL,
    affiliation_raw   TEXT,
    position          INTEGER NOT NULL,
    is_presenter      INTEGER NOT NULL DEFAULT 0 CHECK (is_presenter IN (0, 1)),
    extractor_name    TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    extracted_at      TEXT NOT NULL,
    UNIQUE (paper_id, position)
);

CREATE TABLE institution (
    institution_id TEXT PRIMARY KEY,
    ror_id         TEXT UNIQUE,
    canonical_name TEXT NOT NULL,
    country        TEXT,
    source         TEXT NOT NULL CHECK (source IN ('ror', 'local', 'manual')),
    created_at     TEXT NOT NULL
);

CREATE TABLE institution_alias (
    alias          TEXT PRIMARY KEY,
    institution_id TEXT NOT NULL REFERENCES institution (institution_id),
    source         TEXT NOT NULL CHECK (source IN ('exact', 'alias', 'manual', 'llm')),
    created_at     TEXT NOT NULL
);

CREATE TABLE affiliation_match (
    affiliation_match_id TEXT PRIMARY KEY,
    paper_author_id      TEXT NOT NULL REFERENCES paper_author (paper_author_id),
    raw_file_id          TEXT NOT NULL REFERENCES raw_file (raw_file_id),
    affiliation_raw      TEXT NOT NULL,
    institution_id       TEXT REFERENCES institution (institution_id),
    method               TEXT NOT NULL CHECK (method IN ('exact', 'alias', 'fuzzy', 'llm', 'manual')),
    confidence           REAL NOT NULL CHECK (confidence >= 0.0 AND confidence <= 1.0),
    status               TEXT NOT NULL CHECK (status IN ('auto', 'review', 'confirmed', 'rejected')),
    evidence_json        TEXT,
    supersedes           TEXT REFERENCES affiliation_match (affiliation_match_id),
    created_at           TEXT NOT NULL
);

CREATE TABLE extraction_run (
    run_id            TEXT PRIMARY KEY,
    edition_id        TEXT NOT NULL REFERENCES edition (edition_id),
    raw_file_id       TEXT NOT NULL REFERENCES raw_file (raw_file_id),
    extractor_name    TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
    metrics_json      TEXT,
    started_at        TEXT NOT NULL,
    finished_at       TEXT,
    error             TEXT
);

CREATE TABLE audit_event (
    event_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    entity     TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    field      TEXT NOT NULL,
    old_value  TEXT,
    new_value  TEXT,
    actor      TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX paper_session_idx ON paper (session_id);
CREATE INDEX paper_author_paper_idx ON paper_author (paper_id);
CREATE INDEX affiliation_match_author_idx ON affiliation_match (paper_author_id);
CREATE INDEX affiliation_match_status_idx ON affiliation_match (status);
CREATE INDEX raw_file_edition_idx ON raw_file (edition_id);
CREATE INDEX raw_file_sha256_idx ON raw_file (sha256);
CREATE INDEX institution_name_idx ON institution (canonical_name);
CREATE INDEX institution_alias_institution_idx ON institution_alias (institution_id);
CREATE INDEX session_edition_idx ON session (edition_id);

-- Append-only enforcement -------------------------------------------------

CREATE TRIGGER raw_file_no_update BEFORE UPDATE ON raw_file
BEGIN
    SELECT RAISE(ABORT, 'raw_file is append-only');
END;

CREATE TRIGGER raw_file_no_delete BEFORE DELETE ON raw_file
BEGIN
    SELECT RAISE(ABORT, 'raw_file is append-only');
END;

CREATE TRIGGER session_no_update BEFORE UPDATE ON session
BEGIN
    SELECT RAISE(ABORT, 'session is append-only');
END;

CREATE TRIGGER session_no_delete BEFORE DELETE ON session
BEGIN
    SELECT RAISE(ABORT, 'session is append-only');
END;

CREATE TRIGGER paper_no_update BEFORE UPDATE ON paper
BEGIN
    SELECT RAISE(ABORT, 'paper is append-only');
END;

CREATE TRIGGER paper_no_delete BEFORE DELETE ON paper
BEGIN
    SELECT RAISE(ABORT, 'paper is append-only');
END;

CREATE TRIGGER paper_author_no_update BEFORE UPDATE ON paper_author
BEGIN
    SELECT RAISE(ABORT, 'paper_author is append-only');
END;

CREATE TRIGGER paper_author_no_delete BEFORE DELETE ON paper_author
BEGIN
    SELECT RAISE(ABORT, 'paper_author is append-only');
END;

CREATE TRIGGER extraction_run_no_update BEFORE UPDATE ON extraction_run
BEGIN
    SELECT RAISE(ABORT, 'extraction_run is append-only');
END;

CREATE TRIGGER extraction_run_no_delete BEFORE DELETE ON extraction_run
BEGIN
    SELECT RAISE(ABORT, 'extraction_run is append-only');
END;

CREATE TRIGGER affiliation_match_no_update BEFORE UPDATE ON affiliation_match
BEGIN
    SELECT RAISE(ABORT, 'affiliation_match is append-only');
END;

CREATE TRIGGER affiliation_match_no_delete BEFORE DELETE ON affiliation_match
BEGIN
    SELECT RAISE(ABORT, 'affiliation_match is append-only');
END;

-- Audited current-state mutations -----------------------------------------

CREATE TRIGGER edition_audit_status AFTER UPDATE OF status ON edition
WHEN OLD.status IS NOT NEW.status
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('edition', OLD.edition_id, 'status', OLD.status, NEW.status, 'trigger',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER edition_audit_status_reason AFTER UPDATE OF status_reason ON edition
WHEN OLD.status_reason IS NOT NEW.status_reason
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('edition', OLD.edition_id, 'status_reason', OLD.status_reason, NEW.status_reason,
            'trigger', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER edition_audit_status_evidence AFTER UPDATE OF status_evidence_raw_file_id ON edition
WHEN OLD.status_evidence_raw_file_id IS NOT NEW.status_evidence_raw_file_id
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('edition', OLD.edition_id, 'status_evidence_raw_file_id',
            OLD.status_evidence_raw_file_id, NEW.status_evidence_raw_file_id, 'trigger',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_audit_insert AFTER INSERT ON institution
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution', NEW.institution_id, 'canonical_name', NULL, NEW.canonical_name,
            'trigger', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_audit_canonical_name AFTER UPDATE OF canonical_name ON institution
WHEN OLD.canonical_name IS NOT NEW.canonical_name
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution', OLD.institution_id, 'canonical_name', OLD.canonical_name,
            NEW.canonical_name, 'trigger', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_audit_country AFTER UPDATE OF country ON institution
WHEN OLD.country IS NOT NEW.country
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution', OLD.institution_id, 'country', OLD.country, NEW.country, 'trigger',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_audit_ror_id AFTER UPDATE OF ror_id ON institution
WHEN OLD.ror_id IS NOT NEW.ror_id
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution', OLD.institution_id, 'ror_id', OLD.ror_id, NEW.ror_id, 'trigger',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_audit_source AFTER UPDATE OF source ON institution
WHEN OLD.source IS NOT NEW.source
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution', OLD.institution_id, 'source', OLD.source, NEW.source, 'trigger',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_alias_audit_insert AFTER INSERT ON institution_alias
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution_alias', NEW.alias, 'institution_id', NULL, NEW.institution_id,
            'trigger', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_alias_audit_update AFTER UPDATE ON institution_alias
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution_alias', OLD.alias, 'institution_id', OLD.institution_id,
            NEW.institution_id, 'trigger', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER institution_alias_audit_delete AFTER DELETE ON institution_alias
BEGIN
    INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
    VALUES ('institution_alias', OLD.alias, 'institution_id', OLD.institution_id, NULL,
            'trigger', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

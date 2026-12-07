-- 0002_stage2_source_fields — Stage 2 extraction needs (ADR-024).
--
-- 1. Nullable paper source fields: paper_url, doi, external_paper_id.
-- 2. Rebuild paper_author so is_presenter is honest (NULL = source did not say)
--    and add role, set only when the source labels a role explicitly.
-- 3. Recreate paper_author's unique constraint, index and append-only triggers.
--
-- Never edit this file after it has been applied; add a new migration instead.

PRAGMA foreign_keys = OFF;

ALTER TABLE paper ADD COLUMN paper_url TEXT;
ALTER TABLE paper ADD COLUMN doi TEXT;
ALTER TABLE paper ADD COLUMN external_paper_id TEXT;

CREATE TABLE paper_author_new (
    paper_author_id   TEXT PRIMARY KEY,
    paper_id          TEXT NOT NULL REFERENCES paper (paper_id),
    raw_file_id       TEXT NOT NULL REFERENCES raw_file (raw_file_id),
    author_name_raw   TEXT NOT NULL,
    affiliation_raw   TEXT,
    position          INTEGER NOT NULL,
    is_presenter      INTEGER NULL CHECK (is_presenter IS NULL OR is_presenter IN (0, 1)),
    role              TEXT NULL CHECK (role IS NULL OR role IN
                                       ('author', 'presenter', 'discussant', 'chair',
                                        'organizer', 'other')),
    extractor_name    TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    extracted_at      TEXT NOT NULL,
    UNIQUE (paper_id, position)
);

INSERT INTO paper_author_new (
    paper_author_id, paper_id, raw_file_id, author_name_raw, affiliation_raw,
    position, is_presenter, role, extractor_name, extractor_version, extracted_at
)
SELECT
    paper_author_id, paper_id, raw_file_id, author_name_raw, affiliation_raw,
    position, is_presenter, NULL, extractor_name, extractor_version, extracted_at
FROM paper_author;

DROP TABLE paper_author;
ALTER TABLE paper_author_new RENAME TO paper_author;

CREATE INDEX paper_author_paper_idx ON paper_author (paper_id);

CREATE TRIGGER paper_author_no_update BEFORE UPDATE ON paper_author
BEGIN
    SELECT RAISE(ABORT, 'paper_author is append-only');
END;

CREATE TRIGGER paper_author_no_delete BEFORE DELETE ON paper_author
BEGIN
    SELECT RAISE(ABORT, 'paper_author is append-only');
END;

PRAGMA foreign_keys = ON;

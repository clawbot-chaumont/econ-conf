-- 0006_paper_jel — append-only JEL classifications with confidence.
--
-- One row per classification attempt. A re-run inserts a new row whose
-- `supersedes` points at the previous current row; `v_current_paper_jel` exposes
-- only the head of each chain. Classification is a manual, on-request stage and
-- is never part of the collect/extract/normalize pipeline.

CREATE TABLE paper_jel (
    paper_jel_id       TEXT PRIMARY KEY,
    paper_id           TEXT NOT NULL REFERENCES paper (paper_id),
    letter             TEXT NOT NULL,
    code               TEXT NOT NULL,
    code_description   TEXT NOT NULL,
    confidence         REAL CHECK (confidence IS NULL OR (confidence >= 0.0 AND confidence <= 1.0)),
    letter_confidence  REAL CHECK (
        letter_confidence IS NULL OR (letter_confidence >= 0.0 AND letter_confidence <= 1.0)
    ),
    program_jel        TEXT,
    program_jel_source TEXT,
    model              TEXT NOT NULL,
    classified_at      TEXT NOT NULL,
    supersedes         TEXT REFERENCES paper_jel (paper_jel_id)
);

CREATE INDEX paper_jel_paper_idx ON paper_jel (paper_id);
CREATE INDEX paper_jel_code_idx ON paper_jel (code);
CREATE INDEX paper_jel_supersedes_idx ON paper_jel (supersedes);

CREATE TRIGGER paper_jel_no_update BEFORE UPDATE ON paper_jel
BEGIN
    SELECT RAISE(ABORT, 'paper_jel is append-only');
END;

CREATE TRIGGER paper_jel_no_delete BEFORE DELETE ON paper_jel
BEGIN
    SELECT RAISE(ABORT, 'paper_jel is append-only');
END;

CREATE VIEW v_current_paper_jel AS
SELECT pj.*
FROM paper_jel pj
WHERE NOT EXISTS (
    SELECT 1 FROM paper_jel newer WHERE newer.supersedes = pj.paper_jel_id
);

CREATE VIEW v_paper_jel AS
SELECT
    se.series_id,
    e.edition_id,
    e.year,
    s.session_id,
    s.name AS session_name,
    p.paper_id,
    p.title AS paper_title,
    (
        SELECT group_concat(ordered.author_name_raw, '; ')
        FROM (
            SELECT pa.author_name_raw
            FROM paper_author pa
            WHERE pa.paper_id = p.paper_id
            ORDER BY pa.position
        ) AS ordered
    ) AS authors,
    pj.letter,
    pj.code,
    pj.code_description,
    pj.confidence AS score,
    pj.letter_confidence,
    pj.program_jel,
    pj.program_jel_source,
    pj.model,
    pj.classified_at
FROM v_current_paper_jel pj
JOIN paper p ON p.paper_id = pj.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id;

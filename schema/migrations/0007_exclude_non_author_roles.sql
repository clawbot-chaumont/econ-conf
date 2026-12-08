-- 0007_exclude_non_author_roles — discussants, chairs and organizers are not authors.
--
-- People attached to a paper as a discussant, session chair or organizer are stored
-- as paper_author rows with a role. They must not appear in paper author lists, the
-- author index, authorship counts or institution paper counts. A NULL role means the
-- source did not state a role and is kept as an author.
--
-- Recreates the read views (0004) with the role predicate folded in, and mirrors the
-- change in v_paper_jel.authors so classification never lists a discussant as author.
--
-- Never edit this file after it has been applied; add a new migration instead.

DROP VIEW IF EXISTS v_paper_authors;
DROP VIEW IF EXISTS v_paper_author_institutions;
DROP VIEW IF EXISTS v_institution_papers;
DROP VIEW IF EXISTS v_edition_summaries;
DROP VIEW IF EXISTS v_paper_jel;

CREATE VIEW v_paper_authors AS
SELECT
    se.series_id,
    e.edition_id,
    e.year,
    s.session_id,
    s.name AS session_name,
    s.starts_at,
    s.room,
    p.paper_id,
    p.title AS paper_title,
    pa.paper_author_id,
    pa.author_name_raw,
    pa.position,
    pa.is_presenter,
    pa.role,
    pa.affiliation_raw,
    (
        SELECT group_concat(name, '; ')
        FROM (
            SELECT DISTINCT i.canonical_name AS name
            FROM v_approved_match am
            JOIN institution i ON i.institution_id = am.institution_id
            WHERE am.paper_author_id = pa.paper_author_id
              AND am.institution_id IS NOT NULL
        )
    ) AS institution_names,
    (
        SELECT group_concat(institution_id, '; ')
        FROM (
            SELECT DISTINCT am.institution_id
            FROM v_approved_match am
            WHERE am.paper_author_id = pa.paper_author_id
              AND am.institution_id IS NOT NULL
        )
    ) AS institution_ids,
    (
        SELECT COUNT(*)
        FROM v_approved_match am
        WHERE am.paper_author_id = pa.paper_author_id
          AND am.institution_id IS NULL
    ) AS pending_review_matches
FROM paper_author pa
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer');

CREATE VIEW v_paper_author_institutions AS
SELECT
    se.series_id,
    e.edition_id,
    e.year,
    s.session_id,
    s.name AS session_name,
    p.paper_id,
    p.title AS paper_title,
    pa.paper_author_id,
    pa.author_name_raw,
    pa.position,
    pa.is_presenter,
    pa.role,
    am.affiliation_raw,
    am.method,
    am.confidence,
    i.institution_id,
    i.canonical_name,
    i.ror_id,
    i.ror_status
FROM v_approved_match am
JOIN institution i ON i.institution_id = am.institution_id
JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE am.institution_id IS NOT NULL
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));

CREATE VIEW v_institution_papers AS
SELECT
    i.institution_id,
    i.canonical_name,
    i.ror_id,
    i.ror_status,
    se.series_id,
    e.edition_id,
    e.year,
    s.session_id,
    s.name AS session_name,
    p.paper_id,
    p.title AS paper_title,
    pa.paper_author_id,
    pa.author_name_raw,
    pa.position,
    pa.is_presenter,
    pa.role,
    am.affiliation_raw
FROM v_approved_match am
JOIN institution i ON i.institution_id = am.institution_id
JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE am.institution_id IS NOT NULL
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));

CREATE VIEW v_edition_summaries AS
SELECT
    se.series_id,
    e.edition_id,
    e.year,
    e.status,
    (SELECT COUNT(*) FROM session s WHERE s.edition_id = e.edition_id) AS sessions,
    (
        SELECT COUNT(*) FROM paper p
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
    ) AS papers,
    (
        SELECT COUNT(*) FROM paper_author pa
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    ) AS authorships,
    (
        SELECT COUNT(DISTINCT pa.paper_author_id) FROM paper_author pa
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND EXISTS (
              SELECT 1 FROM v_approved_match am
              WHERE am.paper_author_id = pa.paper_author_id
                AND am.institution_id IS NOT NULL
          )
    ) AS authors_with_approved_affiliations,
    (
        SELECT COUNT(*) FROM v_approved_match am
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND am.institution_id IS NOT NULL
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    ) AS approved_matches,
    (
        SELECT COUNT(DISTINCT i.institution_id) FROM v_approved_match am
        JOIN institution i ON i.institution_id = am.institution_id
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    ) AS distinct_institutions,
    (
        SELECT COUNT(DISTINCT i.institution_id) FROM v_approved_match am
        JOIN institution i ON i.institution_id = am.institution_id
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND i.ror_status = 'matched'
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    ) AS ror_matched_institutions,
    (
        SELECT COUNT(DISTINCT i.institution_id) FROM v_approved_match am
        JOIN institution i ON i.institution_id = am.institution_id
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND i.ror_status = 'unmatched'
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    ) AS unmatched_institutions
FROM edition e
JOIN series se ON se.series_id = e.series_id;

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
              AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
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

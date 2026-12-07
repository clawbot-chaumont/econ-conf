-- 0004_views — Stage 4 read models. Only approved matches are exposed.
--
-- Approved = status auto/confirmed AND not superseded by a newer match. A current
-- match may itself supersede an older review row, so the condition is only the
-- "no newer row points at me" test.

CREATE VIEW v_approved_match AS
SELECT am.*
FROM affiliation_match am
WHERE am.status IN ('auto', 'confirmed')
  AND NOT EXISTS (
      SELECT 1 FROM affiliation_match newer
      WHERE newer.supersedes = am.affiliation_match_id
  );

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
JOIN series se ON se.series_id = e.series_id;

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
WHERE am.institution_id IS NOT NULL;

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
    ) AS approved_matches,
    (
        SELECT COUNT(DISTINCT i.institution_id) FROM v_approved_match am
        JOIN institution i ON i.institution_id = am.institution_id
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
    ) AS distinct_institutions,
    (
        SELECT COUNT(DISTINCT i.institution_id) FROM v_approved_match am
        JOIN institution i ON i.institution_id = am.institution_id
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id AND i.ror_status = 'matched'
    ) AS ror_matched_institutions,
    (
        SELECT COUNT(DISTINCT i.institution_id) FROM v_approved_match am
        JOIN institution i ON i.institution_id = am.institution_id
        JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
        JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id AND i.ror_status = 'unmatched'
    ) AS unmatched_institutions
FROM edition e
JOIN series se ON se.series_id = e.series_id;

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
WHERE am.institution_id IS NOT NULL;

CREATE VIEW v_institution_aliases AS
SELECT
    ia.alias,
    ia.institution_id,
    i.canonical_name,
    i.ror_id,
    i.ror_status,
    ia.source
FROM institution_alias ia
JOIN institution i ON i.institution_id = ia.institution_id;

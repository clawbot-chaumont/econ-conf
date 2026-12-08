-- ---------------------------------------------------------------------------
-- 0015_exclude_non_author_roles — discussants/chairs/organizers are not authors.
--
-- People attached to a paper as a discussant, session chair or organizer are
-- stored as paper_author rows with a role. They must not appear in paper author
-- lists, the author index, and must not inflate institution paper counts.
-- A NULL role means the source did not state a role and is kept as an author.
--
-- This mirrors SQLite migration 0007 and re-creates every materialised view that
-- reads paper_author, plus the search_papers RPC (latest definition 0009) and the
-- author branch of mv_search_entities (latest definition 0012).
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_paper_institutions;
DROP MATERIALIZED VIEW IF EXISTS mv_paper_facts;
DROP MATERIALIZED VIEW IF EXISTS mv_institution_summary;
DROP MATERIALIZED VIEW IF EXISTS mv_institution_top_conferences;
DROP MATERIALIZED VIEW IF EXISTS mv_institution_jel_profile;
DROP MATERIALIZED VIEW IF EXISTS mv_conference_summary;
DROP MATERIALIZED VIEW IF EXISTS mv_conference_top_institutions;
DROP MATERIALIZED VIEW IF EXISTS mv_conference_jel_profile;
DROP MATERIALIZED VIEW IF EXISTS mv_jel_by_conference;
DROP MATERIALIZED VIEW IF EXISTS mv_global_jel_baseline;
DROP MATERIALIZED VIEW IF EXISTS mv_search_entities;

CREATE MATERIALIZED VIEW mv_paper_facts AS
SELECT
    p.paper_id, s.edition_id, e.series_id, e.year,
    j.letter AS jel_letter, j.code AS jel_code, left(j.code, 2) AS jel_level2,
    (SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position)
        FROM paper_author a WHERE a.paper_id = p.paper_id
          AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))) AS authors
FROM paper p
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
LEFT JOIN v_current_paper_jel j ON j.paper_id = p.paper_id;
CREATE UNIQUE INDEX mv_paper_facts_pk ON mv_paper_facts (paper_id);
CREATE INDEX mv_paper_facts_conf ON mv_paper_facts (edition_id);
CREATE INDEX mv_paper_facts_series ON mv_paper_facts (series_id, paper_id);

CREATE MATERIALIZED VIEW mv_paper_institutions AS
SELECT DISTINCT pa.paper_id, am.institution_id
FROM v_approved_match am JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
WHERE am.institution_id IS NOT NULL
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));
CREATE UNIQUE INDEX mv_paper_institutions_pk
    ON mv_paper_institutions (paper_id, institution_id);
CREATE INDEX mv_paper_institutions_inst
    ON mv_paper_institutions (institution_id, paper_id);

CREATE MATERIALIZED VIEW mv_global_jel_baseline AS
WITH graded AS (
    SELECT jel_letter, jel_level2, COUNT(*) AS n
    FROM mv_paper_facts WHERE jel_code IS NOT NULL GROUP BY 1, 2
),
total AS (SELECT SUM(n) AS n FROM graded)
SELECT 'level1' AS level, jel_letter AS code, NULL::text AS level2,
       SUM(n) AS papers,
       ROUND(SUM(n)::numeric / NULLIF((SELECT n FROM total), 0), 6) AS share
FROM graded GROUP BY jel_letter
UNION ALL
SELECT 'level2', jel_letter, jel_level2, n,
       ROUND(n::numeric / NULLIF((SELECT n FROM total), 0), 6)
FROM graded;

CREATE MATERIALIZED VIEW mv_institution_summary AS
SELECT
    i.institution_id, i.canonical_name, i.ror_id, i.ror_status, i.country,
    COUNT(DISTINCT pi.paper_id) AS papers,
    COUNT(*) AS appearances,
    COUNT(DISTINCT f.series_id) AS conferences
FROM institution i
JOIN mv_paper_institutions pi ON pi.institution_id = i.institution_id
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
WHERE i.ror_id IS NOT NULL
GROUP BY i.institution_id;
CREATE UNIQUE INDEX mv_institution_summary_pk
    ON mv_institution_summary (institution_id);

CREATE MATERIALIZED VIEW mv_institution_top_conferences AS
SELECT institution_id, series_id, papers, share_of_institution FROM (
    SELECT
        pi.institution_id, f.series_id, COUNT(DISTINCT pi.paper_id) AS papers,
        ROUND(COUNT(DISTINCT pi.paper_id)::numeric /
              NULLIF(SUM(COUNT(DISTINCT pi.paper_id)) OVER (PARTITION BY pi.institution_id), 0), 6)
            AS share_of_institution,
        ROW_NUMBER() OVER (PARTITION BY pi.institution_id
                           ORDER BY COUNT(DISTINCT pi.paper_id) DESC, f.series_id) AS rank
    FROM mv_paper_institutions pi
    JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL
    GROUP BY pi.institution_id, f.series_id
) ranked WHERE rank <= 10;

CREATE MATERIALIZED VIEW mv_institution_jel_profile AS
SELECT pi.institution_id, f.jel_letter, f.jel_level2, COUNT(DISTINCT f.paper_id) AS papers
FROM mv_paper_institutions pi
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
JOIN institution i ON i.institution_id = pi.institution_id
WHERE f.jel_code IS NOT NULL AND i.ror_id IS NOT NULL
GROUP BY pi.institution_id, f.jel_letter, f.jel_level2;

CREATE MATERIALIZED VIEW mv_conference_summary AS
SELECT
    e.edition_id, e.series_id, e.year, e.status,
    COUNT(DISTINCT f.paper_id) AS papers,
    COUNT(DISTINCT pi.institution_id) FILTER (WHERE i.ror_id IS NOT NULL) AS institutions,
    COUNT(*) FILTER (WHERE i.ror_id ~ 'ror.org') AS policy_papers
FROM edition e
LEFT JOIN mv_paper_facts f ON f.edition_id = e.edition_id
LEFT JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
LEFT JOIN institution i ON i.institution_id = pi.institution_id
GROUP BY e.edition_id;

CREATE MATERIALIZED VIEW mv_conference_top_institutions AS
SELECT edition_id, institution_id, canonical_name, papers, share FROM (
    SELECT
        f.edition_id, pi.institution_id, i.canonical_name,
        COUNT(DISTINCT f.paper_id) AS papers,
        ROUND(COUNT(DISTINCT f.paper_id)::numeric /
              NULLIF(SUM(COUNT(DISTINCT f.paper_id)) OVER (PARTITION BY f.edition_id), 0), 6)
            AS share,
        ROW_NUMBER() OVER (PARTITION BY f.edition_id
                           ORDER BY COUNT(DISTINCT f.paper_id) DESC, i.canonical_name) AS rank
    FROM mv_paper_facts f
    JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL
    GROUP BY f.edition_id, pi.institution_id, i.canonical_name
) ranked WHERE rank <= 15;

CREATE MATERIALIZED VIEW mv_conference_jel_profile AS
SELECT edition_id, jel_letter, jel_level2, COUNT(*) AS papers
FROM mv_paper_facts WHERE jel_code IS NOT NULL
GROUP BY edition_id, jel_letter, jel_level2;

CREATE MATERIALIZED VIEW mv_jel_by_conference AS
SELECT
    f.jel_level2, f.edition_id, COUNT(*) AS papers,
    ROUND(COUNT(*)::numeric / NULLIF(t.total, 0), 6) AS share_of_conference
FROM mv_paper_facts f
JOIN (SELECT edition_id, COUNT(*) AS total FROM mv_paper_facts GROUP BY edition_id) t
    ON t.edition_id = f.edition_id
WHERE f.jel_code IS NOT NULL
GROUP BY f.jel_level2, f.edition_id, t.total;

CREATE MATERIALIZED VIEW mv_search_entities AS
SELECT
    'institution'::text AS entity_type,
    i.institution_id AS entity_id,
    i.canonical_name AS label,
    COALESCE(i.country, '') AS sublabel,
    lower(i.canonical_name) AS search_text,
    2 AS weight
FROM institution i
WHERE i.ror_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM mv_paper_institutions mi WHERE mi.institution_id = i.institution_id)
UNION ALL
SELECT
    'conference'::text,
    e.edition_id,
    CASE
        WHEN se.name ~ (e.year || '$') THEN se.name
        ELSE se.name || ' ' || e.year
    END,
    COALESCE(e.city || ', ' || e.country, COALESCE(e.city, e.country, '')),
    lower(se.name || ' ' || COALESCE(se.short_name, '') || ' ' || e.year),
    3
FROM edition e JOIN series se ON se.series_id = e.series_id
UNION ALL
SELECT
    'jel'::text,
    j.code,
    j.code || ' · ' || j.code_description,
    'JEL',
    lower(j.code || ' ' || j.code_description),
    3
FROM (SELECT DISTINCT code, code_description FROM v_current_paper_jel) j
UNION ALL
SELECT
    'author'::text,
    a.author_name_raw,
    a.author_name_raw,
    'Author',
    lower(a.author_name_raw),
    1
FROM (
    SELECT DISTINCT lower(author_name_raw) AS author_name_raw
    FROM paper_author
    WHERE role IS NULL OR role NOT IN ('discussant', 'chair', 'organizer')
) a;

CREATE UNIQUE INDEX mv_search_entities_pk
    ON mv_search_entities (entity_type, entity_id);
CREATE INDEX mv_search_entities_trgm
    ON mv_search_entities USING gin (search_text gin_trgm_ops);

-- Refresh populated aggregates after re-creation.
REFRESH MATERIALIZED VIEW mv_paper_facts;
REFRESH MATERIALIZED VIEW mv_paper_institutions;
REFRESH MATERIALIZED VIEW mv_global_jel_baseline;
REFRESH MATERIALIZED VIEW mv_institution_summary;
REFRESH MATERIALIZED VIEW mv_institution_top_conferences;
REFRESH MATERIALIZED VIEW mv_institution_jel_profile;
REFRESH MATERIALIZED VIEW mv_conference_summary;
REFRESH MATERIALIZED VIEW mv_conference_top_institutions;
REFRESH MATERIALIZED VIEW mv_conference_jel_profile;
REFRESH MATERIALIZED VIEW mv_jel_by_conference;
REFRESH MATERIALIZED VIEW mv_search_entities;

-- search_papers (latest definition 0009) with discussants/chairs/organizers excluded
-- from the author list and from the author-name search predicate.
DROP FUNCTION IF EXISTS search_papers(text, text, text, int, text[], text, int, int);
CREATE FUNCTION search_papers(
    p_q text DEFAULT NULL,
    p_edition_id text DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_year int DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_institution_id text DEFAULT NULL,
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    year int,
    session_name text,
    authors text,
    institutions text,
    institution_ids text[],
    jel_codes text[],
    total bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year        IS NULL OR f.year        = p_year)
          AND (p_jel_codes   IS NULL OR EXISTS (
                  SELECT 1 FROM v_current_paper_jel j
                  WHERE j.paper_id = f.paper_id
                    AND EXISTS (
                        SELECT 1 FROM unnest(p_jel_codes) c
                        WHERE j.code = c
                           OR (length(c) = 2 AND left(j.code, 2) = c)
                           OR (length(c) = 1 AND left(j.code, 1) = c))))
          AND (p_institution_id IS NULL OR EXISTS (
                  SELECT 1 FROM mv_paper_institutions mi
                  WHERE mi.paper_id = f.paper_id AND mi.institution_id = p_institution_id))
          AND (p_q IS NULL OR trim(p_q) = '' OR EXISTS (
                  SELECT 1 FROM paper p
                  WHERE p.paper_id = f.paper_id AND p.title ILIKE '%' || p_q || '%')
               OR EXISTS (
                  SELECT 1 FROM paper_author a
                  WHERE a.paper_id = f.paper_id AND a.author_name_raw ILIKE '%' || p_q || '%'
                    AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))))
    ),
    total AS (
        SELECT count(*)::bigint AS n FROM matched
    ),
    page AS (
        SELECT m.paper_id, m.edition_id, m.series_id, m.year, p.title,
               s.name AS session_name
        FROM matched m
        JOIN paper p ON p.paper_id = m.paper_id
        JOIN session s ON s.session_id = p.session_id
        ORDER BY m.year DESC, m.edition_id, p.title
        LIMIT greatest(1, least(coalesce(p_limit, 50), 500))
        OFFSET greatest(0, coalesce(p_offset, 0))
    )
    SELECT
        pg.paper_id,
        pg.title,
        pg.edition_id,
        pg.series_id,
        pg.year,
        pg.session_name,
        (SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position)
           FROM paper_author a WHERE a.paper_id = pg.paper_id
             AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))) AS authors,
        (SELECT string_agg(DISTINCT i.canonical_name, '; ')
           FROM mv_paper_institutions mi JOIN institution i ON i.institution_id = mi.institution_id
           WHERE mi.paper_id = pg.paper_id) AS institutions,
        (SELECT array_agg(DISTINCT mi.institution_id)
           FROM mv_paper_institutions mi WHERE mi.paper_id = pg.paper_id) AS institution_ids,
        (SELECT array_agg(DISTINCT j.code)
           FROM v_current_paper_jel j WHERE j.paper_id = pg.paper_id) AS jel_codes,
        t.n AS total
    FROM page pg
    CROSS JOIN total t
    ORDER BY pg.year DESC, pg.edition_id, pg.title;
$$;
GRANT EXECUTE ON FUNCTION search_papers(text, text, text, int, text[], text, int, int)
    TO anon, authenticated;

-- Re-grant the public read surface lost to the drops.
DO $$
DECLARE obj text;
BEGIN
    FOREACH obj IN ARRAY ARRAY[
        'mv_paper_facts','mv_paper_institutions','mv_global_jel_baseline',
        'mv_institution_summary','mv_institution_top_conferences',
        'mv_institution_jel_profile','mv_conference_summary',
        'mv_conference_top_institutions','mv_conference_jel_profile',
        'mv_jel_by_conference','mv_search_entities'
    ] LOOP
        EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', obj);
        EXECUTE format('GRANT SELECT ON %I TO anon, authenticated', obj);
    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';

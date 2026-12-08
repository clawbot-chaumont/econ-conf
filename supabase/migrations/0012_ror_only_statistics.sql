-- ---------------------------------------------------------------------------
-- Statistics surfaces show ROR-matched institutions only. Papers (and the
-- institutions attached to a paper box) keep every affiliation so nothing is
-- dropped from the corpus; only aggregate/ranking views are filtered.
--
-- "ROR institution" == institution.ror_id IS NOT NULL.
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_institution_summary;
DROP MATERIALIZED VIEW IF EXISTS mv_institution_top_conferences;
DROP MATERIALIZED VIEW IF EXISTS mv_institution_jel_profile;
DROP MATERIALIZED VIEW IF EXISTS mv_conference_summary;
DROP MATERIALIZED VIEW IF EXISTS mv_conference_top_institutions;
DROP MATERIALIZED VIEW IF EXISTS mv_search_entities;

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
FROM (SELECT DISTINCT lower(author_name_raw) AS author_name_raw FROM paper_author) a;

CREATE UNIQUE INDEX mv_search_entities_pk
    ON mv_search_entities (entity_type, entity_id);
CREATE INDEX mv_search_entities_trgm
    ON mv_search_entities USING gin (search_text gin_trgm_ops);

-- Re-grant the public read surface lost to the drops.
DO $$
DECLARE obj text;
BEGIN
    FOREACH obj IN ARRAY ARRAY[
        'mv_institution_summary','mv_institution_top_conferences',
        'mv_institution_jel_profile','mv_conference_summary',
        'mv_conference_top_institutions','mv_search_entities'
    ] LOOP
        EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', obj);
        EXECUTE format('GRANT SELECT ON %I TO anon, authenticated', obj);
    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';

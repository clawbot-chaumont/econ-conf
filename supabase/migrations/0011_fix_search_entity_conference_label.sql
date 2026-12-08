-- ---------------------------------------------------------------------------
-- A few series names embed their edition year ("NBER Summer Institute 2026"),
-- so appending the edition year produced "… 2026 2026". Only skip the suffix
-- when the series name already ends with the same year.
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_search_entities;

CREATE MATERIALIZED VIEW mv_search_entities AS
SELECT
    'institution'::text AS entity_type,
    i.institution_id AS entity_id,
    i.canonical_name AS label,
    COALESCE(i.country, '') AS sublabel,
    lower(i.canonical_name) AS search_text,
    2 AS weight
FROM institution i
WHERE EXISTS (SELECT 1 FROM mv_paper_institutions mi WHERE mi.institution_id = i.institution_id)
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

NOTIFY pgrst, 'reload schema';

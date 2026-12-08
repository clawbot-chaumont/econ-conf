-- ---------------------------------------------------------------------------
-- 0016_restore_search_entity_aliases — restore institution aliases in
-- mv_search_entities.
--
-- 0013 added an `aliases` column and taught search_entities /
-- search_institutions to match on it. 0015 re-created mv_search_entities to
-- exclude non-author roles (discussant, chair, organizer) but dropped the
-- column, so both autocomplete RPCs failed with
--   42703 column s.aliases does not exist
-- and the hero search returned no suggestions for any query.
--
-- This migration re-creates the view with both the alias column and the
-- 0015 author-role filter, keeping the 0013/0014 RPC signatures intact.
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_search_entities;

CREATE MATERIALIZED VIEW mv_search_entities AS
SELECT
    'institution'::text AS entity_type,
    i.institution_id AS entity_id,
    i.canonical_name AS label,
    COALESCE(i.country, '') AS sublabel,
    lower(i.canonical_name) AS search_text,
    COALESCE((
        SELECT array_agg(DISTINCT ia.alias::text)
        FROM institution_alias ia WHERE ia.institution_id = i.institution_id
    ), '{}'::text[]) AS aliases,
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
    '{}'::text[],
    3
FROM edition e JOIN series se ON se.series_id = e.series_id
UNION ALL
SELECT
    'jel'::text,
    j.code,
    j.code || ' · ' || j.code_description,
    'JEL',
    lower(j.code || ' ' || j.code_description),
    '{}'::text[],
    3
FROM (SELECT DISTINCT code, code_description FROM v_current_paper_jel) j
UNION ALL
SELECT
    'author'::text,
    a.author_name_raw,
    a.author_name_raw,
    'Author',
    lower(a.author_name_raw),
    '{}'::text[],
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

REFRESH MATERIALIZED VIEW mv_search_entities;

REVOKE ALL ON mv_search_entities FROM anon, authenticated;
GRANT SELECT ON mv_search_entities TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

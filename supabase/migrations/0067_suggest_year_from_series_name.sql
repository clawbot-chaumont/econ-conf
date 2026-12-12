-- ---------------------------------------------------------------------------
-- 0067_suggest_year_from_series_name — the conference autocomplete label is
-- "<series name> <year>". When a stored series name still ends with its
-- edition year the label carried the year twice ("… 2026 2026"), which the
-- /api/suggest route had to collapse client-side. Strip a trailing year from
-- the series name before appending the edition year, keep rows sortable, and
-- refresh the derived views so live labels pick up the corrected names.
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
    regexp_replace(se.name, '\s+20\d\d$', '') || ' ' || e.year,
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

REVOKE ALL ON mv_search_entities FROM anon, authenticated;
GRANT SELECT ON mv_search_entities TO anon, authenticated;

CREATE OR REPLACE FUNCTION search_entities(p_q text, p_limit int DEFAULT 20)
RETURNS TABLE (
    entity_type text,
    entity_id text,
    label text,
    sublabel text,
    score real,
    aliases text[]
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH q AS (SELECT nullif(trim(p_q), '') AS term)
    SELECT s.entity_type, s.entity_id, s.label, s.sublabel,
           (similarity(s.search_text, lower((SELECT term FROM q)))
            + CASE WHEN s.search_text LIKE lower((SELECT term FROM q)) || '%' THEN 0.5 ELSE 0 END)::real AS score,
           s.aliases
    FROM mv_search_entities s, q
    WHERE (SELECT term FROM q) IS NOT NULL
      AND (s.search_text ILIKE '%' || (SELECT term FROM q) || '%'
           OR similarity(s.search_text, lower((SELECT term FROM q))) > 0.25
           OR EXISTS (
               SELECT 1 FROM unnest(s.aliases) al
               WHERE al ILIKE '%' || (SELECT term FROM q) || '%'))
    ORDER BY score DESC, s.weight DESC, s.label
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100));
$$;
GRANT EXECUTE ON FUNCTION search_entities(text, int) TO anon, authenticated;

BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_search_entities;
EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_search_entities;
END;

NOTIFY pgrst, 'reload schema';

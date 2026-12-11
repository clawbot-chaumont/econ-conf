-- ---------------------------------------------------------------------------
-- 0055_paper_facet_options — complete filter options for the unified Papers
-- section on the conference, institution and JEL pages.
--
-- The programmes are large (AEA 2027: 2,263 papers / ~1k institutions; JEL C:
-- 1,199 papers), far beyond PostgREST's 1,000-row read cap and larger than any
-- reasonable "top N" summary. Deriving the dropdown options from the first page
-- of papers or from a capped list silently drops most of them.
--
-- These three RPCs aggregate the FULL distinct set of institutions, editions
-- (conferences) and JEL codes among every paper in the current scope, in SQL,
-- and return one jsonb blob each (scalar returns are not row-capped):
--
--   get_edition_paper_facets      institution + JEL options for one edition
--   get_institution_paper_facets  edition + JEL options for one institution
--   get_jel_paper_facets          edition + institution options for one JEL code
--
-- JEL options are the distinct full 2-/3-character codes present in the scope
-- (custom and `inst_*` institution ids included, since they come straight from
-- the rows). Institution options carry paper counts and are sorted by count
-- (ties alphabetical); JEL options are sorted by code; edition options by year.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS get_edition_paper_facets(text);
CREATE FUNCTION get_edition_paper_facets(p_edition_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH inst AS (
        SELECT mi.institution_id AS id, count(DISTINCT mi.paper_id) AS n
        FROM mv_paper_institutions mi
        WHERE mi.paper_id IN (
            SELECT paper_id FROM mv_paper_facts WHERE edition_id = p_edition_id)
        GROUP BY mi.institution_id
    ),
    jel AS (
        SELECT DISTINCT j.code
        FROM mv_current_paper_jel j
        WHERE j.paper_id IN (
            SELECT paper_id FROM mv_paper_facts WHERE edition_id = p_edition_id)
          AND j.code IS NOT NULL
    )
    SELECT jsonb_build_object(
        'institutions', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', i.id,
                       'name', coalesce(inst.canonical_name, i.id),
                       'papers', i.n)
                   ORDER BY i.n DESC, coalesce(inst.canonical_name, i.id))
            FROM inst i
            LEFT JOIN institution inst ON inst.institution_id = i.id), '[]'::jsonb),
        'jel', coalesce((
            SELECT jsonb_agg(j.code ORDER BY j.code) FROM jel j), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION get_edition_paper_facets(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_paper_facets(text) TO anon, authenticated;

DROP FUNCTION IF EXISTS get_institution_paper_facets(text);
CREATE FUNCTION get_institution_paper_facets(p_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH scope AS (
        SELECT mi.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_institutions mi
        JOIN mv_paper_facts f ON f.paper_id = mi.paper_id
        WHERE mi.institution_id = p_id
    ),
    ed AS (
        SELECT s.edition_id, s.series_id, s.year, count(DISTINCT s.paper_id) AS n
        FROM scope s
        GROUP BY s.edition_id, s.series_id, s.year
    ),
    jel AS (
        SELECT DISTINCT j.code
        FROM mv_current_paper_jel j
        WHERE j.paper_id IN (SELECT paper_id FROM scope)
          AND j.code IS NOT NULL
    )
    SELECT jsonb_build_object(
        'conferences', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'edition_id', e.edition_id,
                       'series_id', e.series_id,
                       'name', coalesce(se.name, upper(e.series_id)),
                       'year', e.year,
                       'papers', e.n)
                   ORDER BY e.year DESC, coalesce(se.name, upper(e.series_id)))
            FROM ed e
            LEFT JOIN series se ON se.series_id = e.series_id), '[]'::jsonb),
        'jel', coalesce((
            SELECT jsonb_agg(j.code ORDER BY j.code) FROM jel j), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION get_institution_paper_facets(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_institution_paper_facets(text) TO anon, authenticated;

DROP FUNCTION IF EXISTS get_jel_paper_facets(text);
CREATE FUNCTION get_jel_paper_facets(p_code text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    -- Same JEL matching rule as search_papers: full code, 2-letter level-2
    -- prefix or 1-letter field prefix.
    WITH matched AS (
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE EXISTS (
            SELECT 1 FROM mv_current_paper_jel j
            WHERE j.paper_id = f.paper_id
              AND (j.code = p_code
                   OR (length(p_code) = 2 AND left(j.code, 2) = p_code)
                   OR (length(p_code) = 1 AND left(j.code, 1) = p_code)))
    ),
    ed AS (
        SELECT m.edition_id, m.series_id, m.year, count(*) AS n
        FROM matched m
        GROUP BY m.edition_id, m.series_id, m.year
    ),
    inst AS (
        SELECT mi.institution_id AS id, count(DISTINCT mi.paper_id) AS n
        FROM mv_paper_institutions mi
        WHERE mi.paper_id IN (SELECT paper_id FROM matched)
        GROUP BY mi.institution_id
    )
    SELECT jsonb_build_object(
        'conferences', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'edition_id', e.edition_id,
                       'series_id', e.series_id,
                       'name', coalesce(se.name, upper(e.series_id)),
                       'year', e.year,
                       'papers', e.n)
                   ORDER BY e.year DESC, coalesce(se.name, upper(e.series_id)))
            FROM ed e
            LEFT JOIN series se ON se.series_id = e.series_id), '[]'::jsonb),
        'institutions', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', i.id,
                       'name', coalesce(inst.canonical_name, i.id),
                       'papers', i.n)
                   ORDER BY i.n DESC, coalesce(inst.canonical_name, i.id))
            FROM inst i
            LEFT JOIN institution inst ON inst.institution_id = i.id), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION get_jel_paper_facets(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_jel_paper_facets(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

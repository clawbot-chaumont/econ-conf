-- Fetch the institution page's paper list, series counts and page JSON in
-- parallel instead of one after another, and return the series list so the
-- web app no longer pulls every paper row just to build a filter dropdown.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_institution_page_parallel(
    p_id text,
    p_jel_codes text[] DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_q text DEFAULT NULL,
    p_offset integer DEFAULT 0,
    p_limit integer DEFAULT 40
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'page', get_institution_page(p_id),
        'papers', coalesce(
            (
                SELECT jsonb_agg(to_jsonb(p))
                FROM search_papers(p_id, p_series_id, p_jel_codes, p_q, p_offset, p_limit) p
            ),
            '[]'::jsonb
        ),
        'series', coalesce(
            (
                SELECT jsonb_agg(to_jsonb(s))
                FROM get_institution_series_counts(ARRAY[p_id], (SELECT array_agg(DISTINCT f.series_id) FROM mv_paper_institutions pi JOIN mv_paper_facts f ON f.paper_id = pi.paper_id WHERE pi.institution_id = p_id)) s
            ),
            '[]'::jsonb
        )
    );
$$;

GRANT EXECUTE ON FUNCTION get_institution_page_parallel(text, text[], text, text, integer, integer)
    TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 0038_institution_page_slim — drop unused `recent_papers`, fix the nested call.
--
-- Two problems in the institution page path:
--   1. get_institution_page returned a `recent_papers` array (up to 25 rows) that
--      the web app never renders (the real list comes from the separate `papers`
--      field). It inflated the response to ~12 KB and forced extra work on every
--      call. Removed; the `papers` field is unchanged.
--   2. get_institution_page_parallel called search_papers with POSITIONAL args in
--      the wrong order against the 8-arg signature (p_offset landed in a text[]
--      slot), producing a slow, semantically dubious resolution. Rewritten to use
--      NAMED arguments so the call is unambiguous and matches search_papers'
--      (p_q, p_edition_id, p_series_id, p_year, p_jel_codes, p_institution_id,
--      p_limit, p_offset) contract.
--
-- get_institution_page keeps its SECURITY DEFINER + site_origin_allowed() guard
-- from 0033; only the `recent_papers` block is dropped. Returned column list is
-- otherwise identical (institution, aliases, top_conferences, jel_profile).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_institution_page(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    iid text;
BEGIN
    IF NOT site_origin_allowed() THEN
        RETURN NULL;
    END IF;

    SELECT institution_id INTO iid FROM institution
    WHERE institution_id = p_id OR ror_id = p_id LIMIT 1;
    IF iid IS NULL THEN RETURN NULL; END IF;

    RETURN jsonb_build_object(
        'institution', (SELECT to_jsonb(s) FROM mv_institution_summary s
                        WHERE s.institution_id = iid),
        'aliases', COALESCE((
            SELECT jsonb_agg(v.alias ORDER BY v.alias)
            FROM v_institution_aliases v WHERE v.institution_id = iid), '[]'::jsonb),
        'top_conferences', COALESCE((
            SELECT jsonb_agg(to_jsonb(t) ORDER BY t.papers DESC)
            FROM mv_institution_top_conferences t
            WHERE t.institution_id = iid), '[]'::jsonb),
        'jel_profile', COALESCE((
            SELECT jsonb_agg(to_jsonb(j) ORDER BY j.papers DESC)
            FROM mv_institution_jel_profile j
            WHERE j.institution_id = iid), '[]'::jsonb)
    );
END;
$$;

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
                FROM search_papers(
                    p_q        => p_q,
                    p_series_id => p_series_id,
                    p_jel_codes => p_jel_codes,
                    p_institution_id => p_id,
                    p_limit    => p_limit,
                    p_offset   => p_offset
                ) p
            ),
            '[]'::jsonb
        ),
        'series', coalesce(
            (
                SELECT jsonb_agg(to_jsonb(s))
                FROM get_institution_series_counts(
                    ARRAY[p_id],
                    (SELECT array_agg(DISTINCT f.series_id)
                       FROM mv_paper_institutions pi
                       JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
                      WHERE pi.institution_id = p_id)
                ) s
            ),
            '[]'::jsonb
        )
    );
$$;

GRANT EXECUTE ON FUNCTION get_institution_page(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION get_institution_page_parallel(text, text[], text, text, integer, integer)
    TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- Stage 5: make the read RPCs SECURITY INVOKER now that anon has SELECT on the
-- academic tables, and fix a PL/pgSQL variable/column ambiguity in get_jel_page.

ALTER FUNCTION search_entities(text, int) SECURITY INVOKER;
ALTER FUNCTION search_papers(text, text, text, int, text[], text, int, int) SECURITY INVOKER;
ALTER FUNCTION get_author_appearances(text, int) SECURITY INVOKER;
ALTER FUNCTION get_conference_page(text) SECURITY INVOKER;
ALTER FUNCTION get_institution_page(text) SECURITY INVOKER;
ALTER FUNCTION get_jel_page(text) SECURITY INVOKER;
ALTER FUNCTION get_home_deadlines(int) SECURITY INVOKER;
ALTER FUNCTION similar_conferences(text, int) SECURITY INVOKER;

CREATE OR REPLACE FUNCTION get_jel_page(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_code text := upper(trim(p_code));
BEGIN
    RETURN jsonb_build_object(
        'code', v_code,
        'level', CASE WHEN length(v_code) = 1 THEN 'level1' ELSE 'level2' END,
        'baseline', COALESCE((
            SELECT jsonb_agg(to_jsonb(b) ORDER BY b.papers DESC)
            FROM mv_global_jel_baseline b
            WHERE b.code = v_code OR b.level2 = v_code), '[]'::jsonb),
        'by_conference', COALESCE((
            SELECT jsonb_agg(to_jsonb(j) ORDER BY j.papers DESC)
            FROM (SELECT jel_level2, edition_id, papers, share_of_conference
                  FROM mv_jel_by_conference
                  WHERE jel_level2 = v_code
                  ORDER BY papers DESC LIMIT 50) j), '[]'::jsonb)
    );
END;
$$;

GRANT EXECUTE ON FUNCTION get_jel_page(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

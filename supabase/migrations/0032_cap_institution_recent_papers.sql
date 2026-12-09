-- ---------------------------------------------------------------------------
-- Cap the `recent_papers` payload returned by get_institution_page.
--
-- The previous definition placed `LIMIT 25` on the inner DISTINCT ON subquery,
-- where it trimmed by paper_id before the year ordering — for institutions with
-- hundreds of papers (e.g. NBER, 421) it emitted ~500 rows through jsonb_agg,
-- inflating the response to ~180 KB. That payload exceeds the Next.js
-- `unstable_cache` entry size, so `getInstitutionPageBundle` resolved to null in
-- production and the institution page 404'd. `recent_papers` is also never
-- rendered by the web app (the readable list comes from the separate `papers`
-- field). Cap it at 25 rows in the outer aggregate.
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
            WHERE j.institution_id = iid), '[]'::jsonb),
        'recent_papers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'paper_id', p.paper_id, 'paper_title', p.paper_title,
                'edition_id', p.edition_id, 'series_id', p.series_id,
                'year', p.year, 'session_name', p.session_name,
                'authors', p.author_name_raw))
            FROM (
                SELECT DISTINCT ON (vp.paper_id)
                    vp.paper_id, vp.paper_title, vp.edition_id, vp.series_id,
                    vp.year, vp.session_name, vp.author_name_raw
                FROM v_institution_papers vp
                WHERE vp.institution_id = iid
                ORDER BY vp.paper_id, vp.position
            ) p
            WHERE p.paper_id IN (
                SELECT q.paper_id FROM (
                    SELECT DISTINCT ON (vp.paper_id) vp.paper_id, vp.year, vp.paper_title
                    FROM v_institution_papers vp
                    WHERE vp.institution_id = iid
                    ORDER BY vp.paper_id, vp.position
                ) q
                ORDER BY q.year DESC, q.paper_title
                LIMIT 25
            )), '[]'::jsonb)
    );
END;
$$;

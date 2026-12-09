-- ---------------------------------------------------------------------------
-- 0039_reconcile_live — bring production in line with the repo migrations
--                       0034 / 0035 / 0036 / 0038 that were never applied.
--
-- This is idempotent and non-behavioral for callers: same RPC columns, same
-- order, same result set. It only (a) adds missing indexes, (b) materialises
-- the "current" JEL rows and repoints search_papers at them, and (c) slims the
-- institution profile payload. See supabase/DRIFT.md for the full audit.
--
-- NOTE: 0033 (site_origin_allowed origin gating) is intentionally NOT included
-- here — it is an access policy change that needs an explicit decision. Every
-- function below keeps its 0033-less (ungated) behavior, matching what is live.
-- ---------------------------------------------------------------------------

-- (1) Missing 0034 indexes on mv_paper_facts. --------------------------------
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_letter ON mv_paper_facts (jel_letter);
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_level2 ON mv_paper_facts (jel_level2);
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_code   ON mv_paper_facts (jel_code);
CREATE INDEX IF NOT EXISTS mv_paper_facts_year       ON mv_paper_facts (year);

-- (2) 0035: materialise the "current" (not superseded) JEL rows. -------------
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_current_paper_jel AS
SELECT pj.* FROM paper_jel pj
WHERE NOT EXISTS (
    SELECT 1 FROM paper_jel newer WHERE newer.supersedes = pj.paper_jel_id
);

CREATE UNIQUE INDEX IF NOT EXISTS mv_current_paper_jel_pk
    ON mv_current_paper_jel (paper_jel_id);
CREATE INDEX IF NOT EXISTS mv_current_paper_jel_paper_idx
    ON mv_current_paper_jel (paper_id);
CREATE INDEX IF NOT EXISTS mv_current_paper_jel_code_idx
    ON mv_current_paper_jel (code);

ALTER MATERIALIZED VIEW mv_current_paper_jel OWNER TO postgres;
GRANT SELECT ON mv_current_paper_jel TO anon, authenticated, service_role;
ANALYZE mv_current_paper_jel;

-- (3) 0036: page-first search_papers, reading the matview instead of the view.
CREATE OR REPLACE FUNCTION public.search_papers(
    p_q text DEFAULT NULL,
    p_edition_id text DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_year integer DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_institution_id text DEFAULT NULL,
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0
)
RETURNS TABLE(paper_id text, title text, edition_id text, series_id text, series_name text, year integer, session_name text, authors text, institutions text, institution_ids text[], jel_codes text[], total bigint, authors_detail jsonb)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
    WITH matched AS (
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year        IS NULL OR f.year        = p_year)
          AND (p_jel_codes   IS NULL OR EXISTS (
                  SELECT 1 FROM mv_current_paper_jel j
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
        (SELECT se.name FROM series se WHERE se.series_id = pg.series_id) AS series_name,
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
           FROM mv_current_paper_jel j WHERE j.paper_id = pg.paper_id) AS jel_codes,
        t.n AS total,
        (SELECT jsonb_agg(
                    jsonb_build_object(
                        'name', a.author_name_raw,
                        'position', a.position,
                        'institutions', (
                            SELECT jsonb_agg(
                                       jsonb_build_object(
                                           'id', i.institution_id,
                                           'name', i.canonical_name)
                                       ORDER BY i.canonical_name)
                            FROM v_approved_match am
                            JOIN institution i ON i.institution_id = am.institution_id
                            WHERE am.paper_author_id = a.paper_author_id
                              AND am.institution_id IS NOT NULL)
                    )
                    ORDER BY a.position)
           FROM paper_author a
           WHERE a.paper_id = pg.paper_id) AS authors_detail
    FROM page pg
    CROSS JOIN total t
    ORDER BY pg.year DESC, pg.edition_id, pg.title;
$function$;

GRANT EXECUTE ON FUNCTION public.search_papers(text, text, text, integer, text[], text, integer, integer)
    TO anon, authenticated;

-- (4) 0038: slim get_institution_page — drop the unused recent_papers block.
--     Guard-free: 0033 (site_origin_allowed) is not applied on this project.
CREATE OR REPLACE FUNCTION public.get_institution_page(p_id text)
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
            WHERE j.institution_id = iid), '[]'::jsonb)
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_institution_page(text) TO anon, authenticated;

-- (5) Re-affirm the named-arg institution page bundle (already live; idempotent).
CREATE OR REPLACE FUNCTION public.get_institution_page_parallel(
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

GRANT EXECUTE ON FUNCTION public.get_institution_page_parallel(text, text[], text, text, integer, integer)
    TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

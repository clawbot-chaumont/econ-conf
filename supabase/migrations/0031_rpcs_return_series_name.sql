-- ---------------------------------------------------------------------------
-- 0031_rpcs_return_series_name — include the conference (series) name on every
-- paper row so paper lists shown outside a conference page (author, JEL,
-- institution) can label each paper with a clickable conference link.
--
-- Adds a trailing `series_name` column; existing columns are unchanged.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS search_papers(text, text, text, int, text[], text, int, int);
CREATE FUNCTION search_papers(
    p_q text DEFAULT NULL,
    p_edition_id text DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_year int DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_institution_id text DEFAULT NULL,
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    series_name text,
    year int,
    session_name text,
    authors text,
    institutions text,
    institution_ids text[],
    jel_codes text[],
    total bigint,
    authors_detail jsonb
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year        IS NULL OR f.year        = p_year)
          AND (p_jel_codes   IS NULL OR EXISTS (
                  SELECT 1 FROM v_current_paper_jel j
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
           FROM v_current_paper_jel j WHERE j.paper_id = pg.paper_id) AS jel_codes,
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
$$;
GRANT EXECUTE ON FUNCTION search_papers(text, text, text, int, text[], text, int, int)
    TO anon, authenticated;

DROP FUNCTION IF EXISTS get_author_appearances(text, int);
CREATE FUNCTION get_author_appearances(p_name text, p_limit int DEFAULT 100)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    series_name text,
    year int,
    session_name text,
    author_name_raw text,
    affiliation_raw text,
    institutions text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT
        v.paper_id, v.paper_title, v.edition_id, v.series_id,
        (SELECT se.name FROM series se WHERE se.series_id = v.series_id) AS series_name,
        v.year, v.session_name,
        v.author_name_raw, v.affiliation_raw, v.institution_names
    FROM v_paper_authors v
    WHERE v.author_name_raw ILIKE trim(p_name)
       OR similarity(lower(v.author_name_raw), lower(trim(p_name))) > 0.6
    ORDER BY v.year DESC, v.edition_id, v.paper_title
    LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$$;
GRANT EXECUTE ON FUNCTION get_author_appearances(text, int) TO anon, authenticated;


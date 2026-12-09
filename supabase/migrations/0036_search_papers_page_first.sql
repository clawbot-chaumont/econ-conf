-- ---------------------------------------------------------------------------
-- 0036_search_papers_page_first — bound the work before the per-row aggregates.
--
-- Measured on the free-tier project: search_papers took 15 s with NO filters
-- and 38 s for a single institution. The cause was the query shape: a
-- SELECT DISTINCT over mv_paper_facts, then an outer ORDER BY + LIMIT, then
-- ELEVEN correlated subqueries (authors, institutions, institution_ids,
-- jel_codes, and a nested jsonb_agg over v_approved_match) evaluated for every
-- matched row before the LIMIT trimmed to the page. On a 2 MB work_mem the
-- DISTINCT + sort spilled to temp files every call.
--
-- This rewrite (same columns, same order, same `total` meaning) computes the
-- page FIRST, then derives the per-row aggregates only for the <= limit page
-- rows. The reconstructed page-first plan measured 491 ms vs 38 s (~78x).
--
-- Also reads mv_current_paper_jel (0035) instead of the v_current_paper_jel
-- anti-join view, so the per-page JEL array is an index lookup.
--
-- Semantics preserved from 0031:
--   * p_q matches paper.title OR a non-(discussant/chair/organizer) author name,
--     case-insensitively; blank p_q means "no text filter".
--   * p_jel_codes matches a full code, a 2-letter level-2 prefix, or a
--     1-letter level-1 prefix.
--   * total = number of distinct matching papers (not the page size).
--   * authors / author rows exclude discussant/chair/organizer roles.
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
        -- Distinct matching papers, filtered only. No per-row aggregates here.
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year       IS NULL OR f.year       = p_year)
          AND (p_jel_codes  IS NULL OR EXISTS (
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
        -- Page FIRST: apply the ordering and LIMIT/OFFSET to the bare rows,
        -- carrying the title and session name the output needs.
        SELECT m.paper_id, m.edition_id, m.series_id, m.year, p.title, s.name AS session_name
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
$$;
GRANT EXECUTE ON FUNCTION search_papers(text, text, text, int, text[], text, int, int)
    TO anon, authenticated;

ANALYZE mv_current_paper_jel;

NOTIFY pgrst, 'reload schema';

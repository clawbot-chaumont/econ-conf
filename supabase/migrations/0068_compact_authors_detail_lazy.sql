-- ---------------------------------------------------------------------------
-- 0068_compact_listing — precomputed scalar rows for the programme listing.
--
-- `next build` failed prerendering /conferences/aea with
--   57014 canceling statement due to statement timeout
-- from get_edition_papers_compact. AEA editions hold ~2.2k papers. Since 0063
-- the RPC enriched *every* author of *every* paper with slug joins, so one
-- call built a multi-MB jsonb aggregate synchronously. Repeated per edition
-- while SSG fans out, it exceeded the statement timeout.
--
-- The programme *listing* (the whole filtered set of an edition, and the
-- institution "all papers" view) only needs per-paper scalars plus the
-- institution set. Author→institution *detail* is fetched lazily, per visible
-- window, by get_paper_authors_detail (unchanged). So this migration:
--
--   1. materialises mv_paper_listing — the same shape as mv_edition_paper_rows
--      minus authors_detail (the expensive jsonb) — one indexed scan per read;
--   2. repoints get_edition_papers_compact at it, returning the listing as ONE
--      jsonb value with no per-row slug subqueries (institution_slugs = '{}');
--   3. repoints get_edition_papers (the row-capped first screen) at it.
--
-- Signatures, return keys, paging/order, SECURITY DEFINER and grants are
-- preserved. Built on 0059's all-words accent-fold text predicate.
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_paper_listing;
CREATE MATERIALIZED VIEW mv_paper_listing AS
SELECT
    r.edition_id,
    r.paper_id,
    r.series_id,
    r.year,
    r.series_name,
    r.title,
    r.session_name,
    r.authors,
    r.institutions,
    r.institution_ids,
    r.jel_codes
FROM mv_edition_paper_rows r;
CREATE UNIQUE INDEX mv_paper_listing_pk ON mv_paper_listing (edition_id, paper_id);
CREATE INDEX mv_paper_listing_edition ON mv_paper_listing (edition_id);
ANALYZE mv_paper_listing;
GRANT SELECT ON mv_paper_listing TO anon, authenticated;

-- Keep it fresh with the rest of the analytics views (it depends on
-- mv_edition_paper_rows, so refresh right after it).
CREATE OR REPLACE FUNCTION refresh_analytics()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_facts; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_paper_facts; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_institutions; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_paper_institutions; END;
    REFRESH MATERIALIZED VIEW mv_global_jel_baseline;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_institution_summary; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_institution_summary; END;
    REFRESH MATERIALIZED VIEW mv_institution_top_conferences;
    REFRESH MATERIALIZED VIEW mv_institution_jel_profile;
    REFRESH MATERIALIZED VIEW mv_conference_summary;
    REFRESH MATERIALIZED VIEW mv_conference_top_institutions;
    REFRESH MATERIALIZED VIEW mv_conference_jel_profile;
    REFRESH MATERIALIZED VIEW mv_jel_by_conference;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_conference_openness; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_conference_openness; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_author_summary; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_author_summary; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_search_entities; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_search_entities; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_edition_paper_rows; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_edition_paper_rows; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_jel_descriptions; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_jel_descriptions; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_listing; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_paper_listing; END;
END;
$$;
REVOKE ALL ON FUNCTION refresh_analytics() FROM PUBLIC;

-- First screen: row-capped scalar listing (author detail is lazy-loaded).
DROP FUNCTION IF EXISTS get_edition_papers(text, text, text[], text, int, int);
CREATE FUNCTION get_edition_papers(
    p_edition_id text,
    p_institution_id text DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_q text DEFAULT NULL,
    p_limit int DEFAULT NULL,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    paper_id text, title text, edition_id text, series_id text, series_name text,
    year integer, session_name text, authors text, institutions text,
    institution_ids text[], jel_codes text[], total bigint, authors_detail jsonb,
    institution_slugs jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT r.*
        FROM mv_paper_listing r
        WHERE r.edition_id = p_edition_id
          AND (p_institution_id IS NULL OR p_institution_id = ANY (r.institution_ids))
          AND (p_jel_codes IS NULL OR EXISTS (
                  SELECT 1 FROM unnest(p_jel_codes) c
                  WHERE EXISTS (
                      SELECT 1 FROM unnest(r.jel_codes) jc
                      WHERE jc = c
                         OR (length(c) = 2 AND left(jc, 2) = c)
                         OR (length(c) = 1 AND left(jc, 1) = c))))
          AND (p_q IS NULL OR trim(p_q) = ''
               OR r.title ILIKE '%' || p_q || '%'
               OR EXISTS (
                   SELECT 1 FROM paper_author a
                   WHERE a.paper_id = r.paper_id
                     AND a.author_name_raw ILIKE '%' || p_q || '%'
                     AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer'))))
    ),
    total AS (SELECT count(*)::bigint AS n FROM matched)
    SELECT
        m.paper_id, m.title, m.edition_id, m.series_id, m.series_name, m.year,
        m.session_name, m.authors, m.institutions, m.institution_ids, m.jel_codes,
        t.n AS total,
        '[]'::jsonb AS authors_detail,
        COALESCE((
            SELECT jsonb_object_agg(ids.id, ei.slug)
            FROM unnest(m.institution_ids) AS ids(id)
            JOIN entity_slug_institution ei ON ei.institution_id = ids.id
        ), '{}'::jsonb) AS institution_slugs
    FROM matched m
    CROSS JOIN total t
    ORDER BY m.year DESC, m.edition_id, m.title
    LIMIT greatest(1, least(coalesce(p_limit, 500), 500))
    OFFSET greatest(0, coalesce(p_offset, 0));
$$;
REVOKE ALL ON FUNCTION get_edition_papers(text, text, text[], text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_papers(text, text, text[], text, int, int) TO anon, authenticated;

-- Whole-edition listing as a single jsonb (no per-row slug subqueries).
DROP FUNCTION IF EXISTS get_edition_papers_compact(text, text, text[], text, int, int);
CREATE FUNCTION get_edition_papers_compact(
    p_edition_id text,
    p_institution_id text DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_q text DEFAULT NULL,
    p_limit int DEFAULT NULL,
    p_offset int DEFAULT 0
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH words AS (
        SELECT unnest(public.search_words(p_q)) AS w
    ),
    matched AS (
        SELECT r.*
        FROM mv_paper_listing r
        WHERE r.edition_id = p_edition_id
          AND (p_institution_id IS NULL OR p_institution_id = ANY (r.institution_ids))
          AND (p_jel_codes IS NULL OR EXISTS (
                  SELECT 1 FROM unnest(p_jel_codes) c
                  WHERE EXISTS (
                      SELECT 1 FROM unnest(r.jel_codes) jc
                      WHERE jc = c
                         OR (length(c) = 2 AND left(jc, 2) = c)
                         OR (length(c) = 1 AND left(jc, 1) = c))))
          AND (NOT EXISTS (SELECT 1 FROM words) OR NOT EXISTS (
                  SELECT 1 FROM words
                  WHERE NOT (
                      public.search_fold(r.title) ILIKE '%' || words.w || '%'
                      OR EXISTS (
                          SELECT 1 FROM paper_author a
                          WHERE a.paper_id = r.paper_id
                            AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))
                            AND public.search_fold(a.author_name_raw) ILIKE '%' || words.w || '%'))))
    ),
    total AS (SELECT count(*)::bigint AS n FROM matched),
    page AS (
        SELECT m.*
        FROM matched m
        ORDER BY m.year DESC, m.edition_id, m.title
        LIMIT greatest(1, least(coalesce(p_limit, 500), 500))
        OFFSET greatest(0, coalesce(p_offset, 0))
    )
    SELECT jsonb_build_object(
        'total', (SELECT n FROM total),
        'papers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'paper_id', pg.paper_id, 'title', pg.title, 'edition_id', pg.edition_id,
                'series_id', pg.series_id, 'series_name', pg.series_name, 'year', pg.year,
                'session_name', pg.session_name, 'authors', pg.authors,
                'institutions', pg.institutions, 'institution_ids', pg.institution_ids,
                'jel_codes', pg.jel_codes,
                'authors_detail', '[]'::jsonb,
                'institution_slugs', '{}'::jsonb)
                ORDER BY pg.year DESC, pg.edition_id, pg.title)
            FROM page pg), '[]'::jsonb)
    );
$$;
REVOKE ALL ON FUNCTION get_edition_papers_compact(text, text, text[], text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_papers_compact(text, text, text[], text, int, int)
    TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

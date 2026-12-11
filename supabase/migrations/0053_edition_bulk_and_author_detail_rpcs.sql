-- ---------------------------------------------------------------------------
-- Fast, single-request programme reads from mv_edition_paper_rows.
--
-- get_edition_papers_compact: the whole (filtered) programme as ONE jsonb value
--   (no 5-batch loop; PostgREST's 1000-row cap on set-returning functions does
--   not apply to a scalar jsonb return). Omits authors_detail to keep the blob
--   small; the client lazy-loads it per visible window.
-- get_paper_authors_detail: author → institution detail for a specific set of
--   paper ids, returned as one jsonb map {paper_id: authors_detail}.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS get_edition_papers_compact(text, text, text[], text);

CREATE FUNCTION get_edition_papers_compact(
    p_edition_id text,
    p_institution_id text DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_q text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT r.*
        FROM mv_edition_paper_rows r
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
    SELECT jsonb_build_object(
        'total', (SELECT n FROM total),
        'papers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'paper_id', m.paper_id, 'title', m.title, 'edition_id', m.edition_id,
                'series_id', m.series_id, 'series_name', m.series_name, 'year', m.year,
                'session_name', m.session_name, 'authors', m.authors,
                'institutions', m.institutions, 'institution_ids', m.institution_ids,
                'jel_codes', m.jel_codes)
                ORDER BY m.year DESC, m.edition_id, m.title)
            FROM matched m), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION get_edition_papers_compact(text, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_papers_compact(text, text, text[], text) TO anon, authenticated;

DROP FUNCTION IF EXISTS get_paper_authors_detail(text[]);

CREATE FUNCTION get_paper_authors_detail(p_paper_ids text[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT COALESCE(jsonb_object_agg(r.paper_id, r.authors_detail), '{}'::jsonb)
    FROM mv_edition_paper_rows r
    WHERE r.paper_id = ANY (p_paper_ids);
$$;

REVOKE ALL ON FUNCTION get_paper_authors_detail(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_paper_authors_detail(text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

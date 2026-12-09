-- ---------------------------------------------------------------------------
-- 0037_author_appearances_indexed — make the author page use the trigram index.
--
-- get_author_appearances scanned the whole v_paper_authors view (which recomputes
-- per-row institution string_aggs) and computed similarity() for every author
-- each call: 2 s for 6 result rows. This rewrite filters paper_author directly
-- (now trigram-indexed by 0034) before joining, so only matching authors are
-- expanded. Same columns, same order, same SECURITY DEFINER + origin guard.
--
-- Ordered column list and origin gating (site_origin_allowed) are preserved from
-- 0031 / 0033. Role exclusion mirrors v_paper_authors.
-- ---------------------------------------------------------------------------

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
    WITH hit AS (
        -- Trigram-indexed filter on the author name; role exclusion mirrors the
        -- v_paper_authors view so discussants/chairs/organisers are not listed.
        SELECT pa.paper_author_id, pa.paper_id, pa.author_name_raw,
               pa.position, pa.affiliation_raw
        FROM paper_author pa
        WHERE (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
          AND (pa.author_name_raw ILIKE '%' || trim(p_name) || '%'
               OR pa.author_name_raw % trim(p_name))
        ORDER BY pa.paper_id, pa.position
        LIMIT greatest(1, least(coalesce(p_limit, 100), 500))
    )
    SELECT
        p.paper_id, p.title, e.edition_id, se.series_id,
        se.name AS series_name,
        e.year, s.name AS session_name,
        h.author_name_raw, h.affiliation_raw,
        (
            SELECT string_agg(DISTINCT i.canonical_name, '; ')
            FROM v_approved_match am
            JOIN institution i ON i.institution_id = am.institution_id
            WHERE am.paper_author_id = h.paper_author_id
              AND am.institution_id IS NOT NULL
        ) AS institutions
    FROM hit h
    JOIN paper p ON p.paper_id = h.paper_id
    JOIN session s ON s.session_id = p.session_id
    JOIN edition e ON e.edition_id = s.edition_id
    JOIN series se ON se.series_id = e.series_id
    WHERE site_origin_allowed()
    ORDER BY e.year DESC, e.edition_id, p.title
    LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$$;
GRANT EXECUTE ON FUNCTION get_author_appearances(text, int) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

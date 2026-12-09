-- ---------------------------------------------------------------------------
-- 0042_author_appearances_indexed — apply the 0037 rewrite on the live project.
--
-- The live get_author_appearances still scanned v_paper_authors, which recomputes
-- a per-row institution string_agg for every author in the corpus on every call
-- (2 s for a handful of rows). This version filters paper_author directly through
-- the trigram index (0041-era: paper_author_name_trgm), expanding institutions
-- only for the matched rows.
--
-- Same return columns, same order, same SECURITY DEFINER. The 0033
-- site_origin_allowed() guard is intentionally OMITTED: 0033 is not applied on
-- this project and this RPC is now only reachable via service_role (all reads
-- are server-side after 0041), so origin gating is not needed here.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_author_appearances(p_name text, p_limit int DEFAULT 100)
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
        -- Index-backed filter: ILIKE substring and the pg_trgm % similarity
        -- operator both use paper_author_name_trgm (gin_trgm_ops). We avoid the
        -- similarity() FUNCTION here because it is not indexable (it forced a
        -- full scan of paper_author). Role exclusion mirrors v_paper_authors.
        SELECT pa.paper_author_id, pa.paper_id, pa.author_name_raw,
               pa.position, pa.affiliation_raw
        FROM paper_author pa
        WHERE (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
          AND (pa.author_name_raw ILIKE '%' || trim(p_name) || '%'
               OR pa.author_name_raw % trim(p_name))
    )
    SELECT
        p.paper_id, p.title, e.edition_id, se.series_id,
        se.name AS series_name,
        e.year, s.name AS session_name,
        h.author_name_raw, h.affiliation_raw,
        (
            SELECT string_agg(ordered.name, '; ')
            FROM (
                SELECT DISTINCT i.canonical_name AS name
                FROM v_approved_match am
                JOIN institution i ON i.institution_id = am.institution_id
                WHERE am.paper_author_id = h.paper_author_id
                  AND am.institution_id IS NOT NULL
                ORDER BY i.canonical_name
            ) ordered
        ) AS institutions
    FROM hit h
    JOIN paper p ON p.paper_id = h.paper_id
    JOIN session s ON s.session_id = p.session_id
    JOIN edition e ON e.edition_id = s.edition_id
    JOIN series se ON se.series_id = e.series_id
    ORDER BY e.year DESC, e.edition_id, p.title
    LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$$;

GRANT EXECUTE ON FUNCTION public.get_author_appearances(text, int) TO service_role;
REVOKE ALL ON FUNCTION public.get_author_appearances(text, int) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

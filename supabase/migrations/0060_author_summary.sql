-- ---------------------------------------------------------------------------
-- 0060_author_summary — per-author aggregates for clean, collision-aware author
-- URLs.
--
-- Author pages are occurrence-level raw-name strings (ADR-024), never merged.
-- To give each author a short readable slug (`/author/parinitha-sastry`) and to
-- append `-<short-id>` only when two raw names slugify to the same base, the site
-- needs a cached list of every author with an appearance count to break ties
-- (the most prolific keeps the clean slug). This mirrors mv_institution_summary:
-- one row per distinct author_name_raw, with appearance/paper/series counts, in
-- the same scope as get_author_appearances (non-author roles excluded).
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_author_summary;

CREATE MATERIALIZED VIEW mv_author_summary AS
SELECT
    pa.author_name_raw,
    lower(btrim(pa.author_name_raw)) AS author_key,
    count(*)::int AS appearances,
    count(DISTINCT pa.paper_id)::int AS papers,
    count(DISTINCT se.series_id)::int AS series
FROM paper_author pa
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE pa.author_name_raw IS NOT NULL
  AND btrim(pa.author_name_raw) <> ''
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
GROUP BY pa.author_name_raw;

CREATE UNIQUE INDEX mv_author_summary_pk ON mv_author_summary (author_key);
CREATE INDEX mv_author_summary_appearances ON mv_author_summary (appearances DESC);

REFRESH MATERIALIZED VIEW mv_author_summary;

REVOKE ALL ON mv_author_summary FROM anon, authenticated;

-- Read helper for the site's slug index (anon reaches it through this RPC only).
DROP FUNCTION IF EXISTS list_authors();
CREATE FUNCTION list_authors()
RETURNS TABLE (author_name_raw text, appearances int, papers int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT m.author_name_raw, m.appearances, m.papers
    FROM mv_author_summary m
    ORDER BY m.appearances DESC, m.author_name_raw;
$$;

REVOKE ALL ON FUNCTION list_authors() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_authors() TO anon, authenticated;

-- Keep the author summary fresh alongside every other analytics view.
CREATE OR REPLACE FUNCTION refresh_analytics()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_facts;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_paper_facts;
    END;
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_institutions;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_paper_institutions;
    END;
    REFRESH MATERIALIZED VIEW mv_global_jel_baseline;
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_institution_summary;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_institution_summary;
    END;
    REFRESH MATERIALIZED VIEW mv_institution_top_conferences;
    REFRESH MATERIALIZED VIEW mv_institution_jel_profile;
    REFRESH MATERIALIZED VIEW mv_conference_summary;
    REFRESH MATERIALIZED VIEW mv_conference_top_institutions;
    REFRESH MATERIALIZED VIEW mv_conference_jel_profile;
    REFRESH MATERIALIZED VIEW mv_jel_by_conference;
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_conference_openness;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_conference_openness;
    END;
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_author_summary;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_author_summary;
    END;
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_search_entities;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_search_entities;
    END;
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_edition_paper_rows;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_edition_paper_rows;
    END;
END;
$$;

REVOKE ALL ON FUNCTION refresh_analytics() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';

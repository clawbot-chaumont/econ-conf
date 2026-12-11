-- ---------------------------------------------------------------------------
-- Add mv_edition_paper_rows to the single refresh entry point. It depends on
-- mv_paper_facts / mv_paper_institutions / mv_current_paper_jel, so it is
-- refreshed after those. CONCURRENTLY (with non-concurrent fallback) so reads
-- are never blocked while it rebuilds.
-- ---------------------------------------------------------------------------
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
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_search_entities;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_search_entities;
    END;
    -- Precomputed programme rows (depends on the paper facts/indexes above).
    BEGIN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_edition_paper_rows;
    EXCEPTION WHEN others THEN
        REFRESH MATERIALIZED VIEW mv_edition_paper_rows;
    END;
END;
$$;

REVOKE ALL ON FUNCTION refresh_analytics() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';

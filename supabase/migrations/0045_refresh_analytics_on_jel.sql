-- ---------------------------------------------------------------------------
-- 0045_refresh_analytics_on_jel — keep the JEL aggregates in step with
-- paper_jel writes.
--
-- The serving aggregates are materialized views (ADR-030) refreshed only by
-- hand inside migrations. When a later migration (or an offline classify pass)
-- inserts paper_jel rows, the snapshots do not see them: mv_paper_facts keeps
-- jel_code / jel_letter / jel_level2 NULL, and everything downstream
-- (mv_conference_jel_profile, mv_global_jel_baseline, openness, top topics)
-- inherits the gap. This is exactly what happened to rfilb-2026, whose inferred
-- JEL migration inserted 49 rows without a refresh, so the 2027 conference
-- page showed "0 JEL sub-fields / No classified papers" for its 2026
-- reference profile.
--
-- Fix, in two parts:
--   1. refresh_analytics() — one idempotent entry point that refreshes every
--      dependent materialized view in topological order. Each refresh runs
--      CONCURRENTLY (non-blocking readers) where a unique index allows it, and
--      falls back to a plain refresh otherwise / if concurrent is rejected
--      (e.g. inside a transaction block). Safe to call at the end of any
--      data-writing migration or classify run.
--   2. A statement-level AFTER INSERT trigger on paper_jel that calls it, so
--      future classifications propagate to the analytics automatically instead
--      of silently going stale. The trigger swallows any refresh error so an
--      analytics hiccup can never roll back a real classification insert.
--
-- Also performs a one-off refresh so the existing rfilb-2026 gap is closed.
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
END;
$$;

REVOKE ALL ON FUNCTION refresh_analytics() FROM PUBLIC;

CREATE OR REPLACE FUNCTION trg_paper_jel_refresh_analytics()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    PERFORM refresh_analytics();
    RETURN NULL;
EXCEPTION WHEN others THEN
    -- Never let an analytics refresh failure roll back the classification.
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS paper_jel_refresh_analytics ON paper_jel;
CREATE TRIGGER paper_jel_refresh_analytics
    AFTER INSERT ON paper_jel
    FOR EACH STATEMENT
    EXECUTE FUNCTION trg_paper_jel_refresh_analytics();

-- Close the gap left by the un-refreshed rfilb-2026 JEL insert.
SELECT refresh_analytics();

NOTIFY pgrst, 'reload schema';

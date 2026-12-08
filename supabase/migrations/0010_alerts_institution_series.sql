-- ---------------------------------------------------------------------------
-- Deadline alerts: let subscribers attach an institution, and expose the
-- per-series paper counts needed to compare two institutions side by side.
-- ---------------------------------------------------------------------------

ALTER TABLE subscribers
    ADD COLUMN IF NOT EXISTS institution_id text,
    ADD COLUMN IF NOT EXISTS institution_name text;

ALTER TABLE alert_logs
    ADD COLUMN IF NOT EXISTS institution_id text;

-- Supporting indexes for cross-institution / per-series aggregation.
CREATE INDEX IF NOT EXISTS mv_paper_institutions_inst
    ON mv_paper_institutions (institution_id, paper_id);
CREATE INDEX IF NOT EXISTS mv_paper_facts_series
    ON mv_paper_facts (series_id, paper_id);

-- ---------------------------------------------------------------------------
-- RPC: paper counts for a set of institutions across a set of series.
-- Mirrors the aggregation used by mv_institution_top_conferences but unrestricted
-- by rank, so we can show a peer institution's count for the same rows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_institution_series_counts(
    p_institution_ids text[],
    p_series_ids text[]
)
RETURNS TABLE (
    institution_id text,
    series_id text,
    papers bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT pi.institution_id, f.series_id, COUNT(DISTINCT pi.paper_id) AS papers
    FROM mv_paper_institutions pi
    JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
    WHERE pi.institution_id = ANY (coalesce(p_institution_ids, '{}'))
      AND f.series_id = ANY (coalesce(p_series_ids, '{}'))
    GROUP BY pi.institution_id, f.series_id
    ORDER BY pi.institution_id, papers DESC;
$$;

GRANT EXECUTE ON FUNCTION get_institution_series_counts(text[], text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

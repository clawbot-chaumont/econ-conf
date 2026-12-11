-- ---------------------------------------------------------------------------
-- get_series_distinct_counts(p_series_id)
--
-- Distinct (unique) totals across every published edition of a series, for the
-- series hub metric strip. Replaces summing the per-edition unique counts, which
-- double-counted anything shared between editions (AEA showed 317 "countries"
-- when the true union was 88).
--
-- Same definition as mv_conference_openness per edition, applied across the
-- whole series so the series figures are the true union:
--   institutions  DISTINCT institution_id        (ROR-matched only)
--   countries     DISTINCT institution.country   (ROR-matched, country not null)
--   jel           DISTINCT jel_level2            (sub-field, classified papers)
--
-- Returns zeros for a series with no papers (COUNT -> 0).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_series_distinct_counts(p_series_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT jsonb_build_object(
        'institutions', (
            SELECT COUNT(DISTINCT pi.institution_id)
            FROM mv_paper_facts f
            JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
            JOIN institution i ON i.institution_id = pi.institution_id
            WHERE f.series_id = p_series_id AND i.ror_id IS NOT NULL
        ),
        'countries', (
            SELECT COUNT(DISTINCT i.country)
            FROM mv_paper_facts f
            JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
            JOIN institution i ON i.institution_id = pi.institution_id
            WHERE f.series_id = p_series_id AND i.ror_id IS NOT NULL
              AND i.country IS NOT NULL
        ),
        'jel', (
            SELECT COUNT(DISTINCT f.jel_level2)
            FROM mv_paper_facts f
            WHERE f.series_id = p_series_id AND f.jel_level2 IS NOT NULL
        )
    );
$$;
REVOKE ALL ON FUNCTION get_series_distinct_counts(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_series_distinct_counts(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

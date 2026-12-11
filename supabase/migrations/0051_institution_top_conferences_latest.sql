-- ---------------------------------------------------------------------------
-- 0051_institution_top_conferences_latest
--
-- mv_institution_top_conferences grouped by series_id and SUMMED the
-- institution's papers across every edition of the series (e.g. aea = 242 for
-- all AEA editions combined). The institution page's "Where <inst> economists
-- present most" chart must show one bar per conference (= its latest edition),
-- so the bar reflects only that edition's count.
--
-- Per (institution, series) we now pick the latest non-gone edition that the
-- institution actually presented in ("latest with data"), then count only that
-- edition's papers. share_of_institution keeps dividing by the institution's
-- total papers across all editions, so the bars still add up to the page KPI.
-- edition_id / year are exposed so the page can label the edition and link to
-- its programme.
--
-- get_institution_series_counts gains an optional p_edition_ids so the compare
-- institution's bars use the same edition as the primary institution's row
-- (instead of a series-wide sum). Older 2-arg callers keep working via the
-- default NULL (series-level totals).
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_institution_top_conferences;

CREATE MATERIALIZED VIEW mv_institution_top_conferences AS
SELECT institution_id, series_id, edition_id, year, papers, share_of_institution FROM (
    SELECT
        pi.institution_id, f.series_id, f.edition_id, e2.year,
        COUNT(DISTINCT pi.paper_id) AS papers,
        ROUND(COUNT(DISTINCT pi.paper_id)::numeric /
              NULLIF(SUM(COUNT(DISTINCT pi.paper_id)) OVER (PARTITION BY pi.institution_id), 0), 6)
            AS share_of_institution,
        ROW_NUMBER() OVER (PARTITION BY pi.institution_id
                           ORDER BY COUNT(DISTINCT pi.paper_id) DESC, f.series_id) AS rank
    FROM (
        -- One (institution, series) -> latest edition with >= 1 institution paper.
        SELECT DISTINCT ON (pi.institution_id, f.series_id)
               pi.institution_id, f.series_id, f.edition_id
        FROM mv_paper_institutions pi
        JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
        JOIN edition e ON e.edition_id = f.edition_id
        JOIN institution i ON i.institution_id = pi.institution_id
        WHERE i.ror_id IS NOT NULL
          AND e.status <> 'gone'
        ORDER BY pi.institution_id, f.series_id,
                 e.year DESC NULLS LAST,
                 e.start_date DESC NULLS LAST,
                 e.edition_id DESC
    ) latest
    JOIN mv_paper_institutions pi ON pi.institution_id = latest.institution_id
    JOIN mv_paper_facts f
      ON f.paper_id = pi.paper_id
     AND f.edition_id = latest.edition_id
     AND f.series_id = latest.series_id
    JOIN edition e2 ON e2.edition_id = latest.edition_id
    GROUP BY pi.institution_id, f.series_id, f.edition_id, e2.year
) ranked WHERE rank <= 10;

CREATE UNIQUE INDEX mv_institution_top_conferences_pk
    ON mv_institution_top_conferences (institution_id, series_id);

REFRESH MATERIALIZED VIEW mv_institution_top_conferences;

-- ---------------------------------------------------------------------------
-- get_institution_page (supersedes 0039; top_conferences now carry
-- edition_id / year from the rebuilt matview).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_institution_page(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    iid text;
BEGIN
    SELECT institution_id INTO iid FROM institution
    WHERE institution_id = p_id OR ror_id = p_id LIMIT 1;
    IF iid IS NULL THEN RETURN NULL; END IF;

    RETURN jsonb_build_object(
        'institution', (SELECT to_jsonb(s) FROM mv_institution_summary s
                        WHERE s.institution_id = iid),
        'aliases', COALESCE((
            SELECT jsonb_agg(v.alias ORDER BY v.alias)
            FROM v_institution_aliases v WHERE v.institution_id = iid), '[]'::jsonb),
        'top_conferences', COALESCE((
            SELECT jsonb_agg(to_jsonb(t) ORDER BY t.papers DESC)
            FROM mv_institution_top_conferences t
            WHERE t.institution_id = iid), '[]'::jsonb),
        'jel_profile', COALESCE((
            SELECT jsonb_agg(to_jsonb(j) ORDER BY j.papers DESC)
            FROM mv_institution_jel_profile j
            WHERE j.institution_id = iid), '[]'::jsonb)
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_institution_page(text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_institution_page_parallel — unchanged bundle shape; re-declared so it
-- resolves against the rebuilt matview.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_institution_page_parallel(
    p_id text,
    p_jel_codes text[] DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_q text DEFAULT NULL,
    p_offset integer DEFAULT 0,
    p_limit integer DEFAULT 40
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'page', get_institution_page(p_id),
        'papers', coalesce(
            (
                SELECT jsonb_agg(to_jsonb(p))
                FROM search_papers(
                    p_q        => p_q,
                    p_series_id => p_series_id,
                    p_jel_codes => p_jel_codes,
                    p_institution_id => p_id,
                    p_limit    => p_limit,
                    p_offset   => p_offset
                ) p
            ),
            '[]'::jsonb
        ),
        'series', coalesce(
            (
                SELECT jsonb_agg(to_jsonb(s))
                FROM get_institution_series_counts(
                    ARRAY[p_id],
                    (SELECT array_agg(DISTINCT f.series_id)
                       FROM mv_paper_institutions pi
                       JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
                      WHERE pi.institution_id = p_id)
                ) s
            ),
            '[]'::jsonb
        )
    );
$$;

-- ---------------------------------------------------------------------------
-- get_institution_series_counts — add optional p_edition_ids. When supplied,
-- counts are restricted to those edition ids (latest-edition compare bars).
-- The old 2-arg signature is kept (defaults) so existing callers are unchanged.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS get_institution_series_counts(text[], text[]);

CREATE OR REPLACE FUNCTION get_institution_series_counts(
    p_institution_ids text[],
    p_series_ids text[],
    p_edition_ids text[] DEFAULT NULL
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
      AND (p_edition_ids IS NULL OR f.edition_id = ANY (p_edition_ids))
    GROUP BY pi.institution_id, f.series_id
    ORDER BY pi.institution_id, papers DESC;
$$;

GRANT EXECUTE ON FUNCTION get_institution_series_counts(text[], text[], text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

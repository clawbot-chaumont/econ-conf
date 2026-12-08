-- ---------------------------------------------------------------------------
-- 0019_home_deadlines_order — order upcoming calls first (soonest date
-- first), then the most recently closed calls (nearest past first). Also add
-- `total_count` so the landing page can show "View all N upcoming deadlines".
--
-- Previously the nearest-past branch sorted by absolute distance, which put
-- the most recently closed calls at the top when every CFP in the corpus had
-- already passed.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS get_home_deadlines(int);
CREATE FUNCTION get_home_deadlines(p_limit int DEFAULT 20)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    start_date date,
    end_date date,
    cfp_deadline date,
    cfp_status text,
    cfp_verified_at date,
    days_until_cfp int,
    papers bigint,
    institutions bigint,
    top_jels text[],
    total_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH candidates AS (
        SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year,
               e.city, e.country,
               e.start_date::date AS start_date, e.end_date::date AS end_date,
               e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
               (e.cfp_deadline - CURRENT_DATE)::int AS days_until_cfp,
               COALESCE(cs.papers, 0) AS papers,
               COALESCE(cs.institutions, 0) AS institutions,
               COALESCE((
                   SELECT array_agg(j.jel_level2 ORDER BY j.papers DESC)
                   FROM (SELECT jel_level2, papers FROM mv_conference_jel_profile
                         WHERE edition_id = e.edition_id AND jel_level2 IS NOT NULL
                         ORDER BY papers DESC LIMIT 2) j), '{}'::text[]) AS top_jels
        FROM edition e
        JOIN series se ON se.series_id = e.series_id
        LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
        WHERE e.status <> 'gone' AND e.cfp_deadline IS NOT NULL
    )
    SELECT c.*, count(*) OVER () AS total_count
    FROM candidates c
    ORDER BY (c.cfp_deadline >= CURRENT_DATE) DESC,
             CASE WHEN c.cfp_deadline >= CURRENT_DATE THEN c.cfp_deadline END ASC NULLS LAST,
             c.cfp_deadline DESC
    LIMIT greatest(1, least(coalesce(p_limit, 20), 200));
$$;
GRANT EXECUTE ON FUNCTION get_home_deadlines(int) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';

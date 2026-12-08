-- ---------------------------------------------------------------------------
-- 0028_home_deadlines_last_edition — the home deadline board lists the *live*
-- call for a series, but visitors need to size each opportunity from the most
-- recent edition that actually published a programme. This adds, per row:
--
--   last_edition_id, last_year  — latest edition with papers > 0
--   papers, institutions        — that last edition's programme size
--   top_jels                    — that last edition's top JEL sub-fields
--
-- It also fixes series whose stored name carried the edition year
-- (e.g. "Society for Financial Studies Cavalcade North America 2026"), which
-- mixed the year into the conference name.
-- ---------------------------------------------------------------------------

UPDATE series
SET name = regexp_replace(name, '\s+20\d\d\s*$', '', 'g')
WHERE name ~ '\s20\d\d\s*$';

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
    last_edition_id text,
    last_year int,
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
               (e.cfp_deadline - CURRENT_DATE)::int AS days_until_cfp
        FROM edition e
        JOIN series se ON se.series_id = e.series_id
        WHERE e.status <> 'gone' AND e.cfp_deadline IS NOT NULL
    ),
    last_edition AS (
        SELECT DISTINCT ON (c.series_id)
               c.series_id, le.edition_id AS last_edition_id, le.year AS last_year
        FROM candidates c
        JOIN edition le ON le.series_id = c.series_id AND le.status <> 'gone'
        JOIN mv_conference_summary cs
          ON cs.edition_id = le.edition_id AND cs.papers > 0
        ORDER BY c.series_id, le.year DESC
    )
    SELECT c.edition_id, c.series_id, c.name, c.short_name, c.year,
           c.city, c.country, c.start_date, c.end_date,
           c.cfp_deadline, c.cfp_status, c.cfp_verified_at, c.days_until_cfp,
           COALESCE(pc.papers, 0) AS papers,
           COALESCE(pc.institutions, 0) AS institutions,
           COALESCE(j.top_jels, '{}'::text[]) AS top_jels,
           le.last_edition_id, le.last_year,
           count(*) OVER () AS total_count
    FROM candidates c
    LEFT JOIN last_edition le ON le.series_id = c.series_id
    LEFT JOIN mv_conference_summary pc ON pc.edition_id = le.last_edition_id
    LEFT JOIN LATERAL (
        SELECT array_agg(jp.jel_level2 ORDER BY jp.papers DESC) AS top_jels
        FROM (SELECT jel_level2, papers FROM mv_conference_jel_profile
              WHERE edition_id = le.last_edition_id AND jel_level2 IS NOT NULL
              ORDER BY papers DESC LIMIT 2) jp
    ) j ON true
    ORDER BY (c.cfp_deadline >= CURRENT_DATE) DESC,
             CASE WHEN c.cfp_deadline >= CURRENT_DATE THEN c.cfp_deadline END ASC NULLS LAST,
             c.cfp_deadline DESC
    LIMIT greatest(1, least(coalesce(p_limit, 20), 200));
$$;
GRANT EXECUTE ON FUNCTION get_home_deadlines(int) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';

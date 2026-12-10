-- ---------------------------------------------------------------------------
-- 0044_programmatic_seo — data for the pSEO hubs (Tier 1 deadlines, Tier 2
-- series hubs, and the /conferences JEL filter).
--
--   get_deadlines(p_jel, p_include_closed, p_limit)
--     Live/closed CFPs, optionally restricted to a JEL code. A series matches a
--     JEL code when that code appears in the *last programme edition's* JEL
--     profile (the programme that carries its research identity), so deadline
--     rows and their "field" agree with the JEL/institution pages.
--
--   get_series_hub(p_series_id)
--     One round-trip payload for the evergreen series hub: the series, every
--     live edition with size + location + CFP, the per-edition top JEL codes
--     (for the rising-topic trend) and the top presenting institutions across
--     all editions.
--
--   get_conferences_by_jel(p_code)
--     Series whose top-3 JEL codes (across recent programmes) include p_code,
--     with the best edition to link to — powers /conferences?jel=<code>.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- get_deadlines
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS get_deadlines(text, boolean, int);
CREATE FUNCTION get_deadlines(
    p_jel text DEFAULT NULL,
    p_include_closed boolean DEFAULT false,
    p_limit int DEFAULT 200
)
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
    WITH code AS (SELECT NULLIF(upper(trim(coalesce(p_jel, ''))), '') AS v),
    candidates AS (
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
    ),
    -- JEL membership: a series' last programme carries its field identity.
    jel_match AS (
        SELECT le.series_id
        FROM last_edition le
        JOIN mv_conference_jel_profile jp ON jp.edition_id = le.last_edition_id
        CROSS JOIN code c
        WHERE c.v IS NOT NULL
          AND jp.jel_level2 IS NOT NULL
          AND (
              (length(c.v) = 1 AND left(jp.jel_level2, 1) = c.v)
           OR (length(c.v) >= 2 AND left(jp.jel_level2, 2) = left(c.v, 2))
          )
        GROUP BY le.series_id
    ),
    scoped AS (
        SELECT c.*
        FROM candidates c
        CROSS JOIN code k
        WHERE
          -- JEL filter applied only when a code is supplied.
          (k.v IS NULL OR c.series_id IN (SELECT series_id FROM jel_match))
          -- closed calls only when explicitly requested.
          AND (coalesce(p_include_closed, false) OR (c.cfp_deadline >= CURRENT_DATE))
    )
    SELECT s.edition_id, s.series_id, s.name, s.short_name, s.year,
           s.city, s.country, s.start_date, s.end_date,
           s.cfp_deadline, s.cfp_status, s.cfp_verified_at, s.days_until_cfp,
           COALESCE(pc.papers, 0) AS papers,
           COALESCE(pc.institutions, 0) AS institutions,
           COALESCE(j.top_jels, '{}'::text[]) AS top_jels,
           le.last_edition_id, le.last_year,
           count(*) OVER () AS total_count
    FROM scoped s
    LEFT JOIN last_edition le ON le.series_id = s.series_id
    LEFT JOIN mv_conference_summary pc ON pc.edition_id = le.last_edition_id
    LEFT JOIN LATERAL (
        SELECT array_agg(jp.jel_level2 ORDER BY jp.papers DESC) AS top_jels
        FROM (SELECT jel_level2, papers FROM mv_conference_jel_profile
              WHERE edition_id = le.last_edition_id AND jel_level2 IS NOT NULL
              ORDER BY papers DESC LIMIT 3) jp
    ) j ON true
    ORDER BY (s.cfp_deadline >= CURRENT_DATE) DESC,
             CASE WHEN s.cfp_deadline >= CURRENT_DATE THEN s.cfp_deadline END ASC NULLS LAST,
             s.cfp_deadline DESC
    LIMIT greatest(1, least(coalesce(p_limit, 200), 500));
$$;
GRANT EXECUTE ON FUNCTION get_deadlines(text, boolean, int) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_series_hub
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS get_series_hub(text);
CREATE FUNCTION get_series_hub(p_series_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT jsonb_build_object(
        'series', (
            SELECT jsonb_build_object('series_id', se.series_id, 'name', se.name,
                                      'short_name', se.short_name)
            FROM series se WHERE se.series_id = p_series_id
        ),
        'editions', COALESCE((
            SELECT jsonb_agg(x ORDER BY x.year DESC)
            FROM (
                SELECT e.edition_id, e.year, e.status, e.city, e.country,
                       e.start_date::date AS start_date, e.end_date::date AS end_date,
                       e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
                       (e.cfp_deadline - CURRENT_DATE)::int AS days_until_cfp,
                       e.host_institution, e.website_url, e.program_url,
                       COALESCE(cs.papers, 0) AS papers,
                       COALESCE(cs.institutions, 0) AS institutions,
                       COALESCE((
                           SELECT array_agg(jp.jel_level2 ORDER BY jp.papers DESC)
                           FROM (SELECT jel_level2, papers FROM mv_conference_jel_profile
                                 WHERE edition_id = e.edition_id AND jel_level2 IS NOT NULL
                                 ORDER BY papers DESC LIMIT 3) jp
                       ), '{}'::text[]) AS top_jels
                FROM edition e
                LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
                WHERE e.series_id = p_series_id AND e.status <> 'gone'
            ) x
        ), '[]'::jsonb),
        'top_institutions', COALESCE((
            SELECT jsonb_agg(y ORDER BY y.papers DESC)
            FROM (
                SELECT t.institution_id, t.canonical_name, sum(t.papers) AS papers
                FROM mv_conference_top_institutions t
                JOIN edition e ON e.edition_id = t.edition_id
                WHERE e.series_id = p_series_id AND e.status <> 'gone'
                GROUP BY t.institution_id, t.canonical_name
                ORDER BY papers DESC
                LIMIT 10
            ) y
        ), '[]'::jsonb)
    );
$$;
GRANT EXECUTE ON FUNCTION get_series_hub(text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_conferences_by_jel  (for /conferences?jel=<code>)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS get_conferences_by_jel(text, int);
CREATE FUNCTION get_conferences_by_jel(p_code text, p_limit int DEFAULT 400)
RETURNS TABLE (
    series_id text,
    name text,
    short_name text,
    edition_id text,
    year int,
    city text,
    country text,
    cfp_deadline date,
    cfp_status text,
    cfp_verified_at date,
    papers bigint,
    program_papers bigint,
    share numeric
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH code AS (SELECT upper(trim(p_code)) AS v),
    -- Per-edition papers + share for the code, via the materialised share view.
    matched AS (
        SELECT b.edition_id, b.papers, b.share_of_conference AS share
        FROM mv_jel_by_conference b, code c
        WHERE c.v IS NOT NULL
          AND b.jel_level2 IS NOT NULL
          AND ((length(c.v) = 1 AND left(b.jel_level2, 1) = c.v)
            OR (length(c.v) >= 2 AND left(b.jel_level2, 2) = left(c.v, 2)))
    ),
    -- Best edition per series (most papers in the code, then newest).
    best AS (
        SELECT DISTINCT ON (e.series_id)
               e.series_id, e.edition_id, e.year, e.city, e.country,
               e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
               m.papers, m.share
        FROM matched m
        JOIN edition e ON e.edition_id = m.edition_id AND e.status <> 'gone'
        ORDER BY e.series_id, m.papers DESC, e.year DESC
    )
    SELECT b.series_id, se.name, se.short_name, b.edition_id, b.year,
           b.city, b.country, b.cfp_deadline, b.cfp_status, b.cfp_verified_at,
           b.papers,
           COALESCE(cs.papers, 0) AS program_papers,
           b.share
    FROM best b
    JOIN series se ON se.series_id = b.series_id
    LEFT JOIN mv_conference_summary cs ON cs.edition_id = b.edition_id
    ORDER BY b.papers DESC, se.name
    LIMIT greatest(1, least(coalesce(p_limit, 400), 1000));
$$;
GRANT EXECUTE ON FUNCTION get_conferences_by_jel(text, int) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

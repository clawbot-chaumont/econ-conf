-- ---------------------------------------------------------------------------
-- 0050_jel_conferences_latest_edition
--
-- get_jel_conferences returned one row per *edition*, so a JEL ranking could
-- list several editions of the same conference series (e.g. aea-2023..aea-2027,
-- isf-2025 + isf-2026) and rank them by paper count — which even put an older
-- edition above a newer one (isf-2025 193 papers > isf-2026 162).
--
-- The ranking charts must show one entry per conference series (= its latest
-- edition that has data for this code). "Latest" = most recent non-gone edition
-- that matched the code; editions without matches are never eligible, so an
-- upcoming edition with no programme data (e.g. isf-2027 discovered, 0 papers)
-- never blanks out a series. `matched` only contains editions with >= 1 paper,
-- so DISTINCT ON the newest of those already implements "latest with data".
--
-- Columns are unchanged so JelConferenceRow and the JSON-LD to / ?conference=
-- links keep working; only the row set (one per series) changes.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_jel_conferences(p_code text, p_limit int DEFAULT 15)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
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
    matched AS (
        SELECT f.edition_id, count(DISTINCT f.paper_id) AS papers
        FROM mv_paper_facts f, code c
        WHERE f.jel_code IS NOT NULL
          AND ((length(c.v) = 1 AND f.jel_letter = c.v)
            OR (length(c.v) = 2 AND f.jel_level2 = c.v)
            OR (length(c.v) >= 3 AND f.jel_code = c.v))
        GROUP BY f.edition_id
    )
    SELECT DISTINCT ON (e.series_id)
           e.edition_id, e.series_id, se.name, se.short_name, e.year,
           e.city, e.country, e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
           m.papers,
           COALESCE(cs.papers, 0) AS program_papers,
           ROUND(m.papers::numeric / NULLIF(cs.papers, 0), 4) AS share
    FROM matched m
    JOIN edition e ON e.edition_id = m.edition_id
    JOIN series se ON se.series_id = e.series_id
    LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
    WHERE e.status <> 'gone'
      AND m.papers > 0
    ORDER BY e.series_id,
             e.year DESC NULLS LAST,
             e.start_date DESC NULLS LAST,
             e.edition_id DESC
    LIMIT greatest(1, least(coalesce(p_limit, 15), 100));
$$;
GRANT EXECUTE ON FUNCTION get_jel_conferences(text, int) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

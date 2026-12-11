-- ---------------------------------------------------------------------------
-- 0056_institution_countries — complete country list for the /institutions
-- filter dropdown.
--
-- The page previously showed only the 100 institutions with the most papers,
-- so filtering by country there would miss the long tail (e.g. the US has 723
-- institutions but only a fraction appear in that top-100 list). This RPC
-- aggregates every distinct country across the full institution summary, with
-- institution and paper counts, so the dropdown lists all ~100 countries and
-- each country can show every one of its institutions.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS get_institution_countries();
CREATE FUNCTION get_institution_countries()
RETURNS TABLE (country text, institutions bigint, papers bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.country, count(*)::bigint AS institutions, coalesce(sum(s.papers), 0)::bigint AS papers
    FROM mv_institution_summary s
    WHERE s.country IS NOT NULL AND s.country <> ''
    GROUP BY s.country
    ORDER BY s.country;
$$;

REVOKE ALL ON FUNCTION get_institution_countries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_institution_countries() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 0025_jel_institutions — top institutions for a JEL code (level 1/2/3),
-- mirroring get_jel_conferences. Lets the JEL page show "Institutions ranked
-- by {code}" beside the conferences ranking.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_jel_institutions(p_code text, p_limit int DEFAULT 15)
RETURNS TABLE (
    institution_id text,
    canonical_name text,
    country text,
    papers bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH code AS (SELECT upper(trim(p_code)) AS v),
    matched AS (
        SELECT DISTINCT f.paper_id
        FROM mv_paper_facts f, code c
        WHERE f.jel_code IS NOT NULL
          AND ((length(c.v) = 1 AND f.jel_letter = c.v)
            OR (length(c.v) = 2 AND f.jel_level2 = c.v)
            OR (length(c.v) >= 3 AND f.jel_code = c.v))
    ),
    by_inst AS (
        SELECT mi.institution_id, count(DISTINCT mi.paper_id) AS papers
        FROM mv_paper_institutions mi
        JOIN matched m ON m.paper_id = mi.paper_id
        GROUP BY mi.institution_id
    )
    SELECT i.institution_id, i.canonical_name, i.country, b.papers
    FROM by_inst b
    JOIN institution i ON i.institution_id = b.institution_id
    WHERE i.ror_id IS NOT NULL
    ORDER BY b.papers DESC, i.canonical_name
    LIMIT greatest(1, least(coalesce(p_limit, 15), 100));
$$;
GRANT EXECUTE ON FUNCTION get_jel_institutions(text, int) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';

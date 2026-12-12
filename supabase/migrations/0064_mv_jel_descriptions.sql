-- 0064_mv_jel_descriptions — precompute the tiny code→description taxonomy.
--
-- get_jel_descriptions() ran `GROUP BY code, max(code_description)` over the
-- ~19k-row v_current_paper_jel (a view with a correlated anti-join on paper_jel)
-- on every call — ~1.9s, which saturates the pool under build/SSG concurrency
-- and makes JEL/edition pages slow on cold cache. The distinct code→description
-- set is tiny (~679 rows) and effectively static, so materialise it once.

DROP MATERIALIZED VIEW IF EXISTS mv_jel_descriptions;
CREATE MATERIALIZED VIEW mv_jel_descriptions AS
SELECT code, max(code_description) AS description
FROM mv_current_paper_jel
WHERE code IS NOT NULL
GROUP BY code;

CREATE UNIQUE INDEX mv_jel_descriptions_pk ON mv_jel_descriptions (code);

GRANT SELECT ON mv_jel_descriptions TO anon, authenticated;

-- Repoint the read helper at the precomputed matview (same signature/grants).
CREATE OR REPLACE FUNCTION get_jel_descriptions()
RETURNS TABLE(code text, description text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT code, description
    FROM mv_jel_descriptions
    ORDER BY code;
$$;
REVOKE ALL ON FUNCTION get_jel_descriptions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_jel_descriptions() TO anon, authenticated;

-- Keep it fresh with the rest of the analytics views (after mv_current_paper_jel).
CREATE OR REPLACE FUNCTION refresh_analytics()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_facts; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_paper_facts; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_paper_institutions; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_paper_institutions; END;
    REFRESH MATERIALIZED VIEW mv_global_jel_baseline;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_institution_summary; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_institution_summary; END;
    REFRESH MATERIALIZED VIEW mv_institution_top_conferences;
    REFRESH MATERIALIZED VIEW mv_institution_jel_profile;
    REFRESH MATERIALIZED VIEW mv_conference_summary;
    REFRESH MATERIALIZED VIEW mv_conference_top_institutions;
    REFRESH MATERIALIZED VIEW mv_conference_jel_profile;
    REFRESH MATERIALIZED VIEW mv_jel_by_conference;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_conference_openness; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_conference_openness; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_author_summary; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_author_summary; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_search_entities; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_search_entities; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_edition_paper_rows; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_edition_paper_rows; END;
    BEGIN REFRESH MATERIALIZED VIEW CONCURRENTLY mv_jel_descriptions; EXCEPTION WHEN others THEN REFRESH MATERIALIZED VIEW mv_jel_descriptions; END;
END;
$$;
REVOKE ALL ON FUNCTION refresh_analytics() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';

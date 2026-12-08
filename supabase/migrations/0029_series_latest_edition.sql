-- ---------------------------------------------------------------------------
-- 0029_series_latest_edition — one lookup for every "conference → programme"
-- link. Returns, per series, the latest edition that has a published programme
-- (falling back to the most recent edition when none does), used by the
-- conference index, institution breakdowns, JEL rankings and deadline board.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION series_latest_edition()
RETURNS TABLE (
    series_id text,
    edition_id text,
    year int,
    papers bigint,
    institutions bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT DISTINCT ON (e.series_id)
           e.series_id, e.edition_id, e.year,
           COALESCE(cs.papers, 0) AS papers,
           COALESCE(cs.institutions, 0) AS institutions
    FROM edition e
    LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
    WHERE e.status <> 'gone'
    ORDER BY e.series_id,
             COALESCE(cs.papers, 0) > 0 DESC,
             e.year DESC;
$$;
REVOKE ALL ON FUNCTION series_latest_edition() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION series_latest_edition() TO anon, authenticated;
NOTIFY pgrst, 'reload schema';

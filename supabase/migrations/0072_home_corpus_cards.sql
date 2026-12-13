-- ---------------------------------------------------------------------------
-- 0072_home_corpus_cards — home page "Latest from the corpus".
--
-- The home page used to read up to 60 editions (plus their summaries, all
-- top-institution rows and a batched country lookup) on every ISR refresh, then
-- discard everything after the first three cards whose programme had >= 5
-- papers. This RPC does that selection in SQL: pick the most recent editions
-- that actually carry a programme (papers >= 5), and return just the cards'
-- top institutions (with country) as a nested JSON array.
--
-- One round-trip, bounded row count, no per-page JS filtering.
--
-- Access: SECURITY DEFINER, EXECUTE granted to service_role ONLY (the web app
-- reads with the service-role client). This removes all `anon` reachability, so
-- no per-request origin gate is needed — and it avoids a dependency on
-- `site_origin_allowed()` (migration 0033), which is not present in every
-- deployed database.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_home_corpus_cards(p_limit int DEFAULT 3)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    start_date date,
    papers bigint,
    institutions bigint,
    top_institutions jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH picked AS (
        SELECT e.edition_id, e.series_id, e.year, e.city, e.country, e.start_date,
               cs.papers, cs.institutions
        FROM edition e
        JOIN mv_conference_summary cs
          ON cs.edition_id = e.edition_id AND cs.papers >= 5
        WHERE e.start_date IS NOT NULL
          AND e.status <> 'gone'
        ORDER BY e.start_date DESC
        LIMIT greatest(1, least(coalesce(p_limit, 3), 12))
    )
    SELECT p.edition_id, p.series_id, se.name, se.short_name, p.year,
           p.city, p.country, p.start_date::date,
           p.papers, p.institutions,
           COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                          'institution_id', t.institution_id,
                          'canonical_name', t.canonical_name,
                          'country', i.country,
                          'papers', t.papers,
                          'share', t.share)
                      ORDER BY t.papers DESC)
               FROM (
                   SELECT ti.institution_id, ti.canonical_name,
                          ti.papers, ti.share
                   FROM mv_conference_top_institutions ti
                   WHERE ti.edition_id = p.edition_id
                   ORDER BY ti.papers DESC
                   LIMIT 4
               ) t
               -- country comes from mv_institution_summary, which always exists,
               -- not from the top-institutions aggregate (its `country` column is
               -- only present after migration 0046).
               LEFT JOIN mv_institution_summary i ON i.institution_id = t.institution_id
           ), '[]'::jsonb) AS top_institutions
    FROM picked p
    JOIN series se ON se.series_id = p.series_id
    ORDER BY p.start_date DESC;
$$;
REVOKE ALL ON FUNCTION get_home_corpus_cards(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION get_home_corpus_cards(int) TO service_role;
NOTIFY pgrst, 'reload schema';

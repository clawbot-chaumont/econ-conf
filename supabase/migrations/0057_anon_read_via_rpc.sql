-- ---------------------------------------------------------------------------
-- 0057_anon_read_via_rpc — expose the read path to the anon key again.
--
-- The serving project was reset to Supabase's default privileges (only
-- postgres and service_role hold table access). Every read helper the website
-- calls directly (the get_*/search_*/similar_* RPCs) was therefore returning
-- 42501 "permission denied for table ..." to the anon key. The website reads
-- only through those helpers, never the base tables.
--
-- Fix: make each read helper SECURITY DEFINER so it runs with the privileges of
-- its owner, and grant EXECUTE to anon/authenticated. Base table and
-- materialized-view privileges stay unchanged, so the raw tables are still not
-- exposed.
--
-- Helper bodies already pin `search_path`, so re-creating them with
-- `CREATE OR REPLACE` (which preserves the body) only flips ownership semantics.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    fn record;
    functions text[] := ARRAY[
        'get_author_appearances', 'get_conference_edition', 'get_conference_page',
        'get_conference_wrapped', 'get_conferences_by_jel', 'get_deadlines',
        'get_edition_paper_facets', 'get_edition_papers',
        'get_edition_papers_compact', 'get_home_deadlines',
        'get_institution_countries', 'get_institution_page',
        'get_institution_page_parallel', 'get_institution_paper_facets',
        'get_institution_series_counts', 'get_jel_conferences',
        'get_jel_descriptions', 'get_jel_institutions', 'get_jel_page',
        'get_jel_paper_facets', 'get_jel_subcodes', 'get_paper_authors_detail',
        'get_series_distinct_counts', 'get_series_hub', 'search_entities',
        'search_institutions', 'search_papers', 'series_latest_edition',
        'similar_conferences'
    ];
BEGIN
    FOR fn IN
        SELECT p.oid::regprocedure AS signature
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ANY (functions)
    LOOP
        EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', fn.signature);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', fn.signature);
    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';

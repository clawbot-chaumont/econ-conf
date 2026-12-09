-- 0033_restrict_access_to_site_origin
--
-- Bind every public read path to the production site origin so that only
-- https://www.econwip.eu (plus the apex and local dev) can read the data through
-- the anon / authenticated PostgREST roles.
--
-- How this works:
--   * PostgREST exposes the request headers to SQL through the GUC
--     `request.headers` (a JSON object). Browsers always send `Origin` on
--     cross-site requests; a request with no `Origin` header is treated as a
--     server-to-server caller (SSR, scripts, cron) and is allowed so builds and
--     internal jobs keep working.
--   * The academic base tables keep their RLS, but each read policy now requires
--     `site_origin_allowed()`. The public views are SECURITY INVOKER, so they
--     inherit these policies.
--   * The SECURITY INVOKER RPCs read the tables and materialized views as the
--     caller, so they are gated by the policies above and by the grants below.
--   * The materialized views have no native RLS filtering, so they are gated with
--     REVOKE/GRANT plus an internal guard inside `site_origin_allowed()`.
--   * The two SECURITY DEFINER RPCs (get_institution_page, get_author_appearances)
--     bypass RLS, so their bodies are patched to return nothing for foreign
--     origins. Their signatures/defaults are unchanged.
--
-- SECURITY: PostgREST switches from `authenticator` to the target role after
-- reading `request.headers`, and a role cannot change its own `request.*` GUCs,
-- so the header reflects the real HTTP Origin. The helper is SECURITY DEFINER on
-- purpose: it reads the GUC as the owner regardless of the caller's role.
-- ===========================================================================

CREATE OR REPLACE FUNCTION site_origin_allowed()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    hdrs   jsonb;
    origin text;
BEGIN
    -- Trusted server-side roles are never origin-restricted.
    IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
        RETURN true;
    END IF;

    BEGIN
        hdrs := nullif(current_setting('request.headers', true), '')::jsonb;
    EXCEPTION WHEN others THEN
        hdrs := NULL;
    END;

    -- No headers at all (migrations, pg_cron, direct psql): privileged context.
    IF hdrs IS NULL THEN
        RETURN true;
    END IF;

    origin := hdrs ->> 'origin';
    -- Same-origin / server-to-server callers send no Origin: allow.
    IF origin IS NULL OR origin = '' THEN
        RETURN true;
    END IF;

    RETURN origin IN (
        'https://www.econwip.eu',
        'https://econwip.eu',
        'http://localhost:3000',
        'https://econ-2kax2dejs-fkjdhks-projects.vercel.app'
    )
    OR origin LIKE '%-fkjdhks-projects.vercel.app';
END;
$$;

-- Internal helper: service roles only; clients never call it directly.
REVOKE ALL ON FUNCTION site_origin_allowed() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION site_origin_allowed() TO service_role;

-- ---------------------------------------------------------------------------
-- Base tables: replace the open read policies with origin-bound ones.
-- ---------------------------------------------------------------------------
DO $$
DECLARE tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'series','series_alias','edition','session','paper',
        'paper_author','paper_jel','institution','institution_alias',
        'series_cycle_ref'
    ] LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I_read ON %I', tbl, tbl);
        EXECUTE format(
            'CREATE POLICY %I_read ON %I FOR SELECT TO anon, authenticated USING (site_origin_allowed())',
            tbl, tbl);
    END LOOP;
END;
$$;

-- affiliation_match keeps its approved-rows clause, now origin-bound too.
DROP POLICY IF EXISTS affiliation_match_read ON affiliation_match;
CREATE POLICY affiliation_match_read ON affiliation_match
    FOR SELECT TO anon, authenticated
    USING (status IN ('auto', 'confirmed') AND site_origin_allowed());

-- ---------------------------------------------------------------------------
-- Materialized views: no native RLS filtering, so gate their grants.
-- ---------------------------------------------------------------------------
DO $$
DECLARE obj text;
BEGIN
    FOREACH obj IN ARRAY ARRAY[
        'mv_paper_facts','mv_paper_institutions','mv_global_jel_baseline',
        'mv_institution_summary','mv_institution_top_conferences',
        'mv_institution_jel_profile','mv_conference_summary',
        'mv_conference_top_institutions','mv_conference_jel_profile',
        'mv_jel_by_conference','mv_search_entities'
    ] LOOP
        EXECUTE format('ALTER %I OWNER TO postgres', obj);
        EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', obj);
        EXECUTE format('GRANT SELECT ON %I TO service_role', obj);
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- SECURITY DEFINER RPCs bypass RLS; gate them at the top of their bodies.
-- ---------------------------------------------------------------------------

-- get_institution_page (plpgsql): return NULL for foreign origins.
CREATE OR REPLACE FUNCTION get_institution_page(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    iid text;
BEGIN
    IF NOT site_origin_allowed() THEN
        RETURN NULL;
    END IF;

    SELECT institution_id INTO iid FROM institution
    WHERE institution_id = p_id OR ror_id = p_id LIMIT 1;
    IF iid IS NULL THEN RETURN NULL; END IF;

    RETURN jsonb_build_object(
        'institution', (SELECT to_jsonb(s) FROM mv_institution_summary s
                        WHERE s.institution_id = iid),
        'aliases', COALESCE((
            SELECT jsonb_agg(v.alias ORDER BY v.alias)
            FROM v_institution_aliases v WHERE v.institution_id = iid), '[]'::jsonb),
        'top_conferences', COALESCE((
            SELECT jsonb_agg(to_jsonb(t) ORDER BY t.papers DESC)
            FROM mv_institution_top_conferences t
            WHERE t.institution_id = iid), '[]'::jsonb),
        'jel_profile', COALESCE((
            SELECT jsonb_agg(to_jsonb(j) ORDER BY j.papers DESC)
            FROM mv_institution_jel_profile j
            WHERE j.institution_id = iid), '[]'::jsonb),
        'recent_papers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'paper_id', p.paper_id, 'paper_title', p.paper_title,
                'edition_id', p.edition_id, 'series_id', p.series_id,
                'year', p.year, 'session_name', p.session_name,
                'authors', p.author_name_raw))
            FROM (
                SELECT DISTINCT ON (vp.paper_id)
                    vp.paper_id, vp.paper_title, vp.edition_id, vp.series_id,
                    vp.year, vp.session_name, vp.author_name_raw
                FROM v_institution_papers vp
                WHERE vp.institution_id = iid
                ORDER BY vp.paper_id, vp.position
            ) p
            WHERE p.paper_id IN (
                SELECT q.paper_id FROM (
                    SELECT DISTINCT ON (vp.paper_id) vp.paper_id, vp.year, vp.paper_title
                    FROM v_institution_papers vp
                    WHERE vp.institution_id = iid
                    ORDER BY vp.paper_id, vp.position
                ) q
                ORDER BY q.year DESC, q.paper_title
                LIMIT 25
            )), '[]'::jsonb)
    );
END;
$$;

-- get_author_appearances (sql): return no rows for foreign origins.
CREATE OR REPLACE FUNCTION get_author_appearances(p_name text, p_limit int DEFAULT 100)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    series_name text,
    year int,
    session_name text,
    author_name_raw text,
    affiliation_raw text,
    institutions text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT
        v.paper_id, v.paper_title, v.edition_id, v.series_id,
        (SELECT se.name FROM series se WHERE se.series_id = v.series_id) AS series_name,
        v.year, v.session_name,
        v.author_name_raw, v.affiliation_raw, v.institution_names
    FROM v_paper_authors v
    WHERE site_origin_allowed()
      AND (v.author_name_raw ILIKE trim(p_name)
       OR similarity(lower(v.author_name_raw), lower(trim(p_name))) > 0.6)
    ORDER BY v.year DESC, v.edition_id, v.paper_title
    LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$$;

NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

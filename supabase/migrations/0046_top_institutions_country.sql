-- ---------------------------------------------------------------------------
-- Expose institution country on the top-institutions aggregates so charts can
-- prefix each institution with its country (e.g. "FR CentraleSupélec").
--   mv_conference_top_institutions   + country
--   get_conference_page              top_institutions[].country
--   get_series_hub                   top_institutions[].country
-- ---------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS mv_conference_top_institutions;

CREATE MATERIALIZED VIEW mv_conference_top_institutions AS
SELECT edition_id, institution_id, canonical_name, country, papers, share FROM (
    SELECT
        f.edition_id, pi.institution_id, i.canonical_name, i.country,
        COUNT(DISTINCT f.paper_id) AS papers,
        ROUND(COUNT(DISTINCT f.paper_id)::numeric /
              NULLIF(SUM(COUNT(DISTINCT f.paper_id)) OVER (PARTITION BY f.edition_id), 0), 6)
            AS share,
        ROW_NUMBER() OVER (PARTITION BY f.edition_id
                           ORDER BY COUNT(DISTINCT f.paper_id) DESC, i.canonical_name) AS rank
    FROM mv_paper_facts f
    JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL
    GROUP BY f.edition_id, pi.institution_id, i.canonical_name, i.country
) ranked WHERE rank <= 15;

CREATE UNIQUE INDEX mv_conference_top_institutions_pk
    ON mv_conference_top_institutions (edition_id, institution_id);

REFRESH MATERIALIZED VIEW mv_conference_top_institutions;

-- ---------------------------------------------------------------------------
-- get_conference_page (supersedes 0043; adds country to top_institutions)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_conference_page(p_edition_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    e edition%ROWTYPE;
    se series%ROWTYPE;
    prev edition%ROWTYPE;
    ref series_cycle_ref%ROWTYPE;
    prev_json jsonb := NULL;
BEGIN
    SELECT * INTO e FROM edition WHERE edition_id = p_edition_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO se FROM series WHERE series_id = e.series_id;

    SELECT * INTO ref FROM series_cycle_ref WHERE series_id = e.series_id;
    IF FOUND AND ref.year < e.year THEN
        prev_json := jsonb_build_object(
            'edition_id', NULL, 'year', ref.year,
            'start_date', ref.start_date, 'end_date', ref.end_date,
            'cfp_deadline', ref.cfp_deadline, 'cfp_status', CASE WHEN ref.cfp_deadline IS NULL THEN NULL ELSE 'confirmed' END,
            'acceptance_date', ref.acceptance_date,
            'registration_deadline', ref.registration_deadline,
            'program_publication', NULL);
    ELSE
        SELECT * INTO prev FROM edition
        WHERE series_id = e.series_id AND year < e.year AND status <> 'gone'
        ORDER BY year DESC LIMIT 1;
        IF FOUND THEN
            prev_json := jsonb_build_object(
                'edition_id', prev.edition_id, 'year', prev.year,
                'start_date', prev.start_date, 'end_date', prev.end_date,
                'cfp_deadline', prev.cfp_deadline, 'cfp_status', prev.cfp_status,
                'acceptance_date', prev.acceptance_date,
                'registration_deadline', prev.registration_deadline,
                'program_publication', prev.program_publication);
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'edition', jsonb_build_object(
            'edition_id', e.edition_id, 'series_id', e.series_id, 'year', e.year,
            'status', e.status, 'city', e.city, 'country', e.country,
            'start_date', e.start_date, 'end_date', e.end_date,
            'cfp_deadline', e.cfp_deadline, 'cfp_status', e.cfp_status,
            'cfp_verified_at', e.cfp_verified_at,
            'acceptance_date', e.acceptance_date,
            'registration_deadline', e.registration_deadline,
            'program_publication', e.program_publication,
            'program_url', e.program_url, 'website_url', e.website_url,
            'host_institution', e.host_institution,
            'last_updated', GREATEST(
                e.last_scanned_at::timestamptz,
                (SELECT max(rf.captured_at) FROM raw_file rf
                  WHERE rf.edition_id = e.edition_id),
                (SELECT max(xr.finished_at) FROM extraction_run xr
                  WHERE xr.edition_id = e.edition_id))),
        'series_editions', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'edition_id', ed.edition_id, 'year', ed.year,
                'status', ed.status, 'city', ed.city, 'country', ed.country,
                'start_date', ed.start_date, 'end_date', ed.end_date,
                'host_institution', ed.host_institution,
                'website_url', ed.website_url, 'program_url', ed.program_url,
                'has_program', EXISTS (
                    SELECT 1 FROM session sx WHERE sx.edition_id = ed.edition_id))
                ORDER BY ed.year)
            FROM edition ed
            WHERE ed.series_id = e.series_id AND ed.status <> 'gone'), '[]'::jsonb),
        'previous_edition', prev_json,
        'series', jsonb_build_object(
            'series_id', se.series_id, 'name', se.name,
            'short_name', se.short_name, 'notes', se.notes),
        'summary', (SELECT to_jsonb(cs) FROM mv_conference_summary cs
                    WHERE cs.edition_id = p_edition_id),
        'openness', (
            SELECT to_jsonb(o) - 'edition_id' - 'series_id' - 'inst_hhi'
                   - 'country_hhi' - 'jel_hhi' - 'country_breakdown'
            FROM mv_conference_openness o
            WHERE o.edition_id = p_edition_id),
        'next_open_cfp', (
            SELECT jsonb_build_object(
                'edition_id', nx.edition_id, 'year', nx.year,
                'cfp_deadline', nx.cfp_deadline, 'cfp_status', nx.cfp_status,
                'days_left', (nx.cfp_deadline - CURRENT_DATE)::int)
            FROM edition nx
            WHERE nx.series_id = e.series_id
              AND nx.status <> 'gone'
              AND nx.cfp_deadline IS NOT NULL
              AND nx.cfp_deadline BETWEEN CURRENT_DATE - 3 AND CURRENT_DATE + 550
            ORDER BY nx.cfp_deadline
            LIMIT 1),
        'top_institutions', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'institution_id', t.institution_id,
                'canonical_name', t.canonical_name,
                'country', t.country,
                'papers', t.papers,
                'share', t.share)
                ORDER BY t.papers DESC)
            FROM mv_conference_top_institutions t
            WHERE t.edition_id = p_edition_id), '[]'::jsonb),
        'jel_profile', COALESCE((
            SELECT jsonb_agg(to_jsonb(j) ORDER BY j.papers DESC)
            FROM mv_conference_jel_profile j
            WHERE j.edition_id = p_edition_id), '[]'::jsonb),
        'sessions', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'session_id', s.session_id, 'name', s.name,
                'starts_at', s.starts_at, 'room', s.room,
                'papers', (SELECT count(*) FROM paper p WHERE p.session_id = s.session_id))
                ORDER BY s.ordinal NULLS LAST, s.name)
            FROM session s WHERE s.edition_id = p_edition_id), '[]'::jsonb)
    );
END;
$$;
REVOKE ALL ON FUNCTION get_conference_page(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_conference_page(text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_series_hub: carry country up to the aggregated top institutions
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
                SELECT t.institution_id, t.canonical_name, max(t.country) AS country,
                       sum(t.papers) AS papers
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
REVOKE ALL ON FUNCTION get_series_hub(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_series_hub(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

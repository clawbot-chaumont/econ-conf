-- ---------------------------------------------------------------------------
-- 0043_edition_last_updated — surface when an edition's programme data was
-- last refreshed. The freshness trail lives in three places: the registry
-- scan stamp on the edition, the capture time of its raw pages, and the
-- completion time of its latest extraction run. The conference page exposes
-- the most recent of these as `edition.last_updated` so visitors can tell
-- when the data behind an edition was last brought up to date.
--
-- Supersedes 0027; every other field is unchanged.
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
            SELECT jsonb_agg(to_jsonb(t) ORDER BY t.papers DESC)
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
NOTIFY pgrst, 'reload schema';

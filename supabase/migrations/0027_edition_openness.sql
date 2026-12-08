DROP MATERIALIZED VIEW IF EXISTS mv_conference_openness;
CREATE MATERIALIZED VIEW mv_conference_openness AS
WITH inst AS (
    SELECT f.edition_id, pi.institution_id,
           COUNT(DISTINCT f.paper_id)::numeric
             / SUM(COUNT(DISTINCT f.paper_id)) OVER (PARTITION BY f.edition_id) AS share
    FROM mv_paper_facts f
    JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL
    GROUP BY f.edition_id, pi.institution_id
),
inst_hhi AS (
    SELECT edition_id, round(SUM(share ^ 2), 6) AS hhi,
           max(share) AS top_share
    FROM inst
    GROUP BY edition_id
),
country AS (
    SELECT f.edition_id, i.country, COUNT(DISTINCT f.paper_id) AS n,
           COUNT(DISTINCT f.paper_id)::numeric
             / SUM(COUNT(DISTINCT f.paper_id)) OVER (PARTITION BY f.edition_id) AS share
    FROM mv_paper_facts f
    JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL AND i.country IS NOT NULL
    GROUP BY f.edition_id, i.country
),
country_hhi AS (
    SELECT edition_id, round(SUM(share ^ 2), 6) AS hhi,
           round(SUM(share) FILTER (WHERE rank <= 3), 4) AS top3_share
    FROM (SELECT *, rank() OVER (PARTITION BY edition_id ORDER BY n DESC, country) AS rank
          FROM country) c
    GROUP BY edition_id
),
jel AS (
    SELECT f.edition_id, f.jel_level2, COUNT(DISTINCT f.paper_id)::numeric AS n
    FROM mv_paper_facts f
    WHERE f.jel_level2 IS NOT NULL
    GROUP BY f.edition_id, f.jel_level2
),
jel_hhi AS (
    SELECT edition_id, round(SUM(share ^ 2), 6) AS hhi,
           max(CASE WHEN rank = 1 THEN jel_level2 END) AS top_jel,
           round(max(CASE WHEN rank = 1 THEN share END), 4) AS top_jel_share
    FROM (SELECT *, n / SUM(n) OVER (PARTITION BY edition_id) AS share,
                 rank() OVER (PARTITION BY edition_id ORDER BY n DESC, jel_level2) AS rank
          FROM jel) j
    GROUP BY edition_id
)
SELECT s.edition_id, s.papers, s.series_id,
       s.institutions AS inst_n,
       i.hhi AS inst_hhi,
       round(1 - i.hhi, 4) AS institutional_openness,
       (SELECT count(*) FROM country c WHERE c.edition_id = s.edition_id)::int AS country_n,
       k.hhi AS country_hhi,
       round(1 - k.hhi, 4) AS geographic_openness,
       k.top3_share AS country_top3_share,
       (SELECT count(*) FROM jel j WHERE j.edition_id = s.edition_id)::int AS jel_n,
       j.hhi AS jel_hhi,
       round(1 - j.hhi, 4) AS jel_diversity,
       j.top_jel,
       j.top_jel_share,
       e.host_institution,
       (SELECT round(SUM(x.share), 4) FROM inst x
          JOIN institution hi ON hi.institution_id = x.institution_id
         WHERE x.edition_id = s.edition_id
           AND e.host_institution IS NOT NULL
           AND lower(hi.canonical_name) = lower(e.host_institution)) AS host_share,
       (SELECT jsonb_agg(jsonb_build_object('country', c.country, 'papers', c.n)
                         ORDER BY c.n DESC, c.country)
        FROM country c WHERE c.edition_id = s.edition_id) AS country_breakdown
FROM mv_conference_summary s
JOIN edition e ON e.edition_id = s.edition_id
LEFT JOIN inst_hhi i ON i.edition_id = s.edition_id
LEFT JOIN country_hhi k ON k.edition_id = s.edition_id
LEFT JOIN jel_hhi j ON j.edition_id = s.edition_id;
CREATE UNIQUE INDEX mv_conference_openness_pk
    ON mv_conference_openness (edition_id);

REFRESH MATERIALIZED VIEW mv_conference_openness;
REVOKE ALL ON mv_conference_openness FROM anon, authenticated;
GRANT SELECT ON mv_conference_openness TO anon, authenticated;


CREATE OR REPLACE FUNCTION open_hhi(p_edition_id text, p_metric text DEFAULT 'institutions')
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH ranked AS (
        SELECT CASE WHEN p_metric = 'countries' THEN country_hhi ELSE inst_hhi END AS v,
               row_number() OVER (
                   ORDER BY CASE WHEN p_metric = 'countries' THEN country_hhi ELSE inst_hhi END
               ) AS rn,
               count(*) OVER () AS n
        FROM mv_conference_openness
        WHERE papers >= 10
    ),
    target AS (
        SELECT CASE WHEN p_metric = 'countries' THEN country_hhi ELSE inst_hhi END AS v
        FROM mv_conference_openness WHERE edition_id = p_edition_id
    )
    SELECT round(max((rn - 1)::numeric / NULLIF(n - 1, 0)), 4)
    FROM ranked, target
    WHERE ranked.v <= target.v;
$$;
REVOKE ALL ON FUNCTION open_hhi(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_hhi(text, text) TO anon, authenticated;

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
            'host_institution', e.host_institution),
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

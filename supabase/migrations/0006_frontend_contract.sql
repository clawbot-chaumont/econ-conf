-- Stage 6: CFP status/verification, JEL topic analytics, richer deadline board,
-- and paper search that supports JEL prefixes and institution links.

-- ---------------------------------------------------------------------------
-- CFP provenance. `confirmed` comes from registry submission_deadline; when the
-- source has no deadline we record an estimate (start date - 120 days) so the
-- UI can label it "Estimated" instead of hiding the row.
-- ---------------------------------------------------------------------------
ALTER TABLE edition ADD COLUMN IF NOT EXISTS cfp_status text;
ALTER TABLE edition ADD COLUMN IF NOT EXISTS cfp_verified_at date;

UPDATE edition
SET cfp_status = 'confirmed', cfp_verified_at = DATE '2026-12-07'
WHERE cfp_deadline IS NOT NULL AND cfp_status IS NULL;

UPDATE edition
SET cfp_deadline = (start_date::date - 120),
    cfp_status = 'estimated',
    cfp_verified_at = DATE '2026-12-07'
WHERE cfp_deadline IS NULL AND start_date IS NOT NULL;

UPDATE edition SET cfp_status = 'tba' WHERE cfp_status IS NULL;

CREATE INDEX IF NOT EXISTS edition_cfp_deadline_idx ON edition (cfp_deadline);

-- ---------------------------------------------------------------------------
-- Deadline board with last year's program stats and top JEL tags.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS get_home_deadlines(int);
CREATE FUNCTION get_home_deadlines(p_limit int DEFAULT 20)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    start_date date,
    end_date date,
    cfp_deadline date,
    cfp_status text,
    cfp_verified_at date,
    days_until_cfp int,
    papers bigint,
    institutions bigint,
    top_jels text[]
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year,
           e.city, e.country,
           e.start_date::date, e.end_date::date,
           e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
           (e.cfp_deadline - CURRENT_DATE)::int AS days_until_cfp,
           COALESCE(cs.papers, 0) AS papers,
           COALESCE(cs.institutions, 0) AS institutions,
           COALESCE((
               SELECT array_agg(j.jel_level2 ORDER BY j.papers DESC)
               FROM (SELECT jel_level2, papers FROM mv_conference_jel_profile
                     WHERE edition_id = e.edition_id AND jel_level2 IS NOT NULL
                     ORDER BY papers DESC LIMIT 2) j), '{}'::text[]) AS top_jels
    FROM edition e
    JOIN series se ON se.series_id = e.series_id
    LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
    WHERE e.status <> 'gone'
      AND e.cfp_deadline IS NOT NULL
      AND e.cfp_deadline >= CURRENT_DATE
    ORDER BY e.cfp_deadline, e.start_date
    LIMIT greatest(1, least(coalesce(p_limit, 20), 200));
$$;
GRANT EXECUTE ON FUNCTION get_home_deadlines(int) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- JEL: sub-code breakdown for the chip strip.
--   length 1 (E)  -> level-2 codes (E1..E9)
--   length 2 (E5) -> full codes (E50..E59)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_jel_subcodes(p_code text)
RETURNS TABLE (
    code text,
    description text,
    papers bigint,
    conferences bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_code text := upper(trim(p_code));
BEGIN
    IF length(v_code) = 1 THEN
        RETURN QUERY
        SELECT f.jel_level2, NULL::text,
               count(DISTINCT f.paper_id), count(DISTINCT f.edition_id)
        FROM mv_paper_facts f
        WHERE f.jel_letter = v_code AND f.jel_level2 IS NOT NULL
        GROUP BY f.jel_level2
        ORDER BY 3 DESC;
    ELSE
        RETURN QUERY
        SELECT j.code, max(j.code_description),
               count(DISTINCT f.paper_id), count(DISTINCT f.edition_id)
        FROM v_current_paper_jel j
        JOIN mv_paper_facts f ON f.paper_id = j.paper_id
        WHERE left(j.code, length(v_code)) = v_code
          AND length(j.code) > length(v_code)
        GROUP BY j.code
        ORDER BY 3 DESC;
    END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION get_jel_subcodes(text) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- JEL: ranked conferences with program totals, shares and deadlines.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_jel_conferences(p_code text, p_limit int DEFAULT 15)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    cfp_deadline date,
    cfp_status text,
    cfp_verified_at date,
    papers bigint,
    program_papers bigint,
    share numeric
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH code AS (SELECT upper(trim(p_code)) AS v),
    matched AS (
        SELECT f.edition_id, count(DISTINCT f.paper_id) AS papers
        FROM mv_paper_facts f, code c
        WHERE f.jel_code IS NOT NULL
          AND ((length(c.v) = 1 AND f.jel_letter = c.v)
            OR (length(c.v) = 2 AND f.jel_level2 = c.v)
            OR (length(c.v) >= 3 AND f.jel_code = c.v))
        GROUP BY f.edition_id
    )
    SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year,
           e.city, e.country, e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
           m.papers,
           COALESCE(cs.papers, 0) AS program_papers,
           ROUND(m.papers::numeric / NULLIF(cs.papers, 0), 4) AS share
    FROM matched m
    JOIN edition e ON e.edition_id = m.edition_id
    JOIN series se ON se.series_id = e.series_id
    LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
    WHERE e.status <> 'gone'
    ORDER BY m.papers DESC, e.start_date
    LIMIT greatest(1, least(coalesce(p_limit, 15), 100));
$$;
GRANT EXECUTE ON FUNCTION get_jel_conferences(text, int) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Search: JEL prefixes (E, E5, E52), plus institution ids for clickable links.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS search_papers(text, text, text, int, text[], text, int, int);
CREATE FUNCTION search_papers(
    p_q text DEFAULT NULL,
    p_edition_id text DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_year int DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_institution_id text DEFAULT NULL,
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    year int,
    session_name text,
    authors text,
    institutions text,
    institution_ids text[],
    jel_codes text[],
    total bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year        IS NULL OR f.year        = p_year)
          AND (p_jel_codes   IS NULL OR EXISTS (
                  SELECT 1 FROM v_current_paper_jel j
                  WHERE j.paper_id = f.paper_id
                    AND EXISTS (
                        SELECT 1 FROM unnest(p_jel_codes) c
                        WHERE j.code = c
                           OR (length(c) = 2 AND left(j.code, 2) = c)
                           OR (length(c) = 1 AND left(j.code, 1) = c))))
          AND (p_institution_id IS NULL OR EXISTS (
                  SELECT 1 FROM mv_paper_institutions mi
                  WHERE mi.paper_id = f.paper_id AND mi.institution_id = p_institution_id))
          AND (p_q IS NULL OR trim(p_q) = '' OR EXISTS (
                  SELECT 1 FROM paper p
                  WHERE p.paper_id = f.paper_id AND p.title ILIKE '%' || p_q || '%')
               OR EXISTS (
                  SELECT 1 FROM paper_author a
                  WHERE a.paper_id = f.paper_id AND a.author_name_raw ILIKE '%' || p_q || '%'))
    )
    SELECT
        m.paper_id,
        p.title,
        m.edition_id,
        m.series_id,
        m.year,
        s.name AS session_name,
        (SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position)
           FROM paper_author a WHERE a.paper_id = m.paper_id) AS authors,
        (SELECT string_agg(DISTINCT i.canonical_name, '; ')
           FROM mv_paper_institutions mi JOIN institution i ON i.institution_id = mi.institution_id
           WHERE mi.paper_id = m.paper_id) AS institutions,
        (SELECT array_agg(DISTINCT mi.institution_id)
           FROM mv_paper_institutions mi WHERE mi.paper_id = m.paper_id) AS institution_ids,
        (SELECT array_agg(DISTINCT j.code)
           FROM v_current_paper_jel j WHERE j.paper_id = m.paper_id) AS jel_codes,
        count(*) OVER () AS total
    FROM matched m
    JOIN paper p ON p.paper_id = m.paper_id
    JOIN session s ON s.session_id = p.session_id
    ORDER BY m.year DESC, m.edition_id, p.title
    LIMIT greatest(1, least(coalesce(p_limit, 50), 500))
    OFFSET greatest(0, coalesce(p_offset, 0));
$$;
GRANT EXECUTE ON FUNCTION search_papers(text, text, text, int, text[], text, int, int)
    TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Similar conferences: include the deadline so the block can show proof + date.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS similar_conferences(text, int);
CREATE FUNCTION similar_conferences(p_edition_id text, p_limit int DEFAULT 10)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    cfp_deadline date,
    cfp_status text,
    cfp_verified_at date,
    similarity double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH target AS (
        SELECT jel_level2, papers FROM mv_conference_jel_profile
        WHERE edition_id = p_edition_id
    ),
    target_norm AS (
        SELECT sqrt(sum(papers * papers))::double precision AS n FROM target
    ),
    candidates AS (
        SELECT j.edition_id, j.jel_level2, j.papers
        FROM mv_conference_jel_profile j
        WHERE j.edition_id <> p_edition_id
    ),
    norms AS (
        SELECT edition_id, sqrt(sum(papers * papers))::double precision AS n
        FROM candidates GROUP BY edition_id
    ),
    dots AS (
        SELECT c.edition_id, sum(c.papers * t.papers)::double precision AS dot
        FROM candidates c JOIN target t USING (jel_level2)
        GROUP BY c.edition_id
    )
    SELECT d.edition_id, e.series_id, se.name, se.short_name, e.year,
           e.city, e.country, e.cfp_deadline, e.cfp_status, e.cfp_verified_at,
           CASE WHEN n.n = 0 OR (SELECT n FROM target_norm) = 0 THEN 0
                ELSE d.dot / (n.n * (SELECT n FROM target_norm)) END
    FROM dots d
    JOIN norms n USING (edition_id)
    JOIN edition e ON e.edition_id = d.edition_id
    JOIN series se ON se.series_id = e.series_id
    WHERE e.status <> 'gone'
    ORDER BY 11 DESC, d.edition_id
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50));
$$;
GRANT EXECUTE ON FUNCTION similar_conferences(text, int) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Conference page: expose CFP provenance in the bundle.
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
BEGIN
    SELECT * INTO e FROM edition WHERE edition_id = p_edition_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO se FROM series WHERE series_id = e.series_id;

    RETURN jsonb_build_object(
        'edition', jsonb_build_object(
            'edition_id', e.edition_id, 'series_id', e.series_id, 'year', e.year,
            'status', e.status, 'city', e.city, 'country', e.country,
            'start_date', e.start_date, 'end_date', e.end_date,
            'cfp_deadline', e.cfp_deadline, 'cfp_status', e.cfp_status,
            'cfp_verified_at', e.cfp_verified_at,
            'registration_deadline', e.registration_deadline,
            'program_url', e.program_url, 'website_url', e.website_url,
            'host_institution', e.host_institution),
        'series', jsonb_build_object(
            'series_id', se.series_id, 'name', se.name,
            'short_name', se.short_name, 'notes', se.notes),
        'summary', (SELECT to_jsonb(cs) FROM mv_conference_summary cs
                    WHERE cs.edition_id = p_edition_id),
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

NOTIFY pgrst, 'reload schema';

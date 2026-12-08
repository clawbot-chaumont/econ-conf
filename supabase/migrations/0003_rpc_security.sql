-- Supabase serving schema, stage 3: unified search entities, public read RPCs,
-- grants and RLS, plus the three private tables used by the Edge Functions.

-- ---------------------------------------------------------------------------
-- Unified autocomplete: one row per conference edition, institution, JEL code
-- and author. Rebuilt with the other materialised views.
-- ---------------------------------------------------------------------------
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_search_entities AS
SELECT
    'institution'::text AS entity_type,
    i.institution_id AS entity_id,
    i.canonical_name AS label,
    COALESCE(i.country, '') AS sublabel,
    lower(i.canonical_name) AS search_text,
    2 AS weight
FROM institution i
WHERE EXISTS (SELECT 1 FROM mv_paper_institutions mi WHERE mi.institution_id = i.institution_id)
UNION ALL
SELECT
    'conference'::text,
    e.edition_id,
    se.name || ' ' || e.year,
    COALESCE(e.city || ', ' || e.country, COALESCE(e.city, e.country, '')),
    lower(se.name || ' ' || COALESCE(se.short_name, '') || ' ' || e.year),
    3
FROM edition e JOIN series se ON se.series_id = e.series_id
UNION ALL
SELECT
    'jel'::text,
    j.code,
    j.code || ' · ' || j.code_description,
    'JEL',
    lower(j.code || ' ' || j.code_description),
    3
FROM (SELECT DISTINCT code, code_description FROM v_current_paper_jel) j
UNION ALL
SELECT
    'author'::text,
    a.author_name_raw,
    a.author_name_raw,
    'Author',
    lower(a.author_name_raw),
    1
FROM (SELECT DISTINCT lower(author_name_raw) AS author_name_raw FROM paper_author) a;

CREATE UNIQUE INDEX IF NOT EXISTS mv_search_entities_pk
    ON mv_search_entities (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS mv_search_entities_trgm
    ON mv_search_entities USING gin (search_text gin_trgm_ops);

REFRESH MATERIALIZED VIEW mv_search_entities;

-- ---------------------------------------------------------------------------
-- RPC: typo-tolerant autocomplete over mv_search_entities.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION search_entities(p_q text, p_limit int DEFAULT 20)
RETURNS TABLE (
    entity_type text,
    entity_id text,
    label text,
    sublabel text,
    score real
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH q AS (SELECT nullif(trim(p_q), '') AS term)
    SELECT s.entity_type, s.entity_id, s.label, s.sublabel,
           (similarity(s.search_text, lower((SELECT term FROM q)))
            + CASE WHEN s.search_text LIKE lower((SELECT term FROM q)) || '%' THEN 0.5 ELSE 0 END)::real AS score
    FROM mv_search_entities s, q
    WHERE (SELECT term FROM q) IS NOT NULL
      AND (s.search_text ILIKE '%' || (SELECT term FROM q) || '%'
           OR similarity(s.search_text, lower((SELECT term FROM q))) > 0.25)
    ORDER BY score DESC, s.weight DESC, s.label
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100));
$$;

-- ---------------------------------------------------------------------------
-- RPC: live multi-filter paper search (page load, filters, JEL intersections).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION search_papers(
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
    jel_codes text[],
    total bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH matched AS (
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year        IS NULL OR f.year        = p_year)
          AND (p_jel_codes   IS NULL OR EXISTS (
                  SELECT 1 FROM v_current_paper_jel j
                  WHERE j.paper_id = f.paper_id AND j.code = ANY (p_jel_codes)))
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

-- ---------------------------------------------------------------------------
-- RPC: author drill-down ("where else did this author present?").
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_author_appearances(p_name text, p_limit int DEFAULT 100)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    year int,
    session_name text,
    author_name_raw text,
    affiliation_raw text,
    institutions text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        v.paper_id, v.paper_title, v.edition_id, v.series_id, v.year, v.session_name,
        v.author_name_raw, v.affiliation_raw, v.institution_names
    FROM v_paper_authors v
    WHERE v.author_name_raw ILIKE trim(p_name)
       OR similarity(lower(v.author_name_raw), lower(trim(p_name))) > 0.6
    ORDER BY v.year DESC, v.edition_id, v.paper_title
    LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$$;

-- ---------------------------------------------------------------------------
-- RPC: conference page bundle.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_conference_page(p_edition_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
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
            'cfp_deadline', e.cfp_deadline, 'registration_deadline', e.registration_deadline,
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

-- ---------------------------------------------------------------------------
-- RPC: institution page bundle (accepts institution_id or ROR id).
-- ---------------------------------------------------------------------------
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
                'authors', p.author_name_raw)
                ORDER BY p.year DESC, p.paper_title)
            FROM (
                SELECT DISTINCT ON (vp.paper_id)
                    vp.paper_id, vp.paper_title, vp.edition_id, vp.series_id,
                    vp.year, vp.session_name, vp.author_name_raw
                FROM v_institution_papers vp
                WHERE vp.institution_id = iid
                ORDER BY vp.paper_id, vp.position
            ) p
            LIMIT 25), '[]'::jsonb)
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- RPC: JEL page bundle.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_jel_page(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    code text := upper(trim(p_code));
BEGIN
    RETURN jsonb_build_object(
        'code', code,
        'level', CASE WHEN length(code) = 1 THEN 'level1' ELSE 'level2' END,
        'baseline', COALESCE((
            SELECT jsonb_agg(to_jsonb(b) ORDER BY b.papers DESC)
            FROM mv_global_jel_baseline b
            WHERE b.code = code OR b.level2 = code), '[]'::jsonb),
        'by_conference', COALESCE((
            SELECT jsonb_agg(to_jsonb(j) ORDER BY j.papers DESC)
            FROM (SELECT jel_level2, edition_id, papers, share_of_conference
                  FROM mv_jel_by_conference
                  WHERE jel_level2 = code
                  ORDER BY papers DESC LIMIT 50) j), '[]'::jsonb)
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- RPC: home deadlines table.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_home_deadlines(p_limit int DEFAULT 20)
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
    days_until_cfp int
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year,
           e.city, e.country,
           e.start_date::date, e.end_date::date, e.cfp_deadline,
           (e.cfp_deadline - CURRENT_DATE)::int AS days_until_cfp
    FROM edition e JOIN series se ON se.series_id = e.series_id
    WHERE e.status <> 'gone'
      AND COALESCE(e.cfp_deadline, e.start_date::date) >= CURRENT_DATE
    ORDER BY COALESCE(e.cfp_deadline, e.start_date::date), e.start_date
    LIMIT greatest(1, least(coalesce(p_limit, 20), 200));
$$;

-- ---------------------------------------------------------------------------
-- RPC: similar conferences (cosine on JEL level-2 paper counts).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION similar_conferences(p_edition_id text, p_limit int DEFAULT 10)
RETURNS TABLE (
    edition_id text,
    series_id text,
    year int,
    name text,
    similarity double precision
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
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
    SELECT d.edition_id, e.series_id, e.year, se.name,
           CASE WHEN n.n = 0 OR (SELECT n FROM target_norm) = 0 THEN 0
                ELSE d.dot / (n.n * (SELECT n FROM target_norm)) END
    FROM dots d
    JOIN norms n USING (edition_id)
    JOIN edition e ON e.edition_id = d.edition_id
    JOIN series se ON se.series_id = e.series_id
    ORDER BY 5 DESC, d.edition_id
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50));
$$;

-- ---------------------------------------------------------------------------
-- Public read surface: anon may SELECT the approved views and aggregates only.
-- Base tables are read-only through RLS; private tables have no policies.
-- ---------------------------------------------------------------------------
DO $$
DECLARE obj text;
BEGIN
    FOREACH obj IN ARRAY ARRAY[
        'v_approved_match','v_paper_authors','v_paper_author_institutions',
        'v_institution_papers','v_institution_aliases','v_current_paper_jel',
        'v_edition_summaries',
        'mv_paper_facts','mv_paper_institutions','mv_global_jel_baseline',
        'mv_institution_summary','mv_institution_top_conferences',
        'mv_institution_jel_profile','mv_conference_summary',
        'mv_conference_top_institutions','mv_conference_jel_profile',
        'mv_jel_by_conference','mv_search_entities'
    ] LOOP
        EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', obj);
        EXECUTE format('GRANT SELECT ON %I TO anon, authenticated', obj);
    END LOOP;
END;
$$;

-- Base tables: enable RLS and allow public reads without exposing writes.
DO $$
DECLARE tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'series','series_alias','edition','raw_file','session','paper',
        'paper_author','paper_jel','institution','institution_alias',
        'affiliation_match','extraction_run','audit_event','schema_migration'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I_read ON %I', tbl, tbl);
        EXECUTE format(
            'CREATE POLICY %I_read ON %I FOR SELECT TO anon, authenticated USING (true)',
            tbl, tbl);
        EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON %I FROM anon, authenticated', tbl);
        EXECUTE format('GRANT SELECT ON %I TO anon, authenticated', tbl);
    END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION
    search_entities(text, int),
    search_papers(text, text, text, int, text[], text, int, int),
    get_author_appearances(text, int),
    get_conference_page(text),
    get_institution_page(text),
    get_jel_page(text),
    get_home_deadlines(int),
    similar_conferences(text, int)
    TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Private tables used exclusively by Edge Functions (service_role).
-- RLS is enabled with zero policies, so the anon/authenticated roles can never
-- read or write emails. service_role bypasses RLS.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subscribers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
    token text NOT NULL UNIQUE,
    subscribed_confs text[] NOT NULL DEFAULT '{}',
    subscribed_jels text[] NOT NULL DEFAULT '{}',
    notify_new_year boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    confirmed_at timestamptz,
    unsubscribed_at timestamptz,
    last_email_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS subscribers_email_key ON subscribers (lower(email));
CREATE INDEX IF NOT EXISTS subscribers_status_idx ON subscribers (status);

CREATE TABLE IF NOT EXISTS alert_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subscriber_id uuid NOT NULL REFERENCES subscribers (id) ON DELETE CASCADE,
    conference_id text NOT NULL,
    cycle_year int NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_logs_idempotency_key
    ON alert_logs (subscriber_id, conference_id, cycle_year);

CREATE TABLE IF NOT EXISTS correction_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type text NOT NULL CHECK (type IN ('remove_name', 'deadline_fix', 'affiliation_fix', 'other')),
    entity_ref text NOT NULL,
    requester_email text NOT NULL,
    message text NOT NULL,
    status text NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'verified', 'applied', 'rejected')),
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS correction_requests_status_idx ON correction_requests (status);

ALTER TABLE subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE correction_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON subscribers, alert_logs, correction_requests FROM anon, authenticated;
GRANT ALL ON subscribers, alert_logs, correction_requests TO service_role;
GRANT USAGE ON SCHEMA public TO service_role;

-- Ask PostgREST to pick up the new objects immediately.
NOTIFY pgrst, 'reload schema';

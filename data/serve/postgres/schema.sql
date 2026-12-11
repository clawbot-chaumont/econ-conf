\set ON_ERROR_STOP on


-- Extensions: case-insensitive aliases and typo-tolerant autocomplete.
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;


CREATE TABLE schema_migration (
    version text,
    name text NOT NULL,
    applied_at text NOT NULL,
    checksum text NOT NULL,
    PRIMARY KEY (version)
);

CREATE TABLE series (
    series_id text,
    name text NOT NULL,
    short_name text NOT NULL,
    notes text,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (series_id)
);

CREATE TABLE series_alias (
    series_id text NOT NULL,
    alias text NOT NULL,
    PRIMARY KEY (series_id, alias)
);

CREATE TABLE edition (
    edition_id text,
    series_id text NOT NULL,
    year bigint NOT NULL,
    status text NOT NULL,
    status_reason text,
    status_evidence_raw_file_id text,
    program_url text,
    website_url text,
    host_institution text,
    city text,
    country text,
    start_date text,
    end_date text,
    last_scanned_at timestamptz,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (edition_id)
);

CREATE TABLE raw_file (
    raw_file_id text,
    edition_id text NOT NULL,
    source_url text NOT NULL,
    final_url text,
    captured_at timestamptz NOT NULL,
    http_status bigint,
    content_type text,
    sha256 text NOT NULL,
    storage_path text NOT NULL,
    byte_size bigint,
    headers_json text,
    fetch_method text,
    PRIMARY KEY (raw_file_id)
);

CREATE TABLE session (
    session_id text,
    edition_id text NOT NULL,
    raw_file_id text NOT NULL,
    name text NOT NULL,
    starts_at text,
    room text,
    ordinal bigint,
    extractor_name text NOT NULL,
    extractor_version text NOT NULL,
    extracted_at timestamptz NOT NULL,
    PRIMARY KEY (session_id)
);

CREATE TABLE paper (
    paper_id text,
    session_id text NOT NULL,
    raw_file_id text NOT NULL,
    title text NOT NULL,
    abstract text,
    verify_status text NOT NULL,
    extractor_name text NOT NULL,
    extractor_version text NOT NULL,
    extracted_at timestamptz NOT NULL,
    paper_url text,
    doi text,
    external_paper_id text,
    PRIMARY KEY (paper_id)
);

CREATE TABLE institution (
    institution_id text,
    ror_id text,
    canonical_name text NOT NULL,
    country text,
    source text NOT NULL,
    created_at timestamptz NOT NULL,
    ror_status text NOT NULL,
    PRIMARY KEY (institution_id)
);

CREATE TABLE institution_alias (
    alias citext,
    institution_id text NOT NULL,
    source text NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (alias)
);

CREATE TABLE affiliation_match (
    affiliation_match_id text,
    paper_author_id text NOT NULL,
    raw_file_id text NOT NULL,
    affiliation_raw text NOT NULL,
    institution_id text,
    method text NOT NULL,
    confidence double precision NOT NULL,
    status text NOT NULL,
    evidence_json text,
    supersedes text,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (affiliation_match_id)
);

CREATE TABLE extraction_run (
    run_id text,
    edition_id text NOT NULL,
    raw_file_id text NOT NULL,
    extractor_name text NOT NULL,
    extractor_version text NOT NULL,
    status text NOT NULL,
    metrics_json text,
    started_at timestamptz NOT NULL,
    finished_at timestamptz,
    error text,
    PRIMARY KEY (run_id)
);

CREATE TABLE audit_event (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity text NOT NULL,
    entity_id text NOT NULL,
    field text NOT NULL,
    old_value text,
    new_value text,
    actor text NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (event_id)
);

CREATE TABLE paper_author (
    paper_author_id text,
    paper_id text NOT NULL,
    raw_file_id text NOT NULL,
    author_name_raw text NOT NULL,
    affiliation_raw text,
    position bigint NOT NULL,
    is_presenter boolean,
    role text,
    extractor_name text NOT NULL,
    extractor_version text NOT NULL,
    extracted_at timestamptz NOT NULL,
    PRIMARY KEY (paper_author_id)
);

CREATE TABLE paper_jel (
    paper_jel_id text,
    paper_id text NOT NULL,
    letter text NOT NULL,
    code text NOT NULL,
    code_description text NOT NULL,
    confidence double precision,
    letter_confidence double precision,
    program_jel text,
    program_jel_source text,
    model text NOT NULL,
    classified_at timestamptz NOT NULL,
    supersedes text,
    PRIMARY KEY (paper_jel_id)
);

-- Foreign keys (parents loaded before children).
ALTER TABLE series_alias ADD CONSTRAINT fk_series_alias_0 FOREIGN KEY (series_id) REFERENCES series (series_id);
ALTER TABLE edition ADD CONSTRAINT fk_edition_1 FOREIGN KEY (series_id) REFERENCES series (series_id);
ALTER TABLE edition ADD CONSTRAINT fk_edition_2 FOREIGN KEY (status_evidence_raw_file_id) REFERENCES raw_file (raw_file_id);
ALTER TABLE raw_file ADD CONSTRAINT fk_raw_file_3 FOREIGN KEY (edition_id) REFERENCES edition (edition_id);
ALTER TABLE session ADD CONSTRAINT fk_session_4 FOREIGN KEY (edition_id) REFERENCES edition (edition_id);
ALTER TABLE session ADD CONSTRAINT fk_session_5 FOREIGN KEY (raw_file_id) REFERENCES raw_file (raw_file_id);
ALTER TABLE paper ADD CONSTRAINT fk_paper_6 FOREIGN KEY (session_id) REFERENCES session (session_id);
ALTER TABLE paper ADD CONSTRAINT fk_paper_7 FOREIGN KEY (raw_file_id) REFERENCES raw_file (raw_file_id);
ALTER TABLE paper_author ADD CONSTRAINT fk_paper_author_8 FOREIGN KEY (paper_id) REFERENCES paper (paper_id);
ALTER TABLE paper_author ADD CONSTRAINT fk_paper_author_9 FOREIGN KEY (raw_file_id) REFERENCES raw_file (raw_file_id);
ALTER TABLE institution_alias ADD CONSTRAINT fk_institution_alias_10 FOREIGN KEY (institution_id) REFERENCES institution (institution_id);
ALTER TABLE affiliation_match ADD CONSTRAINT fk_affiliation_match_11 FOREIGN KEY (paper_author_id) REFERENCES paper_author (paper_author_id);
ALTER TABLE affiliation_match ADD CONSTRAINT fk_affiliation_match_12 FOREIGN KEY (raw_file_id) REFERENCES raw_file (raw_file_id);
ALTER TABLE affiliation_match ADD CONSTRAINT fk_affiliation_match_13 FOREIGN KEY (institution_id) REFERENCES institution (institution_id);
ALTER TABLE affiliation_match ADD CONSTRAINT fk_affiliation_match_14 FOREIGN KEY (supersedes) REFERENCES affiliation_match (affiliation_match_id);
ALTER TABLE extraction_run ADD CONSTRAINT fk_extraction_run_15 FOREIGN KEY (edition_id) REFERENCES edition (edition_id);
ALTER TABLE extraction_run ADD CONSTRAINT fk_extraction_run_16 FOREIGN KEY (raw_file_id) REFERENCES raw_file (raw_file_id);
ALTER TABLE paper_jel ADD CONSTRAINT fk_paper_jel_17 FOREIGN KEY (paper_id) REFERENCES paper (paper_id);
ALTER TABLE paper_jel ADD CONSTRAINT fk_paper_jel_18 FOREIGN KEY (supersedes) REFERENCES paper_jel (paper_jel_id);

-- Indexes mirrored from the SQLite build (sqlite_autoindex equivalents).
CREATE UNIQUE INDEX IF NOT EXISTS series_short_name_key ON series (short_name);
CREATE UNIQUE INDEX IF NOT EXISTS edition_series_year_key ON edition (series_id, year);
CREATE UNIQUE INDEX IF NOT EXISTS raw_file_edition_sha_key ON raw_file (edition_id, sha256);
CREATE UNIQUE INDEX IF NOT EXISTS paper_author_paper_position_key
    ON paper_author (paper_id, position);
CREATE UNIQUE INDEX IF NOT EXISTS institution_ror_key ON institution (ror_id)
    WHERE ror_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paper_session_idx ON paper (session_id);
CREATE INDEX IF NOT EXISTS paper_author_paper_idx ON paper_author (paper_id);
CREATE INDEX IF NOT EXISTS affiliation_match_author_idx ON affiliation_match (paper_author_id);
CREATE INDEX IF NOT EXISTS affiliation_match_institution_idx ON affiliation_match (institution_id);
CREATE INDEX IF NOT EXISTS affiliation_match_status_idx ON affiliation_match (status);
CREATE INDEX IF NOT EXISTS affiliation_match_supersedes_idx ON affiliation_match (supersedes);
CREATE INDEX IF NOT EXISTS raw_file_edition_idx ON raw_file (edition_id);
CREATE INDEX IF NOT EXISTS raw_file_sha256_idx ON raw_file (sha256);
CREATE INDEX IF NOT EXISTS institution_name_idx ON institution (canonical_name);
CREATE INDEX IF NOT EXISTS institution_name_trgm_idx
    ON institution USING gin (canonical_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS institution_alias_institution_idx ON institution_alias (institution_id);
CREATE INDEX IF NOT EXISTS institution_alias_alias_trgm_idx
    ON institution_alias USING gin (alias gin_trgm_ops);
CREATE INDEX IF NOT EXISTS session_edition_idx ON session (edition_id);
CREATE INDEX IF NOT EXISTS paper_jel_paper_idx ON paper_jel (paper_id);
CREATE INDEX IF NOT EXISTS paper_jel_code_idx ON paper_jel (code);
CREATE INDEX IF NOT EXISTS paper_jel_supersedes_idx ON paper_jel (supersedes);
-- Text search: trigram indexes so `ILIKE '%q%'` / similarity() use the index
-- instead of scanning paper / paper_author on every search (free-tier budget).
CREATE INDEX IF NOT EXISTS paper_title_trgm
    ON paper USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS paper_author_name_trgm
    ON paper_author USING gin (author_name_raw gin_trgm_ops);
-- Extra link needed by the live drill-down queries (author drawer, compare).
CREATE INDEX IF NOT EXISTS paper_session_edition_idx ON session (edition_id, session_id);


-- Append-only contract (INV): derived rows reject UPDATE and DELETE at the database.
CREATE OR REPLACE FUNCTION reject_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['raw_file','session','paper','paper_author',
                                'extraction_run','affiliation_match','paper_jel'] LOOP
        EXECUTE format(
            'DROP TRIGGER IF EXISTS %I_no_update ON %I', tbl, tbl);
        EXECUTE format(
            'CREATE TRIGGER %I_no_update BEFORE UPDATE ON %I '
            'FOR EACH ROW EXECUTE FUNCTION reject_mutation()', tbl, tbl);
        EXECUTE format(
            'DROP TRIGGER IF EXISTS %I_no_delete ON %I', tbl, tbl);
        EXECUTE format(
            'CREATE TRIGGER %I_no_delete BEFORE DELETE ON %I '
            'FOR EACH ROW EXECUTE FUNCTION reject_mutation()', tbl, tbl);
    END LOOP;
END;
$$;


-- Current-state mutations (edition/institution/institution_alias) append to audit_event.
CREATE OR REPLACE FUNCTION audit_change() RETURNS trigger AS $$
DECLARE old_json jsonb;
DECLARE new_json jsonb;
DECLARE changed text;
BEGIN
    old_json := to_jsonb(OLD);
    new_json := to_jsonb(NEW);
    FOR changed IN SELECT key FROM jsonb_each(new_json)
                   WHERE new_json -> key IS DISTINCT FROM old_json -> key LOOP
        INSERT INTO audit_event (entity, entity_id, field, old_value, new_value, actor, created_at)
        VALUES (TG_TABLE_NAME, COALESCE(new_json ->> 'edition_id', new_json ->> 'institution_id', new_json ->> 'alias'),
                changed, old_json ->> changed, new_json ->> changed, 'trigger', now());
    END LOOP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS edition_audit ON edition;
CREATE TRIGGER edition_audit AFTER UPDATE ON edition
    FOR EACH ROW EXECUTE FUNCTION audit_change();

DROP TRIGGER IF EXISTS institution_audit ON institution;
CREATE TRIGGER institution_audit AFTER UPDATE ON institution
    FOR EACH ROW EXECUTE FUNCTION audit_change();

DROP TRIGGER IF EXISTS institution_alias_audit ON institution_alias;
CREATE TRIGGER institution_alias_audit AFTER INSERT OR UPDATE OR DELETE ON institution_alias
    FOR EACH ROW EXECUTE FUNCTION audit_change();


-- Approved matches: status auto/confirmed and not superseded by a newer row.
CREATE OR REPLACE VIEW v_approved_match AS
SELECT am.*
FROM affiliation_match am
WHERE am.status IN ('auto', 'confirmed')
  AND NOT EXISTS (
      SELECT 1 FROM affiliation_match newer
      WHERE newer.supersedes = am.affiliation_match_id
  );

CREATE OR REPLACE VIEW v_paper_authors AS
SELECT
    se.series_id, e.edition_id, e.year, s.session_id, s.name AS session_name,
    s.starts_at, s.room, p.paper_id, p.title AS paper_title, pa.paper_author_id,
    pa.author_name_raw, pa.position, pa.is_presenter, pa.role, pa.affiliation_raw,
    (
        SELECT string_agg(name, '; ')
        FROM (
            SELECT DISTINCT i.canonical_name AS name
            FROM v_approved_match am JOIN institution i ON i.institution_id = am.institution_id
            WHERE am.paper_author_id = pa.paper_author_id AND am.institution_id IS NOT NULL
            ORDER BY 1
        ) AS ordered
    ) AS institution_names,
    (
        SELECT string_agg(institution_id, '; ')
        FROM (
            SELECT DISTINCT am.institution_id
            FROM v_approved_match am
            WHERE am.paper_author_id = pa.paper_author_id AND am.institution_id IS NOT NULL
            ORDER BY 1
        ) AS ordered
    ) AS institution_ids,
    (
        SELECT COUNT(*) FROM v_approved_match am
        WHERE am.paper_author_id = pa.paper_author_id AND am.institution_id IS NULL
    ) AS pending_review_matches
FROM paper_author pa
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer');

CREATE OR REPLACE VIEW v_paper_author_institutions AS
SELECT
    se.series_id, e.edition_id, e.year, s.session_id, s.name AS session_name,
    p.paper_id, p.title AS paper_title, pa.paper_author_id, pa.author_name_raw,
    pa.position, pa.is_presenter, pa.role, am.affiliation_raw, am.method,
    am.confidence, i.institution_id, i.canonical_name, i.ror_id, i.ror_status
FROM v_approved_match am
JOIN institution i ON i.institution_id = am.institution_id
JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE am.institution_id IS NOT NULL
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));

CREATE OR REPLACE VIEW v_institution_papers AS
SELECT
    i.institution_id, i.canonical_name, i.ror_id, i.ror_status, se.series_id,
    e.edition_id, e.year, s.session_id, s.name AS session_name, p.paper_id,
    p.title AS paper_title, pa.paper_author_id, pa.author_name_raw, pa.position,
    pa.is_presenter, pa.role, am.affiliation_raw
FROM v_approved_match am
JOIN institution i ON i.institution_id = am.institution_id
JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
JOIN paper p ON p.paper_id = pa.paper_id
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
JOIN series se ON se.series_id = e.series_id
WHERE am.institution_id IS NOT NULL
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));

CREATE OR REPLACE VIEW v_institution_aliases AS
SELECT ia.alias, ia.institution_id, i.canonical_name, i.ror_id, i.ror_status, ia.source
FROM institution_alias ia JOIN institution i ON i.institution_id = ia.institution_id;

CREATE OR REPLACE VIEW v_current_paper_jel AS
SELECT pj.* FROM paper_jel pj
WHERE NOT EXISTS (SELECT 1 FROM paper_jel newer WHERE newer.supersedes = pj.paper_jel_id);

CREATE OR REPLACE VIEW v_edition_summaries AS
SELECT
    se.series_id, e.edition_id, e.year, e.status,
    (SELECT COUNT(*) FROM session s WHERE s.edition_id = e.edition_id) AS sessions,
    (SELECT COUNT(*) FROM paper p JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id) AS papers,
    (SELECT COUNT(*) FROM paper_author pa JOIN paper p ON p.paper_id = pa.paper_id
        JOIN session s ON s.session_id = p.session_id
        WHERE s.edition_id = e.edition_id
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))) AS authorships
FROM edition e JOIN series se ON se.series_id = e.series_id;


-- Pre-computed aggregates (ADR-030). Refresh with REFRESH MATERIALIZED VIEW.
-- JEL level-1 is the letter, level-2 is letter || first digit.

-- "Current" (not superseded) JEL rows, materialised and indexed so the hot
-- drill-down RPCs (search_papers, get_jel_subcodes) do index lookups instead of
-- re-running the anti-join per row. Same definition as v_current_paper_jel.
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_current_paper_jel AS
SELECT pj.* FROM paper_jel pj
WHERE NOT EXISTS (
    SELECT 1 FROM paper_jel newer WHERE newer.supersedes = pj.paper_jel_id
);
CREATE UNIQUE INDEX IF NOT EXISTS mv_current_paper_jel_pk
    ON mv_current_paper_jel (paper_jel_id);
CREATE INDEX IF NOT EXISTS mv_current_paper_jel_paper_idx
    ON mv_current_paper_jel (paper_id);
CREATE INDEX IF NOT EXISTS mv_current_paper_jel_code_idx
    ON mv_current_paper_jel (code);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_paper_facts AS
SELECT
    p.paper_id, s.edition_id, e.series_id, e.year,
    j.letter AS jel_letter, j.code AS jel_code, left(j.code, 2) AS jel_level2,
    (SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position)
        FROM paper_author a WHERE a.paper_id = p.paper_id
          AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))) AS authors
FROM paper p
JOIN session s ON s.session_id = p.session_id
JOIN edition e ON e.edition_id = s.edition_id
LEFT JOIN v_current_paper_jel j ON j.paper_id = p.paper_id;
CREATE UNIQUE INDEX IF NOT EXISTS mv_paper_facts_pk ON mv_paper_facts (paper_id);
CREATE INDEX IF NOT EXISTS mv_paper_facts_conf ON mv_paper_facts (edition_id);
-- JEL dimensions: let the JEL ranking RPCs range-scan instead of seq-scanning.
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_letter ON mv_paper_facts (jel_letter);
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_level2 ON mv_paper_facts (jel_level2);
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_code ON mv_paper_facts (jel_code);
CREATE INDEX IF NOT EXISTS mv_paper_facts_year ON mv_paper_facts (year);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_paper_institutions AS
SELECT DISTINCT pa.paper_id, am.institution_id
FROM v_approved_match am JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
WHERE am.institution_id IS NOT NULL
  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'));
CREATE UNIQUE INDEX IF NOT EXISTS mv_paper_institutions_pk
    ON mv_paper_institutions (paper_id, institution_id);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_global_jel_baseline AS
WITH graded AS (
    SELECT jel_letter, jel_level2, COUNT(*) AS n
    FROM mv_paper_facts WHERE jel_code IS NOT NULL GROUP BY 1, 2
),
total AS (SELECT SUM(n) AS n FROM graded)
SELECT 'level1' AS level, jel_letter AS code, NULL::text AS level2,
       SUM(n) AS papers,
       ROUND(SUM(n)::numeric / NULLIF((SELECT n FROM total), 0), 6) AS share
FROM graded GROUP BY jel_letter
UNION ALL
SELECT 'level2', jel_letter, jel_level2, n,
       ROUND(n::numeric / NULLIF((SELECT n FROM total), 0), 6)
FROM graded;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_institution_summary AS
SELECT
    i.institution_id, i.canonical_name, i.ror_id, i.ror_status, i.country,
    COUNT(DISTINCT pi.paper_id) AS papers,
    COUNT(*) AS appearances,
    COUNT(DISTINCT f.series_id) AS conferences
FROM institution i
JOIN mv_paper_institutions pi ON pi.institution_id = i.institution_id
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
GROUP BY i.institution_id;
CREATE UNIQUE INDEX IF NOT EXISTS mv_institution_summary_pk
    ON mv_institution_summary (institution_id);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_institution_top_conferences AS
SELECT institution_id, series_id, papers, share_of_institution FROM (
    SELECT
        pi.institution_id, f.series_id, COUNT(DISTINCT pi.paper_id) AS papers,
        ROUND(COUNT(DISTINCT pi.paper_id)::numeric /
              NULLIF(SUM(COUNT(DISTINCT pi.paper_id)) OVER (PARTITION BY pi.institution_id), 0), 6)
            AS share_of_institution,
        ROW_NUMBER() OVER (PARTITION BY pi.institution_id
                           ORDER BY COUNT(DISTINCT pi.paper_id) DESC, f.series_id) AS rank
    FROM mv_paper_institutions pi
    JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
    GROUP BY pi.institution_id, f.series_id
) ranked WHERE rank <= 10;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_institution_jel_profile AS
SELECT pi.institution_id, f.jel_letter, f.jel_level2, COUNT(DISTINCT f.paper_id) AS papers
FROM mv_paper_institutions pi
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
WHERE f.jel_code IS NOT NULL
GROUP BY pi.institution_id, f.jel_letter, f.jel_level2;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_conference_summary AS
SELECT
    e.edition_id, e.series_id, e.year, e.status,
    COUNT(DISTINCT f.paper_id) AS papers,
    COUNT(DISTINCT pi.institution_id) AS institutions,
    COUNT(*) FILTER (WHERE i.ror_id ~ 'ror.org') AS policy_papers
FROM edition e
LEFT JOIN mv_paper_facts f ON f.edition_id = e.edition_id
LEFT JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
LEFT JOIN institution i ON i.institution_id = pi.institution_id
GROUP BY e.edition_id;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_conference_top_institutions AS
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
    GROUP BY f.edition_id, pi.institution_id, i.canonical_name, i.country
) ranked WHERE rank <= 15;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_conference_jel_profile AS
SELECT edition_id, jel_letter, jel_level2, COUNT(*) AS papers
FROM mv_paper_facts WHERE jel_code IS NOT NULL
GROUP BY edition_id, jel_letter, jel_level2;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_jel_by_conference AS
SELECT
    f.jel_level2, f.edition_id, COUNT(*) AS papers,
    ROUND(COUNT(*)::numeric / NULLIF(t.total, 0), 6) AS share_of_conference
FROM mv_paper_facts f
JOIN (SELECT edition_id, COUNT(*) AS total FROM mv_paper_facts GROUP BY edition_id) t
    ON t.edition_id = f.edition_id
WHERE f.jel_code IS NOT NULL
GROUP BY f.jel_level2, f.edition_id, t.total;


-- Read-only serving role: the website (anon API) may select the approved views and
-- materialised aggregates, never the base tables directly.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'econconf_readonly') THEN
        CREATE ROLE econconf_readonly NOLOGIN;
    END IF;
END;
$$;
GRANT USAGE ON SCHEMA public TO econconf_readonly;
GRANT SELECT ON v_approved_match, v_institution_papers, v_institution_aliases,
    v_paper_author_institutions, v_paper_authors, v_edition_summaries,
    v_current_paper_jel TO econconf_readonly;
GRANT SELECT ON mv_global_jel_baseline, mv_institution_summary,
    mv_institution_top_conferences, mv_institution_jel_profile, mv_conference_summary,
    mv_conference_top_institutions, mv_conference_jel_profile, mv_jel_by_conference,
    mv_paper_facts, mv_paper_institutions, mv_current_paper_jel TO econconf_readonly;


-- Materialised aggregates are rebuilt by the pipeline, not the website.

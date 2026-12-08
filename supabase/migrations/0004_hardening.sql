-- Supabase serving schema, stage 4: advisor hardening.
--
-- Addresses the security-scan findings that are actually fixable without
-- weakening the intended public read API:
--   * function_search_path_mutable        -> pin trigger + trigram function paths
--   * extension_in_public                 -> move citext/pg_trgm/pg_net to `extensions`
--   * security_definer_view               -> public v_* views become SECURITY INVOKER
--                                            (anon gets SELECT on the academic base
--                                            tables; affiliation_match is RLS-limited
--                                            to approved rows)
--   * noisy base tables                   -> raw_file/extraction_run/audit_event/
--                                            schema_migration are no longer readable
-- The remaining materialized_view_in_api and *_security_definer_function_executable
-- warnings are the deliberate public read surface and are accepted/documented.

-- ---------------------------------------------------------------------------
-- Extensions belong in their own schema.
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;
ALTER EXTENSION citext SET SCHEMA extensions;
ALTER EXTENSION pg_trgm SET SCHEMA extensions;
-- pg_net is not relocatable; reinstall it directly into `extensions`.
DROP EXTENSION IF EXISTS pg_net;
CREATE EXTENSION pg_net WITH SCHEMA extensions;

-- Pin search_path on every function that could be affected.
ALTER FUNCTION reject_mutation() SET search_path = pg_catalog, public;
ALTER FUNCTION audit_change() SET search_path = pg_catalog, public;
ALTER FUNCTION search_entities(text, int) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION get_author_appearances(text, int) SET search_path = public, extensions, pg_temp;

-- ---------------------------------------------------------------------------
-- Public views run with the caller's rights (PG15+). RLS on the base tables is
-- the single source of truth, so the linter's definer-view ERROR is resolved.
-- ---------------------------------------------------------------------------
ALTER VIEW v_approved_match SET (security_invoker = true);
ALTER VIEW v_paper_authors SET (security_invoker = true);
ALTER VIEW v_paper_author_institutions SET (security_invoker = true);
ALTER VIEW v_institution_papers SET (security_invoker = true);
ALTER VIEW v_institution_aliases SET (security_invoker = true);
ALTER VIEW v_current_paper_jel SET (security_invoker = true);
ALTER VIEW v_edition_summaries SET (security_invoker = true);

-- The website may read the academic tables, but only approved affiliation rows.
GRANT SELECT ON series, series_alias, edition, session, paper, paper_author,
    paper_jel, institution, institution_alias, affiliation_match
    TO anon, authenticated;

-- Internal bookkeeping is no longer exposed through PostgREST.
REVOKE SELECT ON raw_file, extraction_run, audit_event, schema_migration
    FROM anon, authenticated;

DROP POLICY IF EXISTS affiliation_match_read ON affiliation_match;
CREATE POLICY affiliation_match_read ON affiliation_match
    FOR SELECT TO anon, authenticated
    USING (status IN ('auto', 'confirmed'));

-- ---------------------------------------------------------------------------
-- Resource limits for the public API roles.
-- ---------------------------------------------------------------------------
ALTER ROLE anon SET statement_timeout = '3s';
ALTER ROLE authenticated SET statement_timeout = '5s';
ALTER ROLE anon SET idle_in_transaction_session_timeout = '5s';
ALTER ROLE anon SET pgrst.db_max_rows = '1000';

-- ---------------------------------------------------------------------------
-- Alert token expiry + a coarse rate-limit bucket used by public Edge Functions.
-- ---------------------------------------------------------------------------
ALTER TABLE subscribers
    ADD COLUMN IF NOT EXISTS token_expires_at timestamptz NOT NULL
    DEFAULT (now() + interval '30 days');

CREATE TABLE IF NOT EXISTS rate_limits (
    bucket text NOT NULL,
    window_start timestamptz NOT NULL,
    count int NOT NULL DEFAULT 1,
    PRIMARY KEY (bucket, window_start)
);
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rate_limits FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

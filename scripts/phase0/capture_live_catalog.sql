-- Phase 0 live Supabase catalog capture (read-only).
--
-- Run from the repository root with psql:
--   mkdir -p supabase/baseline/live
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/phase0/capture_live_catalog.sql
--
-- Writes into supabase/baseline/live/ relative to the current directory.
-- It never writes to the database. The output is the source of truth for the
-- D1 port because the repo migrations have drifted from the live project.

\pset pager off
\pset format unaligned
\pset tuples_only on
\pset fieldsep '|'

\o supabase/baseline/live/01_extensions.txt
SELECT e.extname, e.extversion, n.nspname
FROM pg_extension e
JOIN pg_namespace n ON n.oid = e.extnamespace
ORDER BY e.extname;
\o

\o supabase/baseline/live/02_tables.txt
SELECT c.relname, c.relkind,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       c.reltuples::bigint AS approx_rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r','p','v','m','f')
ORDER BY c.relkind, c.relname;
\o

\o supabase/baseline/live/03_columns.txt
SELECT table_name, ordinal_position, column_name, data_type,
       udt_name, is_nullable, column_default, character_maximum_length,
       is_identity, is_generated, generation_expression
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY table_name, ordinal_position;
\o

\o supabase/baseline/live/04_constraints.txt
SELECT conrelid::regclass::text AS table_name, conname, contype,
       pg_get_constraintdef(oid), convalidated
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace
ORDER BY table_name, conname;
\o

\o supabase/baseline/live/05_indexes.txt
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
ORDER BY tablename, indexname;
\o

\o supabase/baseline/live/06_views.txt
SELECT c.relname, c.relkind, pg_get_viewdef(c.oid, true)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('v','m')
ORDER BY c.relkind, c.relname;
\o

\o supabase/baseline/live/07_functions.tsv
SELECT pg_get_functiondef(p.oid) AS definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prokind = 'f'
ORDER BY p.proname, p.oid::regprocedure::text;
\o

\o supabase/baseline/live/08_functions_meta.txt
SELECT p.oid::regprocedure::text AS signature,
       p.proname,
       p.prosecdef AS security_definer,
       p.provolatile,
       p.proconfig,
       p.proacl
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prokind = 'f'
ORDER BY p.proname, p.oid::regprocedure::text;
\o

-- Explicit capture of the consolidated edition bundle function missing from
-- supabase/migrations (referenced by web/lib/data.ts and granted in 0057).
\o supabase/baseline/live/get_conference_edition.sql
SELECT pg_get_functiondef(p.oid) || ';'
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'get_conference_edition'
ORDER BY p.oid::regprocedure::text;
\o

\o supabase/baseline/live/09_policies.txt
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;
\o

\o supabase/baseline/live/10_grants.txt
SELECT c.relname AS object,
       c.relkind,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC'
            ELSE pg_get_userbyid(a.grantee) END AS grantee,
       a.privilege_type,
       a.is_grantable
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) AS a
WHERE n.nspname = 'public'
  AND c.relkind IN ('r','p','v','m','S')
ORDER BY c.relname, grantee, a.privilege_type;
\o

\o supabase/baseline/live/11_function_grants.txt
SELECT p.oid::regprocedure::text AS signature,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC'
            ELSE pg_get_userbyid(a.grantee) END AS grantee,
       a.privilege_type
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
WHERE n.nspname = 'public' AND p.prokind = 'f'
ORDER BY signature, grantee;
\o

\o supabase/baseline/live/12_triggers.txt
SELECT tgrelid::regclass::text AS table_name,
       tgname,
       pg_get_triggerdef(t.oid) AS definition,
       t.tgenabled
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND NOT t.tgisinternal
ORDER BY table_name, tgname;
\o

\o supabase/baseline/live/13_cron_and_roles.txt
SELECT 'role_setting' AS kind, rolname, unnest(rolconfig) AS setting
FROM pg_roles
WHERE rolname IN ('anon', 'authenticated', 'service_role', 'postgres')
UNION ALL
SELECT 'cron.job', jobname, schedule || ' :: ' || command
FROM cron.job
ORDER BY 1, 2;
\o

\pset format aligned
\pset tuples_only off
\echo 'Live catalog written to supabase/baseline/live/'

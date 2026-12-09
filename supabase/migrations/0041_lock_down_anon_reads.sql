-- ---------------------------------------------------------------------------
-- 0041_lock_down_anon_reads — serve all reads from the server (service_role)
-- and strip the public API of any direct database access.
--
-- After this migration the browser's anon key can still reach the Supabase
-- gateway (required to call Edge Functions) but the `anon`/`authenticated`
-- roles have NO read access to any table, view, materialized view or RPC in the
-- `public` schema. A leaked anon key therefore cannot dump the dataset: every
-- request against /rest/v1/... returns 401/42501. All application reads now run
-- in Next.js server code with the service_role key (lib/supabase.ts).
--
-- Edge Functions use the service_role client (adminClient), so revoking anon
-- does not affect subscribe-alert / submit-correction / manage-alert.
--
-- Reversible: re-grant SELECT / EXECUTE to anon, authenticated.
-- ---------------------------------------------------------------------------

-- (1) Tables, views and materialized views: revoke SELECT (and any write) from
--     the public API roles, keep service_role + owners.
DO $$
DECLARE
    obj record;
BEGIN
    FOR obj IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r','v','m','f')          -- table, view, matview, foreign
    LOOP
        EXECUTE format(
            'REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',
            obj.relname);
        EXECUTE format(
            'GRANT SELECT ON TABLE public.%I TO service_role',
            obj.relname);
    END LOOP;
END;
$$;

-- (2) Sequences: revoke usage/select from the public API roles.
DO $$
DECLARE
    obj record;
BEGIN
    FOR obj IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S'
    LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM PUBLIC, anon, authenticated', obj.relname);
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO service_role', obj.relname);
    END LOOP;
END;
$$;

-- (3) Functions / RPCs: revoke EXECUTE from PUBLIC too (Postgres grants EXECUTE
--     to PUBLIC by default on every new function), keep service_role.
DO $$
DECLARE
    fn record;
BEGIN
    FOR fn IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prokind = 'f'
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
    END LOOP;
END;
$$;

-- (4) Ensure DEFAULT PRIVILEGES don't re-open access for future objects
--     created by the postgres role (e.g. rebuilt mv_* during a data reload).
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO service_role;

NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

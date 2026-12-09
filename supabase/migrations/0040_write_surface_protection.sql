-- ---------------------------------------------------------------------------
-- 0040_write_surface_protection — throttle the public write endpoints and drop
-- a stray write grant. Complements the Turnstile + honeypot + CORS checks
-- already in the Edge Functions; this is the durable server-side ceiling.
--
--   * bump_rate_limit(bucket, window_start): atomic "increment and return" on
--     the rate_limits table, callable only by service_role (the Edge Functions
--     use the admin client). Fixed-window counter keyed by
--     `<scope>:<window_start>`.
--   * Revoke INSERT/UPDATE/DELETE on series_cycle_ref from anon. RLS already
--     blocks writes (no write policy), but the grant had no business existing.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bump_rate_limit(p_bucket text, p_window_start timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    new_count integer;
BEGIN
    INSERT INTO rate_limits AS r (bucket, window_start, count)
    VALUES (p_bucket, p_window_start, 1)
    ON CONFLICT (bucket, window_start)
    DO UPDATE SET count = r.count + 1
    RETURNING r.count INTO new_count;
    RETURN new_count;
END;
$$;

REVOKE ALL ON FUNCTION bump_rate_limit(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bump_rate_limit(text, timestamptz) TO service_role;

-- Old windows never need to be kept; prune opportunistically on each call is
-- avoided (keeps the function cheap). Clean up manually or via pg_cron:
--   DELETE FROM rate_limits WHERE window_start < now() - interval '1 day';

REVOKE INSERT, UPDATE, DELETE ON series_cycle_ref FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';

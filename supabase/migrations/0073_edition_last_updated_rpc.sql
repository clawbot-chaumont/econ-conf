-- ---------------------------------------------------------------------------
-- 0073_edition_last_updated_rpc — one indexed read for the sitemap source.
--
-- The sitemap previously selected every row of raw_file and extraction_run to
-- compute a max timestamp per edition in JavaScript, which grows without bound.
-- This function returns (edition_id, last_updated) for every live (non-'gone')
-- edition using the same GREATEST(...) definition as get_conference_page, so
-- the web layer reads a compact, aggregate result instead of the full tables.
-- ---------------------------------------------------------------------------

-- NOTE ON THE INDEX: this is a plain (non-CONCURRENT) CREATE INDEX, which takes
-- an ACCESS EXCLUSIVE lock on extraction_run for the build and scans the whole
-- table. extraction_run is re-inserted on every reload and never pruned, so on a
-- future large table apply it in an idle window, or run it out-of-band as
-- `CREATE INDEX CONCURRENTLY extraction_run_edition_idx ON extraction_run (edition_id);`
-- (CONCURRENTLY cannot run inside a transaction block, so it must be its own
-- statement). At the time of writing the table is small (per-edition rows only),
-- so the lock is brief and IF NOT EXISTS makes a re-apply a no-op.
CREATE INDEX IF NOT EXISTS extraction_run_edition_idx ON extraction_run (edition_id);

CREATE OR REPLACE FUNCTION get_edition_last_updated()
RETURNS TABLE (edition_id text, last_updated timestamptz)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT e.edition_id,
           GREATEST(
               e.last_scanned_at::timestamptz,
               (SELECT max(rf.captured_at) FROM raw_file rf
                 WHERE rf.edition_id = e.edition_id),
               (SELECT max(xr.finished_at) FROM extraction_run xr
                 WHERE xr.edition_id = e.edition_id)) AS last_updated
    FROM edition e
    WHERE e.status <> 'gone';
$$;

REVOKE ALL ON FUNCTION get_edition_last_updated() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_last_updated() TO anon, authenticated;
NOTIFY pgrst, 'reload schema';

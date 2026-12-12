-- ---------------------------------------------------------------------------
-- Personalised alerts: follow institutions + Level-1 JEL letters.
--
-- The original alert system (0003) followed conference series and Level-2 JEL
-- codes for one institution. This migration extends the private `subscribers`
-- row to carry a *set* of institutions and a *set* of Level-1 JEL letters, and
-- adds a stable `manage_token` so a subscriber can edit preferences without a
-- login. The short-lived `token` stays the confirm/unsubscribe email link.
--
-- Reminder matching moves to the series' most recent *published* edition:
-- a followed institution or letter counts as "relevant" to an upcoming CFP when
-- it appeared in that series' latest programme, so reminders fire even though
-- the upcoming edition's programme is not published yet.
-- ---------------------------------------------------------------------------

ALTER TABLE subscribers
    ADD COLUMN IF NOT EXISTS institution_ids text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS jel_letters text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS manage_token text,
    ADD COLUMN IF NOT EXISTS source_page text;

-- A stable, non-expiring token for the preferences UI (returned by the verify
-- redirect as /alerts?token=<manage_token>). Backfill any existing rows.
CREATE UNIQUE INDEX IF NOT EXISTS subscribers_manage_token_key
    ON subscribers (manage_token)
    WHERE manage_token IS NOT NULL;

UPDATE subscribers
   SET manage_token = 'mg_' || replace(gen_random_uuid()::text, '-', '')
 WHERE manage_token IS NULL;

-- Normalise legacy shape: carry a previously-saved single institution into the
-- new array so pre-existing rows keep their intent (table is empty in practice).
UPDATE subscribers
   SET institution_ids = ARRAY[institution_id]
 WHERE institution_id IS NOT NULL
   AND institution_id <> ''
   AND (institution_ids IS NULL OR cardinality(institution_ids) = 0);

-- ---------------------------------------------------------------------------
-- RPC: relevance signals for the reminder engine.
--
-- For each edition whose CFP deadline is `p_target_date`, return the set of
-- institutions that published in the *latest published edition of the same
-- series* and the set of Level-1 JEL letters in that edition. A subscriber is
-- reminded when their followed institutions or letters intersect these sets.
--
-- SECURITY DEFINER, service_role only (the reminder function is the sole
-- caller). Without this, the function would need broad read grants it must not
-- have.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_alert_signals(p_target_date date)
RETURNS TABLE (
    edition_id text,
    series_id text,
    institution_ids text[],
    jel_letters text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH target AS (
        SELECT e.edition_id, e.series_id
        FROM edition e
        WHERE e.cfp_deadline = p_target_date
    ),
    -- The most recent edition of each series that actually has papers.
    latest AS (
        SELECT DISTINCT ON (f.series_id)
               f.series_id,
               f.edition_id
        FROM mv_paper_facts f
        WHERE f.series_id IN (SELECT t.series_id FROM target t)
        GROUP BY f.series_id, f.edition_id
        ORDER BY f.series_id, f.edition_id DESC
    ),
    inst AS (
        SELECT l.series_id,
               array_agg(DISTINCT pi.institution_id) AS institution_ids
        FROM latest l
        JOIN mv_paper_facts f ON f.edition_id = l.edition_id
        JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
        GROUP BY l.series_id
    ),
    jel AS (
        SELECT l.series_id,
               array_agg(DISTINCT p.jel_letter) AS jel_letters
        FROM latest l
        JOIN mv_conference_jel_profile p ON p.edition_id = l.edition_id
        WHERE p.jel_letter IS NOT NULL
        GROUP BY l.series_id
    )
    SELECT t.edition_id,
           t.series_id,
           COALESCE(inst.institution_ids, '{}'),
           COALESCE(jel.jel_letters, '{}')
    FROM target t
    LEFT JOIN inst ON inst.series_id = t.series_id
    LEFT JOIN jel ON jel.series_id = t.series_id;
$$;

REVOKE ALL ON FUNCTION get_alert_signals(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_alert_signals(date) TO service_role;

NOTIFY pgrst, 'reload schema';

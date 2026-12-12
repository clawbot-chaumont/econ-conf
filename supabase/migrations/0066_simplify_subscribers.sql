-- ---------------------------------------------------------------------------
-- 0066_simplify_subscribers — drop legacy columns superseded by the current
-- alerts design.
--
-- The alert model now follows at most one institution (institution_ids text[])
-- and one Level-1 JEL letter (jel_letters text[]), with a stable manage_token.
-- These older columns are written and read by nothing live (verified against the
-- edge functions + code) and only carried historical/abandoned shape:
--
--   subscribed_confs   – original "follow whole conferences" list (0003)
--   subscribed_jels    – original Level-2 code list (0003)
--   notify_new_year    – abandoned "new-year announcement" toggle (0003)
--   institution_id     – singular legacy institution (0010); use institution_ids
--   institution_name   – display copy of the above (0010); names resolved live
--   last_email_at      – never written; send state lives in send/reminder logic
--
-- institution_ids / jel_letters stay text[] NOT NULL DEFAULT '{}' — the single
-- selection is stored as a one-element array (see 0065).
-- ---------------------------------------------------------------------------

ALTER TABLE subscribers
    DROP COLUMN IF EXISTS subscribed_confs,
    DROP COLUMN IF EXISTS subscribed_jels,
    DROP COLUMN IF EXISTS notify_new_year,
    DROP COLUMN IF EXISTS institution_id,
    DROP COLUMN IF EXISTS institution_name,
    DROP COLUMN IF EXISTS last_email_at;

NOTIFY pgrst, 'reload schema';

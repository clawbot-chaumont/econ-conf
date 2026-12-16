-- ---------------------------------------------------------------------------
-- 0076_newsletter_flexible — additive newsletter preferences.
--
-- A subscriber can follow any combination of JEL codes, conferences,
-- institutions, authors and free-text keywords; no pairing is required.
-- Legacy columns (jel_letters / institution_ids) stay in place for the
-- deadline reminder engine and older clients, while the new columns hold the
-- full additive lists. Existing rows are backfilled once.
-- ---------------------------------------------------------------------------

ALTER TABLE subscribers
    ADD COLUMN IF NOT EXISTS jel_codes text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS conference_slugs text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS institution_slugs text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS author_queries text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS keywords text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS cadence text NOT NULL DEFAULT 'weekly';

DO $$
BEGIN
    ALTER TABLE subscribers
        ADD CONSTRAINT subscribers_cadence_check CHECK (cadence IN ('weekly', 'monthly'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

UPDATE subscribers
   SET jel_codes = jel_letters
 WHERE cardinality(jel_codes) = 0
   AND cardinality(jel_letters) > 0;

UPDATE subscribers
   SET institution_slugs = institution_ids
 WHERE cardinality(institution_slugs) = 0
   AND cardinality(institution_ids) > 0;

NOTIFY pgrst, 'reload schema';

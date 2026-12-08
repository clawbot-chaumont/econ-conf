-- ---------------------------------------------------------------------------
-- 0020_edition_acceptance_dates — track the full submission lifecycle so the
-- conference page can draw a CFP → acceptance → registration → event timeline.
--
-- `edition` already had cfp_deadline + registration_deadline; this adds the
-- acceptance announcement date and an explicit program-publication date, both
-- sourced from registry/conferences.yaml `administrative`.
-- ---------------------------------------------------------------------------

ALTER TABLE edition ADD COLUMN IF NOT EXISTS acceptance_date date;
ALTER TABLE edition ADD COLUMN IF NOT EXISTS program_publication date;

NOTIFY pgrst, 'reload schema';

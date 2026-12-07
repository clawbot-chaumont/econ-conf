-- 0003_institution_ror_status — flag whether an institution matched the ROR snapshot.
--
-- The local ROR snapshot is the reference. An affiliation that cannot be matched is
-- still kept as a local institution, but flagged `unmatched` so exports/apps can show
-- the provenance instead of silently dropping it.

ALTER TABLE institution ADD COLUMN ror_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (ror_status IN ('matched', 'unmatched'));

UPDATE institution SET ror_status = 'matched' WHERE ror_id IS NOT NULL;

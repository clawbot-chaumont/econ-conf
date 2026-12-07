\set ON_ERROR_STOP on
-- Fail loudly if referential integrity or coverage is wrong after load.
SELECT 'fk violation' AS check, conname FROM pg_constraint
WHERE contype = 'f' AND NOT convalidated;
DO $$
DECLARE orphans bigint;
BEGIN
    SELECT COUNT(*) INTO orphans FROM paper_author pa
        LEFT JOIN paper p ON p.paper_id = pa.paper_id WHERE p.paper_id IS NULL;
    IF orphans > 0 THEN RAISE EXCEPTION '% paper_author rows without a paper', orphans; END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 0065_alert_single_selection — cap alert preferences to one institution and
-- one Level-1 JEL letter.
--
-- The alert UX now lets a subscriber follow a single institution and a single
-- JEL field (0010/0061 allowed sets of each). Keep the stored arrays for shape
-- compatibility but enforce at most one element of each, so no client or edge
-- function can persist more than one.
--
-- institution_ids and jel_letters REMAIN text[] NOT NULL DEFAULT '{}' (lists).
-- A subscriber with one selection is stored as e.g. ARRAY['mit'] — never a
-- scalar and never NULL; an empty selection is the empty array '{}'.

-- The edge functions (subscribe-alert, alerts-preferences) already slice to 1;
-- this CHECK is the last line of defence at the storage layer.
-- ---------------------------------------------------------------------------

-- Trim any legacy multi-selection down to the first element before constraining.
UPDATE subscribers
   SET institution_ids = institution_ids[1:1]
 WHERE cardinality(institution_ids) > 1;

UPDATE subscribers
   SET jel_letters = jel_letters[1:1]
 WHERE cardinality(jel_letters) > 1;

ALTER TABLE subscribers
    DROP CONSTRAINT IF EXISTS subscribers_institution_ids_max1,
    DROP CONSTRAINT IF EXISTS subscribers_jel_letters_max1;

ALTER TABLE subscribers
    ADD CONSTRAINT subscribers_institution_ids_max1
        CHECK (cardinality(institution_ids) <= 1),
    ADD CONSTRAINT subscribers_jel_letters_max1
        CHECK (cardinality(jel_letters) <= 1);

NOTIFY pgrst, 'reload schema';

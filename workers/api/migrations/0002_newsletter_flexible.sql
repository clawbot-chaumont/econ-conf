-- Flexible additive newsletter preferences for the D1 alerts schema (mirrors
-- supabase/migrations/0076_newsletter_flexible.sql).
ALTER TABLE subscribers ADD COLUMN jel_codes TEXT NOT NULL DEFAULT '[]';
ALTER TABLE subscribers ADD COLUMN conference_slugs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE subscribers ADD COLUMN institution_slugs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE subscribers ADD COLUMN author_queries TEXT NOT NULL DEFAULT '[]';
ALTER TABLE subscribers ADD COLUMN keywords TEXT NOT NULL DEFAULT '[]';
ALTER TABLE subscribers ADD COLUMN cadence TEXT NOT NULL DEFAULT 'weekly';

UPDATE subscribers SET jel_codes = jel_letters WHERE jel_codes = '[]' AND jel_letters <> '[]';
UPDATE subscribers SET institution_slugs = institution_ids WHERE institution_slugs = '[]' AND institution_ids <> '[]';

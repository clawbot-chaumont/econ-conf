-- Revert 0001_listing_covering_indexes.sql. Only drops the indexes introduced
-- by that migration; existing table PRIMARY KEY indexes are untouched.

DROP INDEX IF EXISTS idx_paper_jel_sort_listing;
DROP INDEX IF EXISTS idx_paper_institution_sort_listing;
DROP INDEX IF EXISTS idx_paper_edition_sort_listing;

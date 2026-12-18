DROP TABLE IF EXISTS paper_filter_sort;
DROP INDEX IF EXISTS idx_paper_search_year;
DELETE FROM paper_listing_totals WHERE scope = 'year';

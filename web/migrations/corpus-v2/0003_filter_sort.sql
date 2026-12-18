-- JEL-filtered listings: drive the query from rows that already match, instead
-- of reading a whole conference or institution and testing paper_search.jel_code.
-- Idempotent. scripts/phase2/build_slim_v2.py runs this same file.
CREATE TABLE IF NOT EXISTS paper_filter_sort (
  scope TEXT NOT NULL,          -- 'edition' | 'institution'
  key TEXT NOT NULL,            -- edition_id | institution_slug
  jel_code TEXT NOT NULL,
  year INTEGER NOT NULL,
  edition_id TEXT NOT NULL,
  title TEXT NOT NULL,
  paper_rowid INTEGER NOT NULL,
  PRIMARY KEY (scope, key, jel_code, year, edition_id, title, paper_rowid)
) WITHOUT ROWID;

INSERT OR IGNORE INTO paper_filter_sort
  SELECT 'edition', s.edition_id, p.jel_code, s.year, s.edition_id, s.title, s.paper_rowid
  FROM paper_edition_sort s JOIN paper_search p ON p.id = s.paper_rowid
  WHERE p.jel_code IS NOT NULL;

INSERT OR IGNORE INTO paper_filter_sort
  SELECT 'institution', s.institution_slug, p.jel_code, s.year, s.edition_id, s.title, s.paper_rowid
  FROM paper_institution_sort s JOIN paper_search p ON p.id = s.paper_rowid
  WHERE p.jel_code IS NOT NULL;

-- /search filtered by year alone: page from the index, total precomputed.
CREATE INDEX IF NOT EXISTS idx_paper_search_year
  ON paper_search (year DESC, edition_id, title, id);
INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
  SELECT 'year', 'all', year, COUNT(*) FROM paper_search WHERE year IS NOT NULL GROUP BY year;

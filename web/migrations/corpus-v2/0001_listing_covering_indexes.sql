-- econ-conf-corpus-v2: covering indexes for the listing hot paths.
--
-- The three sort tables are WITHOUT ROWID tables whose PRIMARY KEY already has
-- the exact WHERE + ORDER BY shape used by the listing queries, so SQLite's
-- planner reports `USING PRIMARY KEY`. These named covering indexes make the
-- covering intent explicit (`USING COVERING INDEX`) and keep the plan stable if
-- the sort-table definitions are ever rebuilt.
--
-- Reversible: see 0001_listing_covering_indexes.down.sql.
-- Apply before deploying the query rewrite. Creating these indexes writes one
-- index row per paper per table (~73k rows total), so apply on a fresh D1 daily
-- write budget day (free tier: 100k rows written/day).

CREATE INDEX IF NOT EXISTS idx_paper_jel_sort_listing
  ON paper_jel_sort (jel_code, year DESC, edition_id, title, paper_rowid);

CREATE INDEX IF NOT EXISTS idx_paper_institution_sort_listing
  ON paper_institution_sort (institution_slug, year DESC, edition_id, title, paper_rowid);

CREATE INDEX IF NOT EXISTS idx_paper_edition_sort_listing
  ON paper_edition_sort (edition_id, year DESC, title, paper_rowid);

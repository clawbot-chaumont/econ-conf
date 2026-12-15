-- econ-conf-corpus-v2: precomputed listing totals.
--
-- Replaces the per-request `SELECT COUNT(*)` on the JEL / institution / edition
-- listing paths. Scope/key/year mirror the sort-table leading keys:
--   scope='jel'         key=jel_code              year=-9999 (all years) or the row year
--   scope='institution' key=institution_slug      year=-9999 (all years) or the row year
--   scope='edition'     key=edition_id            year=-9999 (all years) or the row year
--
-- The table is maintained by the publish pipeline alongside the sort tables
-- (web/scripts/phase2/build_slim_v2.py populates it on every rebuild). The
-- INSERT..SELECT below backfills it once for an existing database.
--
-- Reversible: see 0002_listing_totals.down.sql.

CREATE TABLE IF NOT EXISTS paper_listing_totals (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  year INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (scope, key, year)
) WITHOUT ROWID;

INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
SELECT 'jel', jel_code, -9999, COUNT(*) FROM paper_jel_sort GROUP BY jel_code;
INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
SELECT 'jel', jel_code, year, COUNT(*) FROM paper_jel_sort GROUP BY jel_code, year;

INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
SELECT 'institution', institution_slug, -9999, COUNT(*) FROM paper_institution_sort GROUP BY institution_slug;
INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
SELECT 'institution', institution_slug, year, COUNT(*) FROM paper_institution_sort GROUP BY institution_slug, year;

INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
SELECT 'edition', edition_id, -9999, COUNT(*) FROM paper_edition_sort GROUP BY edition_id;
INSERT OR REPLACE INTO paper_listing_totals (scope, key, year, n)
SELECT 'edition', edition_id, year, COUNT(*) FROM paper_edition_sort GROUP BY edition_id, year;

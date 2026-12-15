-- Phase 1 early validation: D1 SQLite capabilities needed by search_papers /
-- search_entities. Run against the D1 database once created:
--
--   npx wrangler d1 execute econ-conf-corpus --remote --file scripts/phase0/d1_fts_smoke.sql
--
-- Nothing here touches production tables. Each SELECT returns a diagnostic row.

-- 1. SQLite version / JSON1 availability.
SELECT 'sqlite_version' AS check, sqlite_version() AS value;

-- 2. FTS5 module availability (expect a result, not "no such module").
CREATE VIRTUAL TABLE IF NOT EXISTS __phase0_fts5_probe USING fts5(title, tokenize = 'unicode61');
DROP TABLE IF EXISTS __phase0_fts5_probe;
SELECT 'fts5_basic' AS check, 'ok' AS value;

-- 3. FTS5 trigram tokenizer (substring/typo candidate matching; requires 3+ chars).
CREATE VIRTUAL TABLE IF NOT EXISTS __phase0_fts5_trigram_probe USING fts5(title, tokenize = 'trigram');
INSERT INTO __phase0_fts5_trigram_probe(title) VALUES ('Monetary policy and inflation');
SELECT 'fts5_trigram_substring' AS check,
       COUNT(*) AS matches
FROM __phase0_fts5_trigram_probe
WHERE __phase0_fts5_trigram_probe MATCH 'monetary pol';
DROP TABLE IF EXISTS __phase0_fts5_trigram_probe;

-- 4. JSON functions (used to store array/jsonb-like RPC payloads).
SELECT 'json_group_array' AS check,
       json_group_array(x) AS value
FROM (SELECT 'A' AS x UNION ALL SELECT 'B');

-- 5. Accent-folded LIKE on a precomputed column (no SQLite unaccent extension).
SELECT 'accent_fold_like' AS check,
       ('aurelien espic' LIKE '%aurelien%' AND 'aurelien espic' LIKE '%espic%') AS value;

-- 6. UPSERT ... RETURNING and conflict-ignore support (alert_logs/rate_limits).
CREATE TABLE IF NOT EXISTS __phase0_upsert_probe (
  k TEXT PRIMARY KEY,
  n INTEGER NOT NULL
);
INSERT INTO __phase0_upsert_probe(k, n) VALUES ('a', 1)
  ON CONFLICT(k) DO UPDATE SET n = n + 1
  RETURNING k, n;
INSERT INTO __phase0_upsert_probe(k, n) VALUES ('a', 1)
  ON CONFLICT(k) DO NOTHING;
SELECT 'upsert_returning' AS check, n AS value FROM __phase0_upsert_probe WHERE k = 'a';
DROP TABLE IF EXISTS __phase0_upsert_probe;

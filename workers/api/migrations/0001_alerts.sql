-- User / write-side schema. Never touched by the corpus publish pipeline.
-- Stored in its own D1 database (DB_ALERTS), completely isolated from DB_CORPUS.
CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','unsubscribed')),
  token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  confirmed_at TEXT,
  unsubscribed_at TEXT,
  token_expires_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days')),
  institution_ids TEXT NOT NULL DEFAULT '[]',
  jel_letters TEXT NOT NULL DEFAULT '[]',
  manage_token TEXT,
  source_page TEXT,
  last_email_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS subscribers_email_key ON subscribers (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS subscribers_token_key ON subscribers (token);
CREATE UNIQUE INDEX IF NOT EXISTS subscribers_manage_token_key ON subscribers (manage_token);
CREATE INDEX IF NOT EXISTS subscribers_status_idx ON subscribers (status);

CREATE TABLE IF NOT EXISTS alert_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id TEXT NOT NULL,
  conference_id TEXT NOT NULL,
  cycle_year INTEGER NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  institution_id TEXT,
  UNIQUE (subscriber_id, conference_id, cycle_year)
);

CREATE TABLE IF NOT EXISTS correction_requests (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  entity_ref TEXT NOT NULL,
  requester_email TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS correction_requests_status_idx ON correction_requests (status);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT NOT NULL,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, window_start)
);

-- Admin dashboard (lib/adminInsights.ts). Mirrors SQLite schema v28.
-- presence: one row per browser (a random id kept on the device), refreshed by a heartbeat while
-- the site is open, for "live now". visitor_days: one row per browser per day, for daily actives.
-- app_installs: browsers that installed CinePulse as an app. audit_log: sign-ins and admin actions.
CREATE TABLE IF NOT EXISTS presence (
  visitor_id TEXT PRIMARY KEY,
  user_id TEXT,
  path TEXT,
  view TEXT,
  device TEXT,
  platform TEXT,
  standalone INTEGER NOT NULL DEFAULT 0,
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  pings INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_presence_last_seen ON presence(last_seen DESC);
CREATE TABLE IF NOT EXISTS visitor_days (
  day TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  user_id TEXT,
  PRIMARY KEY (day, visitor_id)
);
CREATE TABLE IF NOT EXISTS app_installs (
  visitor_id TEXT PRIMARY KEY,
  user_id TEXT,
  platform TEXT,
  device TEXT,
  source TEXT,
  installed_at BIGINT NOT NULL,
  last_open BIGINT NOT NULL,
  opens INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_app_installs_installed ON app_installs(installed_at DESC);
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT,
  actor_email TEXT,
  target TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);

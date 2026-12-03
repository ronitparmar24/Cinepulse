-- Admin dashboard (lib/adminInsights.ts) reads these by date; without indexes each was a full scan.
CREATE INDEX IF NOT EXISTS idx_analytics_events_created ON analytics_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_forecasts_created ON forecasts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follows_created ON follows(created_at DESC);

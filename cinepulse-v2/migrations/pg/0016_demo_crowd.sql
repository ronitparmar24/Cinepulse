-- Demo crowd (lib/demoCrowd.ts): sample members an admin can seed and remove. They are always
-- labelled "Demo" in the UI, cannot sign in, and are excluded from real-member stats, emails,
-- the sitemap and the main leaderboard. Mirrors SQLite schema v27.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_users_is_demo ON users(is_demo);

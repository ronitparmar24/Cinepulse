-- Admin console (lib/adminConsole.ts): an admin can suspend a member. A suspended member can't
-- sign in and their existing sessions stop working until they are unsuspended. Mirrors SQLite v30.
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_reviews_hidden ON reviews(hidden_at);

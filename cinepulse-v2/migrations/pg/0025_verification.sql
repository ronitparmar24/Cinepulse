-- Verified members (blue tick): requests, decisions and when the tick was given; plus private notes
-- admins keep about a member. Mirrors SQLite v35.
ALTER TABLE users ADD COLUMN IF NOT EXISTS verified_at TEXT;
CREATE INDEX IF NOT EXISTS idx_users_verified ON users(id) WHERE is_verified = 1;
CREATE TABLE IF NOT EXISTS verification_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  statement TEXT NOT NULL,
  link TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  recheck INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_verification_one_pending ON verification_requests(user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_verification_status ON verification_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_verification_user ON verification_requests(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS admin_notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id TEXT,
  author_email TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_notes_user ON admin_notes(user_id, created_at DESC);
-- Only the app's own connection (the table owner) reads these; Supabase's public API must not.
ALTER TABLE verification_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_notes ENABLE ROW LEVEL SECURITY;

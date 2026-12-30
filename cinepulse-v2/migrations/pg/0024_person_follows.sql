-- Follow cast & crew: who follows whom, the last known filmography of each followed person (so new
-- projects can be spotted), and which project was announced to which member. Mirrors SQLite v34.
CREATE TABLE IF NOT EXISTS people_watch (
  person_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  profile_path TEXT,
  department TEXT,
  known_json TEXT NOT NULL DEFAULT '[]',
  projects_json TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS person_follows (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people_watch(person_id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_person_follows_person ON person_follows(person_id);
CREATE TABLE IF NOT EXISTS person_alerts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  person_name TEXT NOT NULL,
  title_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, title_id)
);

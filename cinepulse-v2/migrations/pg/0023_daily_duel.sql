-- Daily Box-Office Duel: one row per member per day with their answers (round -> 'a' | 'b'),
-- the score so far and when they finished. Streaks and the friends board are read from here.
-- Mirrors SQLite v33.
CREATE TABLE IF NOT EXISTS duel_plays (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  answers_json TEXT NOT NULL DEFAULT '{}',
  score INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_duel_plays_day ON duel_plays(day, score DESC);

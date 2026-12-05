-- Indexes for queries that run on every title page or profile, found scanning whole tables:
--   community calls for a title (getPulse, contrarian, chat tools) filter forecasts by title_id;
--   a title's reviews filter by title_id and sort by newest; profile URLs match usernames
--   case-insensitively (LOWER(username) = LOWER(?)), which the plain username index can't serve.
-- Mirrors SQLite v32.
CREATE INDEX IF NOT EXISTS idx_forecasts_title ON forecasts(title_id, choice);
CREATE INDEX IF NOT EXISTS idx_reviews_title_created ON reviews(title_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username));

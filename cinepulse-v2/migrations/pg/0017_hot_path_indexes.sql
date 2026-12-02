-- Indexes for the reads that were timing out under load (each was a full-table scan per request):
--  * notifications, always read newest-first for one member;
--  * library by title, for the title snapshot attached to trending films / reviews / bookmarks;
--  * interest_feedback by title, for the "N people are interested" count on every poster.
CREATE INDEX IF NOT EXISTS idx_notifications_user_recent ON notifications(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_library_title ON library(title_id);
CREATE INDEX IF NOT EXISTS idx_interest_feedback_title_signal ON interest_feedback(title_id, signal);

-- Admin audit log: sign-ins that happened before the log existed, or whose entry was lost (the
-- entry used to be written after the response, which Vercel can freeze before it runs), are
-- recovered from the sessions table. One entry per session, timestamped when it was created.
-- AI and demo-crowd accounts are left out. The id is derived from the session, so this never
-- duplicates. Mirrors SQLite v31.
INSERT INTO audit_log (id, category, action, actor_id, actor_email, target, detail_json, created_at)
SELECT 'bf-' || SUBSTR(s.token_hash, 1, 32), 'account', 'sign_in', s.user_id, u.email, NULL, '{"recovered":true}', s.created_at
FROM sessions s JOIN users u ON u.id = s.user_id
WHERE COALESCE(u.is_ai, 0) = 0 AND COALESCE(u.is_demo, 0) = 0
ON CONFLICT (id) DO NOTHING;

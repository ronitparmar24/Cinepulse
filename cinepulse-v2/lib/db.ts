import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import defaultSeedPersonas from '../data/seed-personas.json';
import defaultAiPersonas from '../data/ai-personas.json';
import type { Database, Queryable } from './db/client';
import { sqliteDatabase, postgresDatabase } from './db/drivers';
import { isPostgresUrl, normalizeDatabaseUrl } from './dbUrl';

export type { Database, Queryable } from './db/client';

let database: Database | undefined;
let sqliteConnection: DatabaseSync | undefined;

/** The schema version understood by this application. */
export const CURRENT_SCHEMA_VERSION = 35;
const MAINTENANCE_BATCH_SIZE = 100;
const CACHE_LIMIT = 500;

function schemaVersion(d: DatabaseSync): number {
  const row = d.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

function createV1Schema(d: DatabaseSync): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS library (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title_id TEXT NOT NULL, title_json TEXT NOT NULL, status TEXT NOT NULL,
      rating INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY(user_id, title_id)
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title_id TEXT NOT NULL, title_name TEXT NOT NULL, body TEXT NOT NULL,
      rating INTEGER, spoiler INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(user_id, title_id)
    );
    CREATE INDEX IF NOT EXISTS reviews_created_idx ON reviews(created_at DESC);
    CREATE TABLE IF NOT EXISTS forecasts (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title_id TEXT NOT NULL, choice TEXT NOT NULL, confidence INTEGER NOT NULL,
      reason TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(user_id, title_id)
    );
    CREATE TABLE IF NOT EXISTS forecast_events (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title_id TEXT NOT NULL, choice TEXT NOT NULL, confidence INTEGER NOT NULL,
      reason TEXT NOT NULL, created_at TEXT NOT NULL, first_submission INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS forecast_events_title_idx ON forecast_events(title_id, created_at);
    CREATE TABLE IF NOT EXISTS api_cache (
      cache_key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS api_cache_expires_idx ON api_cache(expires_at);
    CREATE TABLE IF NOT EXISTS email_verifications (
      email TEXT PRIMARY KEY COLLATE NOCASE,
      code_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
}

function hasColumn(d: DatabaseSync, table: string, column: string): boolean {
  const columns = d.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[];
  return columns.some((item) => item.name === column);
}

/** Apply one-way, additive migrations. The caller owns the transaction. */
function migrate(d: DatabaseSync): void {
  const existing = schemaVersion(d);
  if (existing > CURRENT_SCHEMA_VERSION) {
    throw new Error(`Unsupported database schema version ${existing}; this application supports up to ${CURRENT_SCHEMA_VERSION}`);
  }

  d.exec('BEGIN IMMEDIATE');
  try {
    let version = existing;
    if (version < 1) {
      createV1Schema(d);
      d.exec('PRAGMA user_version = 1');
      version = 1;
    }
    if (version < 2) {
      // v2 preserves catalog snapshots at the time a forecast/library item was
      // saved. Existing rows receive NULL and remain valid legacy records.
      if (!hasColumn(d, 'forecast_events', 'release_date')) {
        d.exec('ALTER TABLE forecast_events ADD COLUMN release_date TEXT');
      }
      if (!hasColumn(d, 'forecasts', 'title_json')) {
        d.exec('ALTER TABLE forecasts ADD COLUMN title_json TEXT');
      }
      d.exec('PRAGMA user_version = 2');
      version = 2;
    }
    if (version < 3) {
      // v3 adds only bounded-maintenance indexes. No existing rows or IDs are
      // rewritten, and the statements are safe to repeat on interrupted v2
      // installations.
      d.exec(`
        CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
        CREATE INDEX IF NOT EXISTS library_user_updated_idx ON library(user_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS api_cache_expiry_idx ON api_cache(expires_at);
      `);
      d.exec('PRAGMA user_version = 3');
      version = 3;
    }
    if (version < 4) {
      // v4 adds a prediction_cache table for storing AI model outputs.
      // TTL-based; cleaned on each maintenance pass.
      d.exec(`
        CREATE TABLE IF NOT EXISTS prediction_cache (
          title_id TEXT PRIMARY KEY,
          model_version TEXT NOT NULL,
          result_json TEXT NOT NULL,
          computed_at TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS prediction_cache_expiry_idx ON prediction_cache(expires_at);
      `);
      d.exec('PRAGMA user_version = 4');
      version = 4;
    }
    if (version < 5) {
      // v5 adds the Public Profiles & Social Layer
      if (!hasColumn(d, 'users', 'username')) {
        d.exec('ALTER TABLE users ADD COLUMN username TEXT COLLATE NOCASE');
      }
      if (!hasColumn(d, 'users', 'display_name')) {
        d.exec('ALTER TABLE users ADD COLUMN display_name TEXT');
      }
      if (!hasColumn(d, 'users', 'bio')) {
        d.exec('ALTER TABLE users ADD COLUMN bio TEXT');
      }
      if (!hasColumn(d, 'users', 'avatar_url')) {
        d.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT');
      }
      if (!hasColumn(d, 'users', 'profile_visibility')) {
        d.exec("ALTER TABLE users ADD COLUMN profile_visibility TEXT DEFAULT 'public'");
      }
      if (!hasColumn(d, 'users', 'is_verified')) {
        d.exec('ALTER TABLE users ADD COLUMN is_verified BOOLEAN DEFAULT 0');
      }
      if (!hasColumn(d, 'users', 'favorite_title_ids')) {
        d.exec("ALTER TABLE users ADD COLUMN favorite_title_ids TEXT DEFAULT '[]'");
      }

      // Backfill existing users with unique usernames
      const existingUsers = d.prepare('SELECT id, name, email, username FROM users').all() as any[];
      const takenUsernames = new Set<string>();
      for (const u of existingUsers) {
        if (!u.username) {
          let base = (u.name ? u.name.toLowerCase().replace(/[^a-z0-9_]/g, '') : '') || (u.email ? u.email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '') : 'cinephile');
          if (base.length < 3) base = 'user_' + base;
          let candidate = base;
          let counter = 1;
          while (takenUsernames.has(candidate)) {
            candidate = `${base}${counter++}`;
          }
          takenUsernames.add(candidate);
          d.prepare('UPDATE users SET username = ?, display_name = COALESCE(display_name, ?) WHERE id = ?').run(candidate, u.name || candidate, u.id);
        } else {
          takenUsernames.add(u.username.toLowerCase());
        }
      }

      d.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users(username COLLATE NOCASE);

        CREATE TABLE IF NOT EXISTS follows (
          follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'accepted',
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (follower_id, followee_id),
          CHECK (follower_id != followee_id)
        );
        CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id, status);
        CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id, status);

        CREATE TABLE IF NOT EXISTS privacy_settings (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          watchlist_visibility TEXT DEFAULT 'public',
          diary_visibility TEXT DEFAULT 'public',
          ratings_visibility TEXT DEFAULT 'public',
          reviews_visibility TEXT DEFAULT 'public',
          predictions_visibility TEXT DEFAULT 'public',
          activity_visibility TEXT DEFAULT 'followers_only',
          show_in_search BOOLEAN DEFAULT 1,
          allow_activity_from TEXT DEFAULT 'everyone'
        );

        CREATE TABLE IF NOT EXISTS activity_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          metadata TEXT,
          visibility TEXT NOT NULL DEFAULT 'public',
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_activity_user_time ON activity_events(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_events(created_at DESC);

        CREATE TABLE IF NOT EXISTS likes (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (user_id, target_type, target_id)
        );
        CREATE INDEX IF NOT EXISTS idx_likes_target ON likes(target_type, target_id);

        CREATE TABLE IF NOT EXISTS comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          deleted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_comments_target ON comments(target_type, target_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS blocks (
          blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (blocker_id, blocked_id),
          CHECK (blocker_id != blocked_id)
        );
        CREATE INDEX IF NOT EXISTS idx_blocks_blocker ON blocks(blocker_id);
        CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);

        CREATE TABLE IF NOT EXISTS user_lists (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT,
          is_ranked BOOLEAN DEFAULT 0,
          visibility TEXT DEFAULT 'public',
          items_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_user_lists_user ON user_lists(user_id);

        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          target_type TEXT,
          target_id TEXT,
          read_at TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, read_at);

        INSERT OR IGNORE INTO privacy_settings (user_id) SELECT id FROM users;
      `);

      d.exec('PRAGMA user_version = 5');
      version = 5;
    }
    if (version < 6) {
      d.exec(`
        CREATE TABLE IF NOT EXISTS analytics_events (
          id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          user_id TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_analytics_events_type ON analytics_events(event_type, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_analytics_events_user ON analytics_events(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS movie_night_sessions (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          host_user_id TEXT,
          constraints_json TEXT NOT NULL,
          candidates_json TEXT NOT NULL DEFAULT '[]',
          votes_json TEXT NOT NULL DEFAULT '{}',
          participants_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_movie_night_code ON movie_night_sessions(code);

        CREATE TABLE IF NOT EXISTS circles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          join_code TEXT UNIQUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS circle_members (
          circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE,
          user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          role TEXT DEFAULT 'member',
          joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (circle_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS circle_watchlist (
          circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (circle_id, title_id)
        );
        CREATE TABLE IF NOT EXISTS circle_picks (
          id TEXT PRIMARY KEY,
          circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE,
          week_of DATE NOT NULL,
          title_id TEXT,
          candidates_json TEXT DEFAULT '[]',
          votes_json TEXT DEFAULT '{}',
          decided_at TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_circle_picks_circle ON circle_picks(circle_id, week_of DESC);
      `);
      d.exec('PRAGMA user_version = 6');
      version = 6;
    }
    if (version < 7) {
      // v7 adds Social Enhancements: list bookmarks, taste tags, mutes, pinned lists, user banner
      if (!hasColumn(d, 'users', 'banner_url')) {
        d.exec('ALTER TABLE users ADD COLUMN banner_url TEXT');
      }
      d.exec(`
        CREATE TABLE IF NOT EXISTS list_bookmarks (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          list_id TEXT NOT NULL REFERENCES user_lists(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (user_id, list_id)
        );
        CREATE INDEX IF NOT EXISTS idx_list_bookmarks_user ON list_bookmarks(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_list_bookmarks_list ON list_bookmarks(list_id);

        CREATE TABLE IF NOT EXISTS taste_tags (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          score REAL NOT NULL DEFAULT 1.0,
          computed_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (user_id, tag)
        );
        CREATE INDEX IF NOT EXISTS idx_taste_tags_user ON taste_tags(user_id, score DESC);

        CREATE TABLE IF NOT EXISTS mutes (
          muter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          muted_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (muter_id, muted_id),
          CHECK (muter_id != muted_id)
        );
        CREATE INDEX IF NOT EXISTS idx_mutes_muter ON mutes(muter_id);

        CREATE TABLE IF NOT EXISTS pinned_lists (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          list_id TEXT NOT NULL REFERENCES user_lists(id) ON DELETE CASCADE,
          pin_order INTEGER NOT NULL DEFAULT 0,
          pinned_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (user_id, list_id)
        );
        CREATE INDEX IF NOT EXISTS idx_pinned_lists_user ON pinned_lists(user_id, pin_order ASC);
      `);
      d.exec('PRAGMA user_version = 7');
      version = 7;
    }
    if (version < 8) {
      // v8 adds synthetic community seed isolation column
      if (!hasColumn(d, 'users', 'is_seed')) {
        d.exec('ALTER TABLE users ADD COLUMN is_seed INTEGER NOT NULL DEFAULT 0');
      }
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_users_is_seed ON users(is_seed);
      `);
      d.exec('PRAGMA user_version = 8');
      version = 8;
    }
    if (version < 9) {
      // v9 adds title_ids column to user_lists for the social list feature.
      // The original schema used items_json; lists.ts was written expecting title_ids.
      // We add the column and backfill from items_json so both paths work.
      if (!hasColumn(d, 'user_lists', 'title_ids')) {
        d.exec(`ALTER TABLE user_lists ADD COLUMN title_ids TEXT`);
        // Backfill title_ids from items_json for any existing rows
        d.exec(`UPDATE user_lists SET title_ids = items_json WHERE title_ids IS NULL AND items_json IS NOT NULL`);
      }
      // Also add 'name' as an alias-aware column if needed (user_lists uses 'title')
      // lists.ts inserts into 'name' but the schema column is 'title'. We add 'name'
      // to avoid breakage, while keeping 'title' as the canonical column.
      if (!hasColumn(d, 'user_lists', 'name')) {
        d.exec(`ALTER TABLE user_lists ADD COLUMN name TEXT`);
        // Backfill name from title for existing rows
        d.exec(`UPDATE user_lists SET name = title WHERE name IS NULL`);
      }
      d.exec('PRAGMA user_version = 9');
      version = 9;
    }
    if (version < 10) {
      // v10 adds hype_snapshots table for point-in-time pre-release signals (Track L).
      // Idempotent via unique (title_id, date(taken_at)) index.
      d.exec(`
        CREATE TABLE IF NOT EXISTS hype_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title_id TEXT NOT NULL,
          taken_at TEXT NOT NULL,
          wiki_views_7d INTEGER,
          wiki_slope REAL,
          yt_views INTEGER,
          yt_likes INTEGER,
          yt_comments INTEGER,
          tmdb_popularity REAL,
          tmdb_vote_count INTEGER,
          trakt_watchers INTEGER,
          reddit_mentions INTEGER,
          source_flags TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS hype_snapshots_title_date
          ON hype_snapshots(title_id, date(taken_at));
        CREATE INDEX IF NOT EXISTS hype_snapshots_title_idx
          ON hype_snapshots(title_id, taken_at);
      `);
      d.exec('PRAGMA user_version = 10');
      version = 10;
    }
    if (version < 11) {
      // v11 adds AI community persona columns, memory, queue, and audit log (Tracks S, T, V, X)
      if (!hasColumn(d, 'users', 'is_ai')) {
        d.exec('ALTER TABLE users ADD COLUMN is_ai INTEGER NOT NULL DEFAULT 0');
      }
      if (!hasColumn(d, 'users', 'ai_persona_id')) {
        d.exec('ALTER TABLE users ADD COLUMN ai_persona_id TEXT');
      }
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_users_is_ai ON users(is_ai);
        CREATE INDEX IF NOT EXISTS idx_users_ai_persona ON users(ai_persona_id);

        CREATE TABLE IF NOT EXISTS ai_persona_memory (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          persona_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          subject TEXT NOT NULL,
          content TEXT NOT NULL,
          weight REAL NOT NULL DEFAULT 1.0,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_persona_memory_lookup ON ai_persona_memory(persona_id, subject);
        CREATE INDEX IF NOT EXISTS idx_ai_persona_memory_recency ON ai_persona_memory(persona_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS ai_content_queue (
          id TEXT PRIMARY KEY,
          persona_id TEXT NOT NULL,
          action TEXT NOT NULL,
          target_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          not_before TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'ready',
          quality_score REAL NOT NULL DEFAULT 1.0,
          rejection_reason TEXT,
          tick_id TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          published_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ai_queue_status_time ON ai_content_queue(status, not_before);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_queue_idempotency ON ai_content_queue(persona_id, action, target_id, tick_id);

        CREATE TABLE IF NOT EXISTS ai_activity_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tick_id TEXT NOT NULL,
          persona_id TEXT NOT NULL,
          action TEXT NOT NULL,
          target_id TEXT,
          reason_code TEXT,
          provider TEXT NOT NULL DEFAULT 'template',
          model TEXT,
          draft_id TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_activity_log_tick ON ai_activity_log(tick_id);
        CREATE INDEX IF NOT EXISTS idx_ai_activity_log_time ON ai_activity_log(created_at DESC);
      `);
      d.exec('PRAGMA user_version = 11');
      version = 11;
    }
    if (version < 12) {
      // v12 adds chat threads, messages, and rate limit tables
      d.exec(`
        CREATE TABLE IF NOT EXISTS chat_threads (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_chat_threads_user ON chat_threads(user_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS chat_messages (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          tool_json TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          feedback TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_chat_messages_thread ON chat_messages(thread_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS chat_daily_usage (
          key TEXT PRIMARY KEY,
          day TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS chat_minute_limits (
          ip TEXT PRIMARY KEY,
          minute INTEGER NOT NULL,
          count INTEGER NOT NULL DEFAULT 1
        );
      `);
      d.exec('PRAGMA user_version = 12');
      version = 12;
    }
    if (version < 13) {
      // v13 adds interest feedback loop, audit events, and learned user affinity
      d.exec(`
        CREATE TABLE IF NOT EXISTS interest_feedback (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          signal TEXT NOT NULL CHECK(signal IN ('interested', 'not_interested', 'already_seen', 'snooze')),
          reason TEXT CHECK(reason IS NULL OR reason IN ('not_my_genre', 'too_violent', 'seen_it', 'not_into_actor_director', 'language', 'too_long', 'other')),
          surface TEXT NOT NULL DEFAULT 'discovery',
          title_json TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (user_id, title_id)
        );
        CREATE INDEX IF NOT EXISTS idx_interest_feedback_user_signal ON interest_feedback(user_id, signal);
        CREATE INDEX IF NOT EXISTS idx_interest_feedback_user_updated ON interest_feedback(user_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS interest_feedback_events (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('set', 'undo', 'update')),
          previous_signal TEXT,
          new_signal TEXT,
          previous_reason TEXT,
          new_reason TEXT,
          surface TEXT,
          created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
        );
        CREATE INDEX IF NOT EXISTS idx_interest_feedback_events_user ON interest_feedback_events(user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS user_affinity (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          feature_type TEXT NOT NULL CHECK(feature_type IN ('genre', 'director', 'actor', 'language', 'decade', 'runtime_bucket', 'keyword', 'media_type')),
          feature_value TEXT NOT NULL,
          weight REAL NOT NULL DEFAULT 0.0,
          updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
          PRIMARY KEY (user_id, feature_type, feature_value)
        );
        CREATE INDEX IF NOT EXISTS idx_user_affinity_user_weight ON user_affinity(user_id, weight DESC);
        CREATE INDEX IF NOT EXISTS idx_user_affinity_user_type ON user_affinity(user_id, feature_type);
      `);
      d.exec('PRAGMA user_version = 13');
      version = 13;
    }
    if (version < 14) {
      // v14: spoiler reveals (previously created on demand by lib/social/activity.ts).
      d.exec(`
        CREATE TABLE IF NOT EXISTS revealed_spoilers (
          user_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (user_id, target_id)
        );
      `);
      d.exec('PRAGMA user_version = 14');
      version = 14;
    }
    if (version < 15) {
      // v15: shared write rate-limit windows (lib/auth/writeLimit.ts).
      d.exec(`
        CREATE TABLE IF NOT EXISTS rate_limits (
          key TEXT PRIMARY KEY,
          window_start INTEGER NOT NULL,
          count INTEGER NOT NULL DEFAULT 0
        );
      `);
      d.exec('PRAGMA user_version = 15');
      version = 15;
    }
    if (version < 16) {
      // v16: dated diary entries (rewatches are separate rows); backfilled from watched library rows.
      d.exec(`
        CREATE TABLE IF NOT EXISTS diary_entries (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          title_json TEXT,
          watched_on TEXT NOT NULL,
          rating REAL,
          rewatch INTEGER NOT NULL DEFAULT 0,
          liked INTEGER NOT NULL DEFAULT 0,
          tags TEXT,
          note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_diary_user_date ON diary_entries(user_id, watched_on DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_diary_title ON diary_entries(title_id);
        INSERT INTO diary_entries (id, user_id, title_id, title_json, watched_on, rating, rewatch, liked, created_at, updated_at)
        SELECT 'lib:' || user_id || ':' || title_id, user_id, title_id, title_json, substr(updated_at, 1, 10), rating, 0, 0, updated_at, updated_at
        FROM library WHERE status = 'watched'
        ON CONFLICT DO NOTHING;
      `);
      d.exec('PRAGMA user_version = 16');
      version = 16;
    }
    if (version < 17) {
      // v17: release-day reminders and per-member notification preferences (lib/reminders.ts).
      d.exec(`
        CREATE TABLE IF NOT EXISTS release_reminders (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          title_json TEXT NOT NULL,
          release_date TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'manual',
          created_at TEXT NOT NULL,
          notified_at TEXT,
          PRIMARY KEY(user_id, title_id)
        );
        CREATE INDEX IF NOT EXISTS idx_release_reminders_due ON release_reminders(notified_at, release_date);
        CREATE TABLE IF NOT EXISTS notification_prefs (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          watchlist_reminders INTEGER NOT NULL DEFAULT 1,
          email_reminders INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
      `);
      d.exec('PRAGMA user_version = 17');
      version = 17;
    }
    if (version < 18) {
      // v18: the streaming services each member subscribes to (lib/userServices.ts).
      d.exec(`
        CREATE TABLE IF NOT EXISTS user_services (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          services TEXT NOT NULL DEFAULT '[]',
          updated_at TEXT NOT NULL
        );
      `);
      d.exec('PRAGMA user_version = 18');
      version = 18;
    }
    if (version < 19) {
      // v19: yearly watch goals (lib/goals.ts) and community reports with hidden content (lib/moderation.ts).
      d.exec(`
        CREATE TABLE IF NOT EXISTS user_goals (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          year INTEGER NOT NULL,
          target INTEGER NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY(user_id, year)
        );
        CREATE TABLE IF NOT EXISTS content_reports (
          id TEXT PRIMARY KEY,
          reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          note TEXT,
          created_at TEXT NOT NULL,
          resolved_at TEXT,
          resolution TEXT,
          UNIQUE(reporter_id, target_type, target_id)
        );
        CREATE INDEX IF NOT EXISTS idx_content_reports_open ON content_reports(resolved_at, target_type, target_id);
      `);
      if (!hasColumn(d, 'reviews', 'hidden_at')) d.exec('ALTER TABLE reviews ADD COLUMN hidden_at TEXT');
      if (!hasColumn(d, 'comments', 'hidden_at')) d.exec('ALTER TABLE comments ADD COLUMN hidden_at TEXT');
      d.exec('PRAGMA user_version = 19');
      version = 19;
    }
    if (version < 20) {
      // v20: Movie Night rooms with live voting and synced watch parties (lib/movieRoom.ts).
      d.exec(`
        CREATE TABLE IF NOT EXISTS movie_rooms (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          host_user_id TEXT,
          data TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_movie_rooms_expires ON movie_rooms(expires_at);
      `);
      d.exec('PRAGMA user_version = 20');
      version = 20;
    }
    if (version < 21) {
      // v21: announcement emails (one row per campaign and member) and the "product news" preference.
      d.exec(`
        CREATE TABLE IF NOT EXISTS email_campaign_sends (
          campaign TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          email TEXT NOT NULL,
          token TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL,
          error TEXT,
          sent_at TEXT NOT NULL,
          PRIMARY KEY(campaign, user_id)
        );
      `);
      if (!hasColumn(d, 'notification_prefs', 'product_updates')) d.exec('ALTER TABLE notification_prefs ADD COLUMN product_updates INTEGER NOT NULL DEFAULT 1');
      d.exec('PRAGMA user_version = 21');
      version = 21;
    }
    if (version < 22) {
      // v22: replies on comments (one level, like most social apps).
      if (!hasColumn(d, 'comments', 'parent_id')) d.exec('ALTER TABLE comments ADD COLUMN parent_id INTEGER');
      d.exec('CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id)');
      d.exec('PRAGMA user_version = 22');
      version = 22;
    }
    if (version < 23) {
      // v23: TV episode tracking (lib/episodes.ts): one row per watched episode, optionally rated.
      d.exec(`
        CREATE TABLE IF NOT EXISTS episode_progress (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          season INTEGER NOT NULL,
          episode INTEGER NOT NULL,
          watched_at TEXT NOT NULL,
          rating REAL,
          PRIMARY KEY(user_id, title_id, season, episode)
        );
        CREATE INDEX IF NOT EXISTS idx_episode_progress_user_watched ON episode_progress(user_id, watched_at DESC);
      `);
      d.exec('PRAGMA user_version = 23');
      version = 23;
    }
    if (version < 24) {
      // v24: "Now on your services" alerts (lib/streamingAlerts.ts). One row per member, title and
      // service once announced (or recorded silently as the baseline); provider_id '*' marks that the
      // title was checked and which services the member had then (checked_services, JSON).
      d.exec(`
        CREATE TABLE IF NOT EXISTS streaming_alerts (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title_id TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          provider_name TEXT,
          title_json TEXT,
          checked_services TEXT,
          baseline INTEGER NOT NULL DEFAULT 0,
          notified_at TEXT NOT NULL,
          PRIMARY KEY(user_id, title_id, provider_id)
        );
        CREATE INDEX IF NOT EXISTS idx_streaming_alerts_checked ON streaming_alerts(provider_id, notified_at);
      `);
      d.exec('PRAGMA user_version = 24');
      version = 24;
    }
    if (version < 25) {
      // v25: username changes (lib/social/profile.ts). users.username_changed_at drives the 14-day
      // cooldown; username_history maps old handles to their owner so /u/<old> keeps redirecting,
      // and holds each old handle for its owner for 30 days before anyone else can claim it.
      if (!hasColumn(d, 'users', 'username_changed_at')) d.exec('ALTER TABLE users ADD COLUMN username_changed_at TEXT');
      d.exec(`
        CREATE TABLE IF NOT EXISTS username_history (
          old_username TEXT NOT NULL COLLATE NOCASE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          changed_at TEXT NOT NULL,
          PRIMARY KEY(old_username, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_username_history_name ON username_history(old_username COLLATE NOCASE, changed_at DESC);
        CREATE INDEX IF NOT EXISTS idx_username_history_user ON username_history(user_id);
      `);
      d.exec('PRAGMA user_version = 25');
      version = 25;
    }
    if (version < 26) {
      // v26: "Show prediction summary on my profile" (lib/social/profile.ts). On by default; when 0,
      // the Brier score / hit rate summary is only sent to the profile owner.
      if (!hasColumn(d, 'users', 'show_prediction_summary')) d.exec('ALTER TABLE users ADD COLUMN show_prediction_summary INTEGER NOT NULL DEFAULT 1');
      d.exec('PRAGMA user_version = 26');
      version = 26;
    }
    if (version < 27) {
      // v27: demo crowd (lib/demoCrowd.ts). Sample members the admin can seed and remove; always
      // labelled "Demo" in the UI, never able to sign in, and walled off from real-member stats,
      // emails, the sitemap and the main leaderboard (see realUsersOnly below).
      if (!hasColumn(d, 'users', 'is_demo')) d.exec('ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0');
      d.exec('CREATE INDEX IF NOT EXISTS idx_users_is_demo ON users(is_demo)');
      d.exec('PRAGMA user_version = 27');
      version = 27;
    }
    if (version < 28) {
      // v28: admin dashboard (lib/adminInsights.ts): live presence, daily visitors, app installs
      // and the audit log. Mirrors migrations/pg/0018_admin_insights.sql.
      d.exec(`
        CREATE TABLE IF NOT EXISTS presence (
          visitor_id TEXT PRIMARY KEY, user_id TEXT, path TEXT, view TEXT, device TEXT, platform TEXT,
          standalone INTEGER NOT NULL DEFAULT 0, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, pings INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_presence_last_seen ON presence(last_seen DESC);
        CREATE TABLE IF NOT EXISTS visitor_days (day TEXT NOT NULL, visitor_id TEXT NOT NULL, user_id TEXT, PRIMARY KEY (day, visitor_id));
        CREATE TABLE IF NOT EXISTS app_installs (
          visitor_id TEXT PRIMARY KEY, user_id TEXT, platform TEXT, device TEXT, source TEXT,
          installed_at INTEGER NOT NULL, last_open INTEGER NOT NULL, opens INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_app_installs_installed ON app_installs(installed_at DESC);
        CREATE TABLE IF NOT EXISTS audit_log (
          id TEXT PRIMARY KEY, category TEXT NOT NULL, action TEXT NOT NULL, actor_id TEXT, actor_email TEXT,
          target TEXT, detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
      `);
      d.exec('PRAGMA user_version = 28');
      version = 28;
    }
    if (version < 29) {
      // v29: indexes for the admin dashboard's date-ranged reads (mirrors migrations/pg/0019).
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_analytics_events_created ON analytics_events(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_forecasts_created ON forecasts(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_follows_created ON follows(created_at DESC);
      `);
      d.exec('PRAGMA user_version = 29');
      version = 29;
    }
    if (version < 30) {
      // v30: member suspension (admin console). Mirrors migrations/pg/0020.
      if (!hasColumn(d, 'users', 'suspended_at')) d.exec('ALTER TABLE users ADD COLUMN suspended_at TEXT');
      if (!hasColumn(d, 'users', 'suspended_reason')) d.exec('ALTER TABLE users ADD COLUMN suspended_reason TEXT');
      d.exec('CREATE INDEX IF NOT EXISTS idx_reviews_hidden ON reviews(hidden_at)');
      d.exec('PRAGMA user_version = 30');
      version = 30;
    }
    if (version < 31) {
      // v31: recover past sign-ins into the audit log from sessions. Mirrors migrations/pg/0021.
      d.exec(`INSERT OR IGNORE INTO audit_log (id, category, action, actor_id, actor_email, target, detail_json, created_at)
        SELECT 'bf-' || SUBSTR(s.token_hash, 1, 32), 'account', 'sign_in', s.user_id, u.email, NULL, '{"recovered":true}', s.created_at
        FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE COALESCE(u.is_ai, 0) = 0 AND COALESCE(u.is_demo, 0) = 0`);
      d.exec('PRAGMA user_version = 31');
      version = 31;
    }
    if (version < 32) {
      // v32: hot-path indexes (title pulse, title reviews, case-insensitive usernames). Mirrors migrations/pg/0022.
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_forecasts_title ON forecasts(title_id, choice);
        CREATE INDEX IF NOT EXISTS idx_reviews_title_created ON reviews(title_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username));
      `);
      d.exec('PRAGMA user_version = 32');
      version = 32;
    }
    if (version < 33) {
      // v33: Daily Box-Office Duel plays. Mirrors migrations/pg/0023.
      d.exec(`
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
      `);
      d.exec('PRAGMA user_version = 33');
      version = 33;
    }
    if (version < 34) {
      // v34: follow cast & crew. Mirrors migrations/pg/0024.
      d.exec(`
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
      `);
      d.exec('PRAGMA user_version = 34');
      version = 34;
    }
    if (version < 35) {
      // v35: blue-tick requests and decisions, and admins' private notes (mirrors migrations/pg/0025).
      if (!hasColumn(d, 'users', 'verified_at')) d.exec('ALTER TABLE users ADD COLUMN verified_at TEXT');
      d.exec(`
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
      `);
      d.exec('PRAGMA user_version = 35');
      version = 35;
    }
    if (!hasColumn(d, 'users', 'region')) {
      d.exec("ALTER TABLE users ADD COLUMN region TEXT DEFAULT 'IN'");
    }
    d.exec(`
      CREATE TABLE IF NOT EXISTS email_verifications (
        email TEXT PRIMARY KEY COLLATE NOCASE,
        code_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS predictions_log (
        id TEXT PRIMARY KEY,
        title_id TEXT NOT NULL,
        title_name TEXT,
        model_version TEXT NOT NULL,
        predicted_revenue_p10 INTEGER,
        predicted_revenue_p50 INTEGER,
        predicted_revenue_p90 INTEGER,
        hit_probability INTEGER NOT NULL,
        confidence TEXT NOT NULL,
        features_json TEXT NOT NULL,
        explanation_json TEXT,
        actual_revenue INTEGER,
        actual_hit INTEGER,
        resolved_at TEXT,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      );
      CREATE INDEX IF NOT EXISTS idx_predictions_log_title ON predictions_log(title_id);
      CREATE INDEX IF NOT EXISTS idx_predictions_log_created ON predictions_log(created_at DESC);

      CREATE TABLE IF NOT EXISTS brier_scores (
        entity_id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL DEFAULT 'user',
        entity_name TEXT NOT NULL,
        avatar_url TEXT,
        brier_score REAL NOT NULL DEFAULT 0.0,
        accuracy_rate REAL NOT NULL DEFAULT 0.0,
        total_calls INTEGER NOT NULL DEFAULT 0,
        correct_calls INTEGER NOT NULL DEFAULT 0,
        rank INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      );
      CREATE INDEX IF NOT EXISTS idx_brier_scores_score ON brier_scores(brier_score ASC, total_calls DESC);

      CREATE TABLE IF NOT EXISTS title_links (
        title_id TEXT PRIMARY KEY,
        imdb_id TEXT,
        wikidata_id TEXT,
        wikipedia_title TEXT,
        youtube_trailer_key TEXT,
        omdb_id TEXT,
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      );
      CREATE INDEX IF NOT EXISTS idx_title_links_imdb ON title_links(imdb_id);

      CREATE TABLE IF NOT EXISTS trailer_stats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title_id TEXT NOT NULL,
        youtube_video_id TEXT NOT NULL,
        view_count INTEGER NOT NULL,
        like_count INTEGER,
        comment_count INTEGER,
        recorded_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      );
      CREATE INDEX IF NOT EXISTS idx_trailer_stats_title_time ON trailer_stats(title_id, recorded_at DESC);

      CREATE TABLE IF NOT EXISTS hype_signals (
        title_id TEXT PRIMARY KEY,
        wiki_pageviews_30d INTEGER,
        wiki_slope_7d REAL,
        youtube_view_velocity REAL,
        reddit_mentions INTEGER,
        reddit_avg_score REAL,
        imdb_rating REAL,
        rotten_tomatoes_pct INTEGER,
        metascore INTEGER,
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      );

      CREATE TABLE IF NOT EXISTS login_attempts (
        ip TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL DEFAULT 1,
        first_attempt_at INTEGER NOT NULL,
        blocked_until INTEGER
      );

      -- API efficiency: per-provider hourly usage counters (quota guard + /api/health)
      CREATE TABLE IF NOT EXISTS provider_usage (
        provider TEXT NOT NULL,
        date TEXT NOT NULL,
        hour INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        calls INTEGER NOT NULL DEFAULT 0,
        cache_hits INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        quota_skips INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (provider, date, hour)
      );
      CREATE TABLE IF NOT EXISTS provider_status (
        provider TEXT PRIMARY KEY,
        last_error TEXT,
        last_error_at TEXT,
        last_success_at TEXT
      );

      -- API efficiency: LLM outputs cached by content hash of their input (never by TTL alone)
      CREATE TABLE IF NOT EXISTS llm_cache (
        cache_key TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        output TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        hits INTEGER NOT NULL DEFAULT 0
      );

      -- API efficiency: one embedding per title overview, computed once and kept forever
      CREATE TABLE IF NOT EXISTS title_embeddings (
        title_id TEXT NOT NULL,
        model TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        title_json TEXT NOT NULL,
        vector_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        PRIMARY KEY (title_id, model)
      );
      CREATE INDEX IF NOT EXISTS idx_title_embeddings_model ON title_embeddings(model);

      -- API efficiency: GNews results written only by the nightly batch job
      CREATE TABLE IF NOT EXISTS title_news (
        title_id TEXT PRIMARY KEY,
        title_name TEXT NOT NULL,
        release_date TEXT,
        article_count INTEGER NOT NULL DEFAULT 0,
        articles_json TEXT NOT NULL DEFAULT '[]',
        fetched_at TEXT NOT NULL
      );

      -- New APIs integration: Trakt hype stats, Streaming availability expiry, and Trailer sentiment
      CREATE TABLE IF NOT EXISTS trakt_stats (
        title_id TEXT NOT NULL,
        date TEXT NOT NULL,
        list_count INTEGER,
        watchers INTEGER,
        rank_anticipated INTEGER,
        PRIMARY KEY (title_id, date)
      );
      CREATE INDEX IF NOT EXISTS idx_trakt_stats_title ON trakt_stats(title_id, date DESC);

      CREATE TABLE IF NOT EXISTS availability_expiry (
        title_id TEXT NOT NULL,
        service TEXT NOT NULL,
        region TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        fetched_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        PRIMARY KEY (title_id, service, region)
      );
      CREATE INDEX IF NOT EXISTS idx_availability_expiry_time ON availability_expiry(region, expires_at);

      CREATE TABLE IF NOT EXISTS trailer_sentiment (
        title_id TEXT NOT NULL,
        week TEXT NOT NULL,
        positive_ratio REAL,
        sample_size INTEGER,
        language_coverage REAL,
        PRIMARY KEY (title_id, week)
      );
      CREATE INDEX IF NOT EXISTS idx_trailer_sentiment_title ON trailer_sentiment(title_id, week DESC);

      INSERT OR IGNORE INTO brier_scores (entity_id, entity_type, entity_name, avatar_url, brier_score, accuracy_rate, total_calls, correct_calls, rank)
      VALUES ('cinepulse-engine', 'engine', 'CinePulse v3 Engine', '🧠', 0.142, 82.5, 120, 99, 1);
    `);
    d.exec('COMMIT');
  } catch (error) {
    try { d.exec('ROLLBACK'); } catch { /* preserve the migration error */ }
    throw error;
  }
}

/**
 * Delete only a bounded batch of expired operational records. This is a
 * maintenance path, not a promise that a very large old database is cleaned
 * in one request.
 */
async function maintainDatabase(d: Queryable): Promise<void> {
  const timestamp = now();
  (await d.run(`
    DELETE FROM sessions
    WHERE token_hash IN (
      SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT ${MAINTENANCE_BATCH_SIZE}
    )
  `, timestamp));
  (await d.run(`
    DELETE FROM api_cache
    WHERE cache_key IN (
      SELECT cache_key FROM api_cache WHERE expires_at <= ? LIMIT ${MAINTENANCE_BATCH_SIZE}
    )
  `, Date.now()));
  // Keep the cache bounded even if callers continuously add long-lived keys.
  (await d.run(`
    DELETE FROM api_cache
    WHERE cache_key IN (
      SELECT cache_key FROM api_cache
      WHERE cache_key NOT IN (SELECT cache_key FROM api_cache ORDER BY expires_at DESC LIMIT ${CACHE_LIMIT})
      LIMIT ${MAINTENANCE_BATCH_SIZE}
    )
  `));
  // Evict expired prediction cache entries.
  try {
    (await d.run(`
      DELETE FROM prediction_cache WHERE expires_at <= ?
    `, Date.now()));
  } catch { /* table may not exist on very old schema, migration handles it */ }
  // Evict expired email verifications
  try {
    (await d.run(`
      DELETE FROM email_verifications WHERE expires_at <= ?
    `, Date.now()));
  } catch { /* table may not exist on mock db */ }
}

/**
 * Ensures all existing users have clean usernames and display names.
 */
async function backfillMissingUsernames(d: Queryable): Promise<void> {
  try {
    const rows = (await d.all("SELECT id, name, email, username, display_name FROM users WHERE username IS NULL OR username = '' OR display_name IS NULL OR display_name = ''")) as any[];
    if (!rows.length) return;
    const taken = new Set<string>(((await d.all("SELECT username FROM users WHERE username IS NOT NULL AND username != ''")) as any[]).map((r) => String(r.username).toLowerCase()));
    for (const u of rows) {
      let username = u.username;
      if (!username) {
        let base = (u.name ? String(u.name).toLowerCase().replace(/[^a-z0-9_]/g, '') : '') || (u.email ? String(u.email).split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '') : 'cinephile');
        if (base.length < 3) base = 'user_' + base;
        let candidate = base;
        let counter = 1;
        while (taken.has(candidate)) {
          candidate = `${base}${counter++}`;
        }
        taken.add(candidate);
        username = candidate;
      }
      const displayName = u.display_name || u.name || username;
      (await d.run('UPDATE users SET username = ?, display_name = ? WHERE id = ?', username, displayName, u.id));
    }
  } catch {}
}

/**
 * Ensures baseline community cinephiles & critics exist in the database, especially on fresh Vercel instances.
 */
async function ensureCommunitySeed(d: Queryable): Promise<void> {
  if (!process.env.VERCEL && process.env.AUTO_SEED !== '1') return;
  try {
    const userCount = Number(((await d.get('SELECT COUNT(*) as count FROM users')) as any)?.count || 0);
    if (userCount < 20) {
      let personas: any[] = [];
      try {
        const personasPath = resolve(process.cwd(), 'data/seed-personas.json');
        if (existsSync(personasPath)) {
          personas = JSON.parse(readFileSync(personasPath, 'utf8'));
        }
      } catch {}
      if (!Array.isArray(personas) || personas.length === 0) {
        if (Array.isArray(defaultSeedPersonas) && defaultSeedPersonas.length > 0) {
          personas = defaultSeedPersonas as any[];
        }
      }
      if (Array.isArray(personas) && personas.length > 0) {
        const insertUserSql = `
          INSERT INTO users (id, name, email, password_hash, created_at, username, display_name, bio, avatar_url, profile_visibility, is_verified, is_seed)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'public', 0, 1) ON CONFLICT DO NOTHING
        `;
        const insertPrivacySql = `
          INSERT INTO privacy_settings (user_id, watchlist_visibility, diary_visibility, ratings_visibility, reviews_visibility, predictions_visibility, activity_visibility)
          VALUES (?, 'public', 'public', 'public', 'public', 'public', 'public') ON CONFLICT DO NOTHING
        `;
        for (const p of personas) {
          (await d.run(insertUserSql, p.id,
            p.displayName || p.name || p.username,
            `${p.username}@cinepulse.seed`,
            'seed_placeholder_hash',
            p.metadata?.generated_at || now(),
            p.username,
            p.displayName || p.name || p.username,
            p.bio || '',
            p.avatarUrl || `https://api.dicebear.com/7.x/identicon/svg?seed=${p.username}`));
          (await d.run(insertPrivacySql, p.id));
        }
      }
    }

    // Ensure AI personas are seeded in users table with is_ai = 1 and is_seed = 1
    const aiUserCount = Number(((await d.get('SELECT COUNT(*) as count FROM users WHERE is_ai = 1')) as any)?.count || 0);
    if (aiUserCount === 0 && Array.isArray(defaultAiPersonas) && defaultAiPersonas.length > 0) {
      const insertAiUserSql = `
        INSERT INTO users (
          id, name, email, password_hash, created_at, username, display_name, bio, avatar_url,
          profile_visibility, is_verified, is_seed, is_ai, ai_persona_id
        ) VALUES (?, ?, ?, 'ai_persona_secret_seed', ?, ?, ?, ?, ?, 'public', 0, 1, 1, ?) ON CONFLICT DO NOTHING
      `;
      for (const ap of defaultAiPersonas as any[]) {
        if (ap && ap.id && ap.identity) {
          (await d.run(insertAiUserSql, ap.id,
            ap.identity.displayName || `Pulse Critic ${ap.id}`,
            `${ap.identity.handle || ap.id}@cinepulse.ai`,
            now(),
            ap.identity.handle || ap.id,
            ap.identity.displayName || `Pulse Critic ${ap.id}`,
            ap.identity.bio || 'Simulated critic persona.',
            ap.identity.avatarUrl || `https://api.dicebear.com/7.x/bottts/svg?seed=${ap.identity.handle || ap.id}`,
            ap.id));
        }
      }
    }

    // Ensure Film Fanatic user is present for feed parity with localhost
    const hasFilmFanatic = Boolean((await d.get("SELECT 1 FROM users WHERE id = 'test_chat_val_user'")));
    if (!hasFilmFanatic) {
      (await d.run(`
        INSERT INTO users (id, name, email, password_hash, created_at, username, display_name, bio, avatar_url, profile_visibility, is_verified, is_seed, is_ai)
        VALUES ('test_chat_val_user', 'Film Fanatic', 'filmfan@cinepulse.seed', 'seed_hash', '2026-10-19T07:05:14.958Z', 'filmfanatic', 'Film Fanatic', 'Obsessed with cinema, sci-fi world-building, and box office tracking.', null, 'public', 0, 1, 0) ON CONFLICT DO NOTHING
      `));
      (await d.run(`
        INSERT INTO privacy_settings (user_id, watchlist_visibility, diary_visibility, ratings_visibility, reviews_visibility, predictions_visibility, activity_visibility)
        VALUES ('test_chat_val_user', 'public', 'public', 'public', 'public', 'public', 'public') ON CONFLICT DO NOTHING
      `));
    }
    // It's a built-in sample account (it can't sign in), so it wears the same "Demo" label as the demo crowd.
    (await d.run("UPDATE users SET is_demo = 1 WHERE id = 'test_chat_val_user' AND is_demo = 0"));

    // Ensure public activity events exist for feed parity
    const eventCount = Number(((await d.get('SELECT COUNT(*) as count FROM activity_events')) as any)?.count || 0);
    if (eventCount < 15) {
      const nowMs = Date.now();
      const insertEventSql = `
        INSERT INTO activity_events (user_id, type, target_type, target_id, metadata, visibility, created_at)
        VALUES (?, ?, ?, ?, ?, 'public', ?)
      `;

      const initialEvents = [
        {
          userId: 'test_chat_val_user',
          type: 'added_to_watchlist',
          targetType: 'title',
          targetId: 'demo-dunes',
          metadata: JSON.stringify({ titleName: 'Beyond the Dunes', poster: '/assets/dunes.webp' }),
          minutesAgo: 10,
        },
        {
          userId: 'test_chat_val_user',
          type: 'added_to_watchlist',
          targetType: 'title',
          targetId: 'demo-dunes',
          metadata: JSON.stringify({ titleName: 'Beyond the Dunes', poster: '/assets/dunes.webp' }),
          minutesAgo: 25,
        },
        {
          userId: 'seed_priya_k',
          type: 'made_call',
          targetType: 'title',
          targetId: 'demo-dunes',
          metadata: JSON.stringify({ titleName: 'Beyond the Dunes', poster: '/assets/dunes.webp', choice: 'hit', confidence: 85, reviewBody: 'Strong opening multiplier expected; presale momentum across premium formats is tracking above expectations.' }),
          minutesAgo: 50,
        },
        {
          userId: 'seed_filmnoir_dan',
          type: 'reviewed',
          targetType: 'title',
          targetId: 'demo-station',
          metadata: JSON.stringify({ titleName: 'Station Nowhere', poster: '/assets/station.webp', rating: 4.5, reviewBody: 'A striking display of atmospheric tension and visual world-building. Sound design alone justifies the theatrical experience.' }),
          minutesAgo: 95,
        },
        {
          userId: 'ai_persona_01',
          type: 'reviewed',
          targetType: 'title',
          targetId: 'demo-dunes',
          metadata: JSON.stringify({ titleName: 'Beyond the Dunes', poster: '/assets/dunes.webp', rating: 4, reviewBody: 'Technically ambitious with remarkable visual flair, though the second-act pacing demands audience patience.' }),
          minutesAgo: 150,
        },
        {
          userId: 'test_chat_val_user',
          type: 'added_to_watchlist',
          targetType: 'title',
          targetId: 'demo-neon',
          metadata: JSON.stringify({ titleName: 'Neon Rain', poster: '/assets/neon.webp' }),
          minutesAgo: 240,
        },
        {
          userId: 'seed_marcus_c',
          type: 'made_call',
          targetType: 'title',
          targetId: 'demo-neon',
          metadata: JSON.stringify({ titleName: 'Neon Rain', poster: '/assets/neon.webp', choice: 'flop', confidence: 65, reviewBody: 'Budget is far too inflated to break even against direct genre competition.' }),
          minutesAgo: 380,
        },
        {
          userId: 'seed_elena_r',
          type: 'watched',
          targetType: 'title',
          targetId: 'demo-glass',
          metadata: JSON.stringify({ titleName: 'The Glass Orchard', poster: '/assets/glass.webp', rating: 5 }),
          minutesAgo: 510,
        },
        {
          userId: 'ai_persona_04',
          type: 'made_call',
          targetType: 'title',
          targetId: 'movie-656908',
          metadata: JSON.stringify({ titleName: 'The Rip', poster: 'https://image.tmdb.org/t/p/w500/9b9f7sD0h4wT95J4rIu46B2q2GZ.jpg', choice: 'hit', confidence: 78 }),
          minutesAgo: 690,
        },
        {
          userId: 'seed_sophie_l',
          type: 'created_list',
          targetType: 'list',
          targetId: 'seed_list_scifi',
          metadata: JSON.stringify({ listName: 'Peak Sci-Fi Worldbuilding 2026', count: 6 }),
          minutesAgo: 850,
        },
        {
          userId: 'test_chat_val_user',
          type: 'reviewed',
          targetType: 'title',
          targetId: 'demo-dunes',
          metadata: JSON.stringify({ titleName: 'Beyond the Dunes', poster: '/assets/dunes.webp', rating: 5, reviewBody: 'Everything modern cinema should be. Sweeping vistas, incredible pacing, and zero wasted frames.' }),
          minutesAgo: 1050,
        },
        {
          userId: 'ai_persona_02',
          type: 'reviewed',
          targetType: 'title',
          targetId: 'demo-neon',
          metadata: JSON.stringify({ titleName: 'Neon Rain', poster: '/assets/neon.webp', rating: 3, reviewBody: 'Aesthetic perfection meets narrative confusion. Beautiful neon aesthetic, but hollow character motivations.' }),
          minutesAgo: 1250,
        },
        {
          userId: 'seed_priya_k',
          type: 'followed',
          targetType: 'user',
          targetId: 'test_chat_val_user',
          metadata: JSON.stringify({ username: 'filmfanatic' }),
          minutesAgo: 1500,
        },
        {
          userId: 'seed_filmnoir_dan',
          type: 'added_to_watchlist',
          targetType: 'title',
          targetId: 'demo-glass',
          metadata: JSON.stringify({ titleName: 'The Glass Orchard', poster: '/assets/glass.webp' }),
          minutesAgo: 1800,
        },
        {
          userId: 'seed_marcus_c',
          type: 'rated',
          targetType: 'title',
          targetId: 'demo-station',
          metadata: JSON.stringify({ titleName: 'Station Nowhere', poster: '/assets/station.webp', rating: 4 }),
          minutesAgo: 2100,
        },
        {
          userId: 'test_chat_val_user',
          type: 'made_call',
          targetType: 'title',
          targetId: 'demo-station',
          metadata: JSON.stringify({ titleName: 'Station Nowhere', poster: '/assets/station.webp', choice: 'hit', confidence: 75 }),
          minutesAgo: 2400,
        },
      ];

      for (const evt of initialEvents) {
        try {
          const stamp = new Date(nowMs - evt.minutesAgo * 60 * 1000).toISOString();
          (await d.run(insertEventSql, evt.userId, evt.type, evt.targetType, evt.targetId, evt.metadata, stamp));
        } catch {}
      }
    }

    // Ensure baseline library entries exist for taste matching & who-to-follow
    const libCount = Number(((await d.get('SELECT COUNT(*) as count FROM library')) as any)?.count || 0);
    if (libCount < 5) {
      const insertLibSql = `
        INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
      `;
      const nowStr = now();
      try {
        (await d.run(insertLibSql, 'test_chat_val_user', 'demo-dunes', JSON.stringify({ title: 'Beyond the Dunes', poster: '/assets/dunes.webp' }), 'watched', 5, nowStr));
        (await d.run(insertLibSql, 'test_chat_val_user', 'demo-station', JSON.stringify({ title: 'Station Nowhere', poster: '/assets/station.webp' }), 'watched', 4, nowStr));
        (await d.run(insertLibSql, 'seed_priya_k', 'demo-dunes', JSON.stringify({ title: 'Beyond the Dunes', poster: '/assets/dunes.webp' }), 'watched', 4.5, nowStr));
        (await d.run(insertLibSql, 'seed_priya_k', 'demo-station', JSON.stringify({ title: 'Station Nowhere', poster: '/assets/station.webp' }), 'watched', 4, nowStr));
        (await d.run(insertLibSql, 'seed_filmnoir_dan', 'demo-dunes', JSON.stringify({ title: 'Beyond the Dunes', poster: '/assets/dunes.webp' }), 'watched', 4, nowStr));
        (await d.run(insertLibSql, 'seed_filmnoir_dan', 'demo-station', JSON.stringify({ title: 'Station Nowhere', poster: '/assets/station.webp' }), 'watched', 4.5, nowStr));
        (await d.run(insertLibSql, 'seed_elena_r', 'demo-glass', JSON.stringify({ title: 'The Glass Orchard', poster: '/assets/glass.webp' }), 'watched', 5, nowStr));
        (await d.run(insertLibSql, 'seed_marcus_c', 'demo-station', JSON.stringify({ title: 'Station Nowhere', poster: '/assets/station.webp' }), 'watched', 4, nowStr));
      } catch {}
    }
  } catch {}
}

/** True when DATABASE_URL points at Postgres (production). */
export function usingPostgres(env: NodeJS.ProcessEnv = process.env): boolean {
  return isPostgresUrl(env.DATABASE_URL);
}

/**
 * The raw SQLite connection, opened and migrated synchronously. Only for SQLite-specific
 * tooling (schema tests, backup scripts). Application code uses `db()`.
 */
export function sqliteRaw(): DatabaseSync {
  if (sqliteConnection) return sqliteConnection;
  let file = process.env.DATABASE_PATH;
  if (!file) {
    if (process.env.VERCEL) {
      // Serverless file systems are per-instance and wiped on cold start. This keeps the site
      // up, but nothing written here survives; set DATABASE_URL to a Postgres database.
      file = '/tmp/cinepulse.db';
      console.error('[CINEPULSE DB] DATABASE_URL is not set on Vercel: using an ephemeral SQLite file. User data will be lost on every cold start.');
    } else {
      file = './data/cinepulse.db';
    }
  }
  const path = resolve(file);
  mkdirSync(dirname(path), { recursive: true });
  const opened = new DatabaseSync(path);
  try {
    opened.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -64000; PRAGMA temp_store = MEMORY;');
    // Check before any CREATE/ALTER so a newer database is never silently
    // downgraded or modified by an older application binary.
    if (schemaVersion(opened) > CURRENT_SCHEMA_VERSION) {
      throw new Error(`Unsupported database schema version ${schemaVersion(opened)}; this application supports up to ${CURRENT_SCHEMA_VERSION}`);
    }
    migrate(opened);
    sqliteConnection = opened;
    return opened;
  } catch (error) {
    try { opened.close(); } catch { /* preserve the startup error */ }
    throw error;
  }
}

/** Seeds and housekeeping that run once per process, after the schema is in place. */
async function bootstrap(q: Queryable): Promise<void> {
  await maintainDatabase(q);
  await backfillMissingUsernames(q);
  await ensureCommunitySeed(q);
}

/**
 * The application database. Postgres when DATABASE_URL is a postgres:// URL, otherwise
 * the local SQLite file. All methods are async; see lib/db/client.ts.
 */
export function db(): Database {
  if (database) return database;
  if (usingPostgres()) {
    database = postgresDatabase({
      url: normalizeDatabaseUrl(process.env.DATABASE_URL),
      schema: process.env.DATABASE_SCHEMA || 'cinepulse',
      // On Vercel every instance has its own pool and a burst can start dozens of instances, so
      // 5 connections each ran the Supabase pooler out of client slots (EMAXCONN, limit 200).
      // Two per instance keeps parallel queries working while leaving room to scale.
      max: Number(process.env.DATABASE_POOL_MAX || (process.env.VERCEL ? 2 : 5)),
      migrationsDir: resolve(process.cwd(), 'migrations', 'pg'),
      bootstrap,
    });
    return database;
  }
  const raw = sqliteRaw();
  const ready = bootstrap(sqliteDatabase(raw));
  ready.catch((error) => console.error('[CINEPULSE DB] bootstrap failed:', error));
  database = sqliteDatabase(raw, ready);
  return database;
}

/** Closes the connection (scripts and tests). The next db() call reopens it. */
export async function closeDb(): Promise<void> {
  const current = database;
  database = undefined;
  sqliteConnection = undefined;
  if (current) await current.close();
}

export async function runMaintenance(): Promise<void> {
  await maintainDatabase(db());
}
export function now(): string { return new Date().toISOString(); }
export function id(): string { return randomUUID(); }
/** Runs fn atomically on the application database (see Database.transaction). */
export function transaction<T>(fn: () => Promise<T>): Promise<T> {
  return db().transaction(fn);
}
interface MemoryCacheEntry {
  value: unknown;
  expiresAt: number;
}
const memoryCache = new Map<string, MemoryCacheEntry>();
const MAX_MEMORY_ENTRIES = 1200;

function rememberInMemory(key: string, value: unknown, expiresAt: number): void {
  if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  memoryCache.set(key, { value, expiresAt });
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const nowMs = Date.now();
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > nowMs) {
    return mem.value as T;
  }
  const row = await db().get<{ value: string; expires_at: number }>('SELECT value, expires_at FROM api_cache WHERE cache_key = ? AND expires_at > ?', key, nowMs);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as T;
    rememberInMemory(key, parsed, Number(row.expires_at));
    return parsed;
  } catch {
    return null;
  }
}
/**
 * Read a cache entry even if it has expired. Used only as a degraded fallback
 * when a provider is over its daily quota or down; callers must mark the
 * returned data as stale.
 */
export async function cacheGetStale<T>(key: string): Promise<{ value: T; expiresAt: number } | null> {
  const mem = memoryCache.get(key);
  if (mem) {
    return { value: mem.value as T, expiresAt: mem.expiresAt };
  }
  const row = await db().get<{ value: string; expires_at: number }>('SELECT value, expires_at FROM api_cache WHERE cache_key = ?', key);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as T;
    return { value: parsed, expiresAt: Number(row.expires_at) };
  } catch {
    return null;
  }
}

let cacheWriteCounter = 0;
export async function cacheSet(key: string, value: unknown, ttlMs: number): Promise<void> {
  const expiresAt = Date.now() + ttlMs;
  rememberInMemory(key, value, expiresAt);
  const d = db();
  await d.run('INSERT INTO api_cache(cache_key,value,expires_at) VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at', key, JSON.stringify(value), expiresAt);
  // Throttle maintenance to once every 25 writes.
  if (++cacheWriteCounter % 25 === 0) {
    await maintainDatabase(d);
  }
}

export function clearMemoryCache(): void {
  memoryCache.clear();
}

/**
 * Wall helper: Returns a SQL clause ensuring only real member records are matched (no seed
 * personas, AI critics or demo-crowd members). Takes an optional users-table alias, e.g.
 * realUsersOnly('u') -> "(COALESCE(u.is_seed, 0) = 0 AND COALESCE(u.is_ai, 0) = 0 AND COALESCE(u.is_demo, 0) = 0)".
 */
export function realUsersOnly(tableAlias?: string): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `(COALESCE(${prefix}is_seed, 0) = 0 AND COALESCE(${prefix}is_ai, 0) = 0 AND COALESCE(${prefix}is_demo, 0) = 0)`;
}

/** SQL predicate: the row is not a demo-crowd member (lib/demoCrowd.ts). */
export function notDemo(tableAlias?: string): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `COALESCE(${prefix}is_demo, 0) = 0`;
}

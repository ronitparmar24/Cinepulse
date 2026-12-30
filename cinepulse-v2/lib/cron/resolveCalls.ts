import { db, now } from '../db';
import { titleById } from '../catalog';
import { computeBrierScore } from '../pulse/adjudication';
import { fetchWikidataFinancials } from '../fetchers/wikidata';

export interface CallResolutionSummary {
  titlesResolved: number;
  userCallsScored: number;
  engineScored: boolean;
}

/**
 * Resolves open community calls and ML predictions 30 days post-theatrical release (Track F1/F2 & Track O1)
 */
export async function resolvePendingCalls(): Promise<CallResolutionSummary> {
  const d = db();
  const cutoffDate = new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10);

  // 1. Find unresolved predictions_log entries whose release date is <= 30 days ago
  const unresolvedTitles = (await d.all(`
    SELECT DISTINCT title_id, title_name
    FROM predictions_log
    WHERE resolved_at IS NULL
  `)) as { title_id: string; title_name: string }[];

  let titlesResolved = 0;
  let userCallsScored = 0;

  for (const item of unresolvedTitles) {
    try {
      const title = await titleById(item.title_id);
      if (!title || !title.releaseDate || title.releaseDate > cutoffDate) {
        continue;
      }

      // Check if actual budget and revenue are reported from catalog or Wikidata P2142/P2130
      let budget = title.budget || 0;
      let revenue = title.revenue || 0;

      if (budget <= 0 || revenue <= 0) {
        try {
          const link = (await d.get('SELECT imdb_id FROM title_links WHERE title_id = ?', title.id)) as { imdb_id?: string } | undefined;
          if (link?.imdb_id) {
            const wikiFin = await fetchWikidataFinancials(link.imdb_id);
            if (wikiFin?.boxOffice && revenue <= 0) revenue = wikiFin.boxOffice;
            if (wikiFin?.budget && budget <= 0) budget = wikiFin.budget;
          }
        } catch {}
      }

      if (budget <= 0 || revenue <= 0) {
        continue;
      }

      const actualHit = revenue >= 2.5 * budget;
      const actualHitInt = actualHit ? 1 : 0;
      const resolvedStamp = now();

      // Update predictions_log
      (await d.run(`
        UPDATE predictions_log
        SET actual_revenue = ?, actual_hit = ?, resolved_at = ?
        WHERE title_id = ? AND resolved_at IS NULL
      `, revenue, actualHitInt, resolvedStamp, item.title_id));

      titlesResolved++;

      // Score user forecasts on this title
      const userForecasts = (await d.all(`
        SELECT f.user_id, f.choice, f.confidence,
          CASE WHEN COALESCE(u.is_demo, 0) = 0 AND COALESCE(u.is_ai, 0) = 0 AND COALESCE(u.is_seed, 0) = 0 THEN 1 ELSE 0 END AS notify
        FROM forecasts f JOIN users u ON u.id = f.user_id
        WHERE f.title_id = ?
      `, item.title_id)) as { user_id: string; choice: string; confidence: number; notify: number }[];

      for (const uf of userForecasts) {
        userCallsScored++;
        (await updateUserBrierScore(uf.user_id));
        if (Number(uf.notify)) await notifyCallResolved(uf.user_id, item.title_id, resolvedStamp);
      }
    } catch {
      // Continue to next title if catalog query fails
    }
  }

  // Update engine benchmark Brier score on all resolved titles
  const allResolvedEngine = (await d.all(`
    SELECT hit_probability, actual_hit
    FROM predictions_log
    WHERE resolved_at IS NOT NULL AND actual_hit IS NOT NULL
  `)) as { hit_probability: number; actual_hit: number }[];

  if (allResolvedEngine.length > 0) {
    const engineForecasts = allResolvedEngine.map(r => ({
      choice: r.hit_probability >= 50 ? 'hit' : 'flop',
      confidence: r.hit_probability >= 50 ? r.hit_probability : 100 - r.hit_probability,
      actualHit: Boolean(r.actual_hit)
    }));

    const engineMetrics = computeBrierScore(engineForecasts);

    (await d.run(`
      INSERT INTO brier_scores (entity_id, entity_type, entity_name, brier_score, accuracy_rate, total_calls, correct_calls, updated_at)
      VALUES ('cinepulse-engine', 'engine', 'CinePulse Engine', ?, ?, ?, ?, ?)
      ON CONFLICT(entity_id) DO UPDATE SET
        brier_score = excluded.brier_score,
        accuracy_rate = excluded.accuracy_rate,
        total_calls = excluded.total_calls,
        correct_calls = excluded.correct_calls,
        updated_at = excluded.updated_at
    `, engineMetrics.brierScore,
      engineMetrics.accuracyRate,
      engineMetrics.totalCalls,
      engineMetrics.correctCalls,
      now()));
  }

  return {
    titlesResolved,
    userCallsScored,
    engineScored: allResolvedEngine.length > 0,
  };
}

/** "Your call is settled": once per member and title. The result itself is read when it is shown. */
export async function notifyCallResolved(userId: string, titleId: string, stamp = now()): Promise<boolean> {
  const d = db();
  if (await d.get(`SELECT 1 AS yes FROM notifications WHERE user_id = ? AND type = 'call_resolved' AND target_id = ?`, userId, titleId)) return false;
  await d.run(`INSERT INTO notifications (user_id, actor_id, type, target_type, target_id, created_at) VALUES (?, ?, 'call_resolved', 'title', ?, ?)`, userId, userId, titleId, stamp);
  return true;
}

export async function updateUserBrierScore(userId: string): Promise<void> {
  const d = db();
  const user = (await d.get('SELECT id, name, username, avatar_url, created_at FROM users WHERE id = ?', userId)) as any;
  if (!user) return;

  // Query all user forecasts joined with resolved predictions_log
  const resolvedCalls = (await d.all(`
    SELECT f.choice, f.confidence, p.actual_hit
    FROM forecasts f
    JOIN predictions_log p ON p.title_id = f.title_id
    WHERE f.user_id = ? AND p.actual_hit IS NOT NULL
  `, userId)) as { choice: string; confidence: number; actual_hit: number }[];

  if (resolvedCalls.length === 0) return;

  const metrics = computeBrierScore(resolvedCalls.map(c => ({
    choice: c.choice,
    confidence: c.confidence,
    actualHit: Boolean(c.actual_hit)
  })));

  (await d.run(`
    INSERT INTO brier_scores (entity_id, entity_type, entity_name, avatar_url, brier_score, accuracy_rate, total_calls, correct_calls, updated_at)
    VALUES (?, 'user', ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(entity_id) DO UPDATE SET
      entity_name = excluded.entity_name,
      avatar_url = excluded.avatar_url,
      brier_score = excluded.brier_score,
      accuracy_rate = excluded.accuracy_rate,
      total_calls = excluded.total_calls,
      correct_calls = excluded.correct_calls,
      updated_at = excluded.updated_at
  `, user.id,
    user.name || user.username || 'Cinephile',
    user.avatar_url || null,
    metrics.brierScore,
    metrics.accuracyRate,
    metrics.totalCalls,
    metrics.correctCalls,
    now()));
}

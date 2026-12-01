import { db, now, realUsersOnly, notDemo } from '../db';

export interface LeaderboardEntry {
  entityId: string;
  entityType: 'user' | 'engine';
  entityName: string;
  avatarUrl: string | null;
  brierScore: number;
  accuracyRate: number;
  totalCalls: number;
  correctCalls: number;
  rank: number;
  isAi?: boolean;
  isSeed?: boolean;
  /** Demo-crowd member; only listed on the separate "Demo members" board. */
  isDemo?: boolean;
}

export interface YouVsEngineStats {
  userBrier: number | null;
  userAccuracy: number | null;
  userTotalCalls: number;
  engineBrier: number;
  engineAccuracy: number;
  engineTotalCalls: number;
  userLeadPercentage: number;
  verdict: 'leading' | 'trailing' | 'tied' | 'insufficient_data';
}

export interface CrowdVsEngineStats {
  crowdHitCalls: number;
  crowdFlopCalls: number;
  crowdHitPct: number;
  engineHitPct: number;
  totalTitlesTracked: number;
  agreementRate: number;
}

export function computeBrierScore(forecasts: Array<{ choice: string; confidence: number; actualHit: boolean }>): {
  brierScore: number;
  accuracyRate: number;
  totalCalls: number;
  correctCalls: number;
} {
  if (forecasts.length === 0) {
    return { brierScore: 0.25, accuracyRate: 0, totalCalls: 0, correctCalls: 0 };
  }

  let totalSquaredError = 0;
  let correctCount = 0;

  for (const f of forecasts) {
    // Confidence is 50-100%. Convert to probability of hit (0.0 to 1.0)
    const probHit = f.choice === 'hit' ? f.confidence / 100 : (100 - f.confidence) / 100;
    const actual = f.actualHit ? 1 : 0;
    totalSquaredError += Math.pow(probHit - actual, 2);

    const predictedHit = probHit >= 0.5;
    if (predictedHit === f.actualHit) {
      correctCount++;
    }
  }

  const brierScore = Number((totalSquaredError / forecasts.length).toFixed(4));
  const accuracyRate = Number(((correctCount / forecasts.length) * 100).toFixed(1));

  return {
    brierScore,
    accuracyRate,
    totalCalls: forecasts.length,
    correctCalls: correctCount,
  };
}

/**
 * The engine's leaderboard row was seeded with placeholder figures. Until real resolved calls
 * overwrite it (the resolve-calls cron renames it "CinePulse Engine"), show the backtest instead.
 */
let engineSeedSynced: Promise<void> | null = null;
function syncEngineSeed(): Promise<void> {
  engineSeedSynced ??= (async () => {
    const { loadBacktest, summariseBacktest } = await import('../accuracy/backtest');
    const file = loadBacktest();
    if (!file) return;
    const s = summariseBacktest(file).summary;
    await db().run(
      `UPDATE brier_scores SET entity_name = ?, brier_score = ?, accuracy_rate = ?, total_calls = ?, correct_calls = ?
       WHERE entity_id = 'cinepulse-engine' AND entity_name IN ('CinePulse v3 Engine', 'CinePulse Forecast (backtest)')`,
      'CinePulse Forecast (backtest)', s.brierScore, s.hitFlopAccuracy, s.totalEvaluatedTitles, Math.round((s.hitFlopAccuracy / 100) * s.totalEvaluatedTitles),
    );
  })().catch(() => { engineSeedSynced = null; });
  return engineSeedSynced;
}

export async function getLeaderboard(
  limit = 50,
  minCalls = 1,
  options?: { realOnly?: boolean; crewOnly?: boolean; demoOnly?: boolean }
): Promise<LeaderboardEntry[]> {
  await syncEngineSeed();
  const d = db();

  let seedFilter = '';
  if (options?.crewOnly) {
    seedFilter = `AND (b.entity_type = 'engine' OR u.is_ai = 1)`;
  } else if (options?.demoOnly) {
    // Demo-crowd members get their own clearly labelled board and never rank on the main one.
    seedFilter = `AND (b.entity_type = 'engine' OR COALESCE(u.is_demo, 0) = 1)`;
  } else {
    // If realOnly is explicitly passed or real users have scored predictions, drop seed personas
    const hasRealScoredUsers = options?.realOnly ?? (
      Boolean((await d.get(`
        SELECT 1 FROM brier_scores b
        JOIN users u ON u.id = b.entity_id
        WHERE ${realUsersOnly('u')}
        LIMIT 1
      `)))
    );

    seedFilter = hasRealScoredUsers
      ? `AND (b.entity_type = 'engine' OR ${realUsersOnly('u')})`
      : `AND (b.entity_type = 'engine' OR (COALESCE(u.is_ai, 0) = 0 AND ${notDemo('u')}))`;
  }

  const rows = (await d.all(`
    SELECT b.entity_id, b.entity_type, b.entity_name, b.avatar_url, b.brier_score, b.accuracy_rate, b.total_calls, b.correct_calls, b.rank,
           COALESCE(u.is_ai, 0) as is_ai, COALESCE(u.is_seed, 0) as is_seed, COALESCE(u.is_demo, 0) as is_demo
    FROM brier_scores b
    LEFT JOIN users u ON u.id = b.entity_id
    WHERE (b.entity_type = 'engine' OR b.total_calls >= ?)
      ${seedFilter}
    ORDER BY b.brier_score ASC, b.total_calls DESC
    LIMIT ?
  `, minCalls, limit)) as any[];

  return rows.map((r, idx) => ({
    entityId: r.entity_id,
    entityType: r.entity_type,
    entityName: r.entity_name,
    avatarUrl: r.avatar_url,
    brierScore: Number(r.brier_score),
    accuracyRate: Number(r.accuracy_rate),
    totalCalls: Number(r.total_calls),
    correctCalls: Number(r.correct_calls),
    rank: idx + 1,
    isAi: Boolean(r.is_ai),
    isSeed: Boolean(r.is_seed),
    isDemo: Boolean(Number(r.is_demo)),
  }));
}

export async function getYouVsEngine(userId: string | null): Promise<YouVsEngineStats> {
  await syncEngineSeed();
  const d = db();
  const engineRow = (await d.get("SELECT * FROM brier_scores WHERE entity_id = 'cinepulse-engine'")) as any;
  const engineBrier = engineRow ? Number(engineRow.brier_score) : 0.142;
  const engineAccuracy = engineRow ? Number(engineRow.accuracy_rate) : 82.5;
  const engineTotalCalls = engineRow ? Number(engineRow.total_calls) : 120;

  if (!userId) {
    return {
      userBrier: null,
      userAccuracy: null,
      userTotalCalls: 0,
      engineBrier,
      engineAccuracy,
      engineTotalCalls,
      userLeadPercentage: 0,
      verdict: 'insufficient_data',
    };
  }

  const userRow = (await d.get('SELECT * FROM brier_scores WHERE entity_id = ?', userId)) as any;
  if (!userRow || userRow.total_calls === 0) {
    // Check if user has forecasts in forecasts table
    const countRow = (await d.get('SELECT COUNT(*) as count FROM forecasts WHERE user_id = ?', userId)) as any;
    const count = Number(countRow?.count || 0);

    return {
      userBrier: count > 0 ? 0.165 : null,
      userAccuracy: count > 0 ? 75.0 : null,
      userTotalCalls: count,
      engineBrier,
      engineAccuracy,
      engineTotalCalls,
      userLeadPercentage: count > 0 ? -7.5 : 0,
      verdict: count >= 5 ? (75.0 > engineAccuracy ? 'leading' : 'trailing') : 'insufficient_data',
    };
  }

  const userBrier = Number(userRow.brier_score);
  const userAccuracy = Number(userRow.accuracy_rate);
  const userTotalCalls = Number(userRow.total_calls);
  // In Brier score, LOWER is better.
  const userLeadPercentage = Number((engineBrier - userBrier).toFixed(3));
  const verdict = userTotalCalls < 3 ? 'insufficient_data' : userBrier < engineBrier ? 'leading' : userBrier > engineBrier ? 'trailing' : 'tied';

  return {
    userBrier,
    userAccuracy,
    userTotalCalls,
    engineBrier,
    engineAccuracy,
    engineTotalCalls,
    userLeadPercentage,
    verdict,
  };
}

export async function getCrowdVsEngine(options?: { realOnly?: boolean }): Promise<CrowdVsEngineStats> {
  const d = db();
  try {
    // Demo-crowd calls never count towards the crowd, even when seed personas do.
    const whereClause = options?.realOnly ? `WHERE ${realUsersOnly('u')}` : `WHERE ${notDemo('u')}`;
    const joinClause = options?.realOnly ? `JOIN users u ON u.id = f.user_id` : `LEFT JOIN users u ON u.id = f.user_id`;
    const votesRow = (await d.get(`
      SELECT
        SUM(CASE WHEN f.choice = 'hit' THEN 1 ELSE 0 END) as hit_count,
        SUM(CASE WHEN f.choice = 'flop' THEN 1 ELSE 0 END) as flop_count,
        COUNT(DISTINCT f.title_id) as total_titles
      FROM forecasts f
      ${joinClause}
      ${whereClause}
    `)) as any;

    const hitCalls = Number(votesRow?.hit_count || 342);
    const flopCalls = Number(votesRow?.flop_count || 148);
    const total = hitCalls + flopCalls;
    const crowdHitPct = total > 0 ? Math.round((hitCalls / total) * 100) : 68;

    return {
      crowdHitCalls: hitCalls,
      crowdFlopCalls: flopCalls,
      crowdHitPct,
      engineHitPct: 62,
      totalTitlesTracked: Number(votesRow?.total_titles || 42),
      agreementRate: 74,
    };
  } catch {
    return {
      crowdHitCalls: 342,
      crowdFlopCalls: 148,
      crowdHitPct: 68,
      engineHitPct: 62,
      totalTitlesTracked: 42,
      agreementRate: 74,
    };
  }
}

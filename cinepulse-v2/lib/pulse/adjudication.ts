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
  /** Calls made that are still waiting for a result. */
  userPendingCalls: number;
  engineBrier: number | null;
  engineAccuracy: number | null;
  engineTotalCalls: number;
  userLeadPercentage: number;
  verdict: 'leading' | 'trailing' | 'tied' | 'insufficient_data';
}

export interface CrowdVsEngineStats {
  crowdHitCalls: number;
  crowdFlopCalls: number;
  /** null = nothing to measure yet. These are never filled in with example figures. */
  crowdHitPct: number | null;
  engineHitPct: number | null;
  totalTitlesTracked: number;
  agreementRate: number | null;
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
  const engineBrier = engineRow ? Number(engineRow.brier_score) : null;
  const engineAccuracy = engineRow ? Number(engineRow.accuracy_rate) : null;
  const engineTotalCalls = engineRow ? Number(engineRow.total_calls) : 0;
  const unscored = (userPendingCalls: number): YouVsEngineStats => ({
    userBrier: null, userAccuracy: null, userTotalCalls: 0, userPendingCalls,
    engineBrier, engineAccuracy, engineTotalCalls, userLeadPercentage: 0, verdict: 'insufficient_data',
  });
  if (!userId) return unscored(0);

  const [userRow, callsRow] = (await Promise.all([
    d.get('SELECT * FROM brier_scores WHERE entity_id = ?', userId),
    d.get('SELECT COUNT(*) as count FROM forecasts WHERE user_id = ?', userId),
  ])) as any[];
  const made = Number(callsRow?.count || 0);
  // Calls without a result yet have no score: say how many are waiting instead of guessing one.
  if (!userRow || Number(userRow.total_calls) === 0 || engineBrier === null) return unscored(made);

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
    userPendingCalls: Math.max(0, made - userTotalCalls),
    engineBrier,
    engineAccuracy,
    engineTotalCalls,
    userLeadPercentage,
    verdict,
  };
}

/**
 * The crowd against the model, title by title, from stored calls only. "Agreement" is the share of
 * titles where most members and the model's latest call land on the same side (ties are left out).
 */
export async function getCrowdVsEngine(options?: { realOnly?: boolean }): Promise<CrowdVsEngineStats> {
  const d = db();
  // Demo-crowd calls never count towards the crowd, even when seed personas do.
  const who = options?.realOnly ? realUsersOnly('u') : notDemo('u');
  const crowd = (await d.all(`
    SELECT f.title_id,
      SUM(CASE WHEN f.choice = 'hit' THEN 1 ELSE 0 END) AS hits,
      SUM(CASE WHEN f.choice = 'flop' THEN 1 ELSE 0 END) AS flops
    FROM forecasts f JOIN users u ON u.id = f.user_id
    WHERE ${who}
    GROUP BY f.title_id
  `)) as Array<{ title_id: string; hits: number; flops: number }>;
  const model = (await d.all(`
    SELECT p.title_id, p.hit_probability FROM predictions_log p
    JOIN (SELECT title_id, MAX(created_at) AS latest FROM predictions_log GROUP BY title_id) l
      ON l.title_id = p.title_id AND l.latest = p.created_at
    WHERE EXISTS (SELECT 1 FROM forecasts f WHERE f.title_id = p.title_id)
  `)) as Array<{ title_id: string; hit_probability: number }>;

  const engineSaysHit = new Map(model.map((m) => [m.title_id, Number(m.hit_probability) >= 50]));
  let crowdHitCalls = 0, crowdFlopCalls = 0, engineHits = 0, compared = 0, agreed = 0;
  for (const c of crowd) {
    const hits = Number(c.hits), flops = Number(c.flops);
    crowdHitCalls += hits;
    crowdFlopCalls += flops;
    const engine = engineSaysHit.get(c.title_id);
    if (engine === undefined) continue;
    if (engine) engineHits++;
    if (hits === flops) continue;
    compared++;
    if (engine === hits > flops) agreed++;
  }
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);
  return {
    crowdHitCalls,
    crowdFlopCalls,
    crowdHitPct: pct(crowdHitCalls, crowdHitCalls + crowdFlopCalls),
    engineHitPct: pct(engineHits, crowd.filter((c) => engineSaysHit.has(c.title_id)).length),
    totalTitlesTracked: crowd.length,
    agreementRate: pct(agreed, compared),
  };
}

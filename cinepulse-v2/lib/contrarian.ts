import { db } from './db';
import { getPulse } from './pulse';
import { getPrediction } from './prediction';
import { titleById, titleIdAvailable } from './catalog';
import { SCORE_THRESHOLDS } from './scoreThresholds';
import { getOmdbRatingsCached, getOmdbRatingsByTitle } from './fetchers/omdb';
import type { Title } from './types';

export interface ContrarianItem {
  title: Title;
  modelHitProbability: number;
  communityHitProbability: number;
  humanHitProbability?: number | null;
  aiCrewHitProbability?: number | null;
  threeWaySplit?: {
    model: number;
    aiCrew: number;
    humans: number;
  };
  criticsScore?: {
    rottenTomatoesPct: number | null;
    metascore: number | null;
    imdbRating: number | null;
    summary: string | null;
  };
  divergence: number;
  contrarianSide: 'model_bull_community_bear' | 'model_bear_community_bull';
  reasoning: {
    modelDrivers: string[];
    communitySummary: string;
    divergenceReason: string;
  };
}

/**
 * Finds releases where the algorithmic model forecast and the community crowd wisdom disagree
 * by at least CONTRARIAN_DIVERGENCE_PERCENT (default 20%).
 */
export async function getContrarianReleases(): Promise<ContrarianItem[]> {
  const d = db();
  
  // Find titles with community forecasts
  const titlesWithCalls = ((await d.all(`
    SELECT title_id, COUNT(*) as call_count
    FROM forecasts
    WHERE title_id LIKE 'movie-%' OR title_id LIKE 'tv-%' OR title_id LIKE 'demo-%'
    GROUP BY title_id
    HAVING COUNT(*) >= 1
    ORDER BY call_count DESC
    LIMIT 200
  `)) as unknown as { title_id: string; call_count: number }[])
    // Demo/seed ids (demo-* in TMDB mode, fake low ids, ...) can't be opened in this catalog.
    .filter(r => titleIdAvailable(r.title_id))
    .slice(0, 30);

  const results: ContrarianItem[] = [];

  // Up to 5 titles are evaluated at once (each needs the title, its pulse, the model call and OMDb);
  // one at a time, 30 titles made this endpoint very slow. Results are sorted below, so order of
  // completion doesn't matter.
  const evaluate = async (title_id: string): Promise<void> => {
    try {
      const title = await titleById(title_id);
      // Only live calls clash: once a title is out, its forecasts are locked.
      if (title.status !== 'upcoming') return;
      const pulse = await getPulse(title_id);
      if (pulse.count < 1) return;

      const pred = await getPrediction(title_id, title);
      // 0/0 means the model abstained; there's no model number to disagree with.
      if (pred.hitProbability === 0 && pred.flopProbability === 0) return;
      const modelProb = pred.hitProbability;
      const commProb = pulse.hitShare ?? (pulse.count > 0 ? Math.round((pulse.hit / pulse.count) * 100) : 50);
      const divergence = Math.abs(modelProb - commProb);

      if (divergence >= SCORE_THRESHOLDS.CONTRARIAN_DIVERGENCE_PERCENT) {
        const contrarianSide = modelProb > commProb 
          ? 'model_bull_community_bear' 
          : 'model_bear_community_bull';

        const modelDrivers = (pred.explanation?.topDrivers || ['Historical genre performance', 'Budget scale']).slice(0, 3);
        const communitySummary = commProb >= 50
          ? `Community is bullish (${commProb}% Hit across ${pulse.count} calls)`
          : `Community is skeptical (${100 - commProb}% Flop across ${pulse.count} calls)`;

        let divergenceReason = '';
        if (contrarianSide === 'model_bull_community_bear') {
          divergenceReason = 'Model favors the seasonal window and genre baseline, while community sentiment remains cautious.';
        } else {
          divergenceReason = 'Community excitement outpaces historical box-office priors; model discounts due to budget tier or studio track record.';
        }

        const humanProb = pulse.humanHitShare != null ? Math.round(pulse.humanHitShare * 100) : null;
        const aiProb = pulse.aiHitShare != null ? Math.round(pulse.aiHitShare * 100) : null;

        let criticsScore: ContrarianItem['criticsScore'] = undefined;
        try {
          const imdbId = (title as any).imdbId || (title as any).externalIds?.imdb_id;
          const omdb = imdbId ? (await getOmdbRatingsCached(imdbId)) : null;
          if (omdb && (omdb.rottenTomatoesPct !== null || omdb.metascore !== null || omdb.imdbRating !== null)) {
            const parts: string[] = [];
            if (omdb.rottenTomatoesPct !== null) parts.push(`RT ${omdb.rottenTomatoesPct}%`);
            if (omdb.metascore !== null) parts.push(`Metascore ${omdb.metascore}`);
            if (omdb.imdbRating !== null) parts.push(`IMDb ${omdb.imdbRating}/10`);
            criticsScore = {
              rottenTomatoesPct: omdb.rottenTomatoesPct,
              metascore: omdb.metascore,
              imdbRating: omdb.imdbRating,
              summary: parts.join(' · '),
            };
          }
        } catch { /* omdb non-blocking */ }

        results.push({
          title,
          modelHitProbability: modelProb,
          communityHitProbability: commProb,
          humanHitProbability: humanProb,
          aiCrewHitProbability: aiProb,
          threeWaySplit: {
            model: modelProb,
            aiCrew: aiProb ?? commProb,
            humans: humanProb ?? commProb
          },
          criticsScore,
          divergence,
          contrarianSide,
          reasoning: {
            modelDrivers,
            communitySummary,
            divergenceReason,
          },
        });
      }
    } catch {}
  };
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(5, titlesWithCalls.length) }, async () => {
    while (nextIndex < titlesWithCalls.length) {
      const { title_id } = titlesWithCalls[nextIndex++];
      await evaluate(title_id);
    }
  }));

  // No fabricated fallback: an empty list renders the desk's empty state.
  return results.sort((a, b) => b.divergence - a.divergence);
}


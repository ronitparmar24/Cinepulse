'use client';
/**
 * Ask the Crew — three AI critic personas, picked to suit the title, answering three questions.
 * Everything is generated server-side from the title's forecast, reception and TMDB
 * recommendations (lib/ai/crew.ts); one request brings all three questions, so the switch is instant.
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Film, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import { AiBadge } from './AiBadge';
import { api } from './client';
import { useApp } from './Context';
import type { AskTheCrewResponse, CrewQuestionPanel } from '@/lib/ai/types';
import { CREW_QUESTIONS } from '@/lib/ai/types';

function ago(iso: string | undefined): string | null {
  if (!iso) return null;
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(mins) || mins < 0) return null;
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function AskTheCrew({ titleId }: { titleId: string }) {
  const { openTitle } = useApp();
  const isTv = titleId.startsWith('tv-');
  const [selected, setSelected] = useState(CREW_QUESTIONS[0].key);
  const [data, setData] = useState<AskTheCrewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setData(null);
    const load = (attempt: number): void => {
      api<AskTheCrewResponse>(`/ai/ask-the-crew?titleId=${encodeURIComponent(titleId)}`)
        .then((res) => { if (active) { setData(res); setLoading(false); } })
        .catch((err) => {
          if (!active) return;
          if (attempt < 1) { setTimeout(() => active && load(attempt + 1), 1500); return; }
          setError(err?.message || 'The crew could not be reached. Try again in a moment.');
          setLoading(false);
        });
    };
    load(0);
    return () => { active = false; };
  }, [titleId]);

  const questions: CrewQuestionPanel[] = useMemo(() => {
    if (data?.questions?.length) return data.questions;
    if (data) return [{ key: data.questionKey, label: data.questionText, takes: data.takes, verdict: null }];
    return CREW_QUESTIONS.map((q) => ({ key: q.key, label: isTv && q.key === 'theatre_worth' ? 'Worth the binge?' : q.label, takes: [], verdict: null }));
  }, [data, isTv]);
  const qIndex = Math.max(0, questions.findIndex((q) => q.key === selected));
  const current = questions[qIndex];
  const takes = current?.takes ?? [];
  const verdict = current?.verdict ?? null;
  const updated = ago(data?.computedAt);

  return (
    <div className="ask-the-crew-container cx" role="region" aria-label="Ask the Crew simulated critics">
      <div className="cx-head">
        <div>
          <span className="ovx-eyebrow"><Sparkles size={13} aria-hidden="true" /> Simulated critic panel</span>
          <h3>Ask the Crew <AiBadge size="sm" /></h3>
          <p>Three AI critics, picked for this {isTv ? 'series' : 'film'}, make their calls from live trailer, tracking and press signals.</p>
        </div>
      </div>

      <div
        className="cx-switch"
        role="tablist"
        aria-label="Crew questions"
        style={{ '--q': qIndex, '--n': questions.length } as CSSProperties}
      >
        <span className="cx-switch-thumb" aria-hidden="true" />
        {questions.map((q) => (
          <button
            key={q.key}
            type="button"
            role="tab"
            aria-selected={selected === q.key}
            className={selected === q.key ? 'is-active' : ''}
            onClick={() => setSelected(q.key)}
          >
            {q.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="cx-grid" aria-busy="true">
          {[0, 1, 2].map((i) => <div key={i} className="cx-card cx-skeleton" />)}
        </div>
      ) : error ? (
        <p className="cx-empty">{error}</p>
      ) : takes.length > 0 ? (
        <div key={selected}>
          {verdict && verdict.tone !== 'neutral' && (
            <div className="cx-consensus" aria-label={`${verdict.text}: ${verdict.yes} of ${verdict.total} critics say ${verdict.yesLabel ?? 'yes'}`}>
              <span className="cx-consensus-label">
                {verdict.label}
                <b className={verdict.tone === 'hit' ? 'is-hit' : 'is-flop'}>{verdict.text}</b>
              </span>
              <span className="cx-consensus-bar" aria-hidden="true">
                <span className="is-hit" style={{ width: `${verdict.lean}%` }} />
              </span>
              <span className="cx-consensus-count">{verdict.yes}/{verdict.total} {(verdict.yesLabel ?? 'yes').toLowerCase()} · {verdict.lean}% lean</span>
            </div>
          )}
          <div className="cx-grid">
            {takes.map((take, i) => {
              const words = `“${take.take}”`.split(/\s+/);
              const tone = current?.key === 'best_comparison' ? 'compare' : take.choice;
              return (
                <article key={take.personaId} className={`cx-card ovx-spot is-${tone}`} style={{ '--i': i } as CSSProperties}>
                  <div className="cx-author">
                    <span className="cx-avatar">
                      <img src={take.avatarUrl} alt="" width={38} height={38} loading="lazy" />
                    </span>
                    <div className="cx-author-text">
                      <b>{take.displayName} <AiBadge size="sm" /></b>
                      <small>{take.archetype}</small>
                    </div>
                    {take.tasteMatchPercent ? <span className="cx-taste" title="Taste match with you">{take.tasteMatchPercent}%</span> : null}
                  </div>
                  {tone === 'compare' ? (
                    take.compare ? (
                      <button type="button" className="cx-compare" onClick={() => openTitle(take.compare!.id)} aria-label={`Open ${take.compare.title}`}>
                        <span className="cx-compare-poster">
                          {take.compare.poster ? <img src={take.compare.poster} alt="" loading="lazy" /> : <Film size={14} aria-hidden="true" />}
                        </span>
                        <span className="cx-compare-text">
                          <small>{take.verdictLabel ?? 'Closest to'}</small>
                          <b>{take.compare.title}</b>
                        </span>
                        <span className="cx-verdict-num">{take.confidence}%</span>
                      </button>
                    ) : (
                      <div className="cx-verdict"><span className="cx-verdict-label">{take.verdictLabel ?? 'Feels like'}</span></div>
                    )
                  ) : (
                    <div className="cx-verdict">
                      <span className="cx-verdict-label">
                        {take.choice === 'hit' ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                        {take.verdictLabel ?? (take.choice === 'hit' ? 'Hit' : 'Flop')}
                      </span>
                      <span className="cx-meter" aria-hidden="true"><span style={{ width: `${take.confidence}%` }} /></span>
                      <span className="cx-verdict-num">{take.confidence}%</span>
                    </div>
                  )}
                  <p className="cx-take" aria-label={take.take}>
                    {words.map((w, wi) => (
                      <span key={wi} aria-hidden="true" style={{ '--w': wi } as CSSProperties}>{w} </span>
                    ))}
                  </p>
                </article>
              );
            })}
          </div>
          {(data?.basis || updated) && (
            <p className="cx-basis">
              {data?.basis}{data?.basis && updated ? ' · ' : ''}{updated ? `updated ${updated}` : ''}
            </p>
          )}
        </div>
      ) : (
        <p className="cx-empty">The crew hasn&apos;t weighed in on this one yet. Check back shortly.</p>
      )}
    </div>
  );
}

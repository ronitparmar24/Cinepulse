'use client';
import { useState, useEffect } from 'react';
import { CheckCircle2, TrendingUp, AlertCircle, BarChart3, Database, ShieldCheck, Cpu, Clock, RotateCcw } from 'lucide-react';
import type { AccuracyDashboardData } from '@/lib/accuracy/backtest';
import { api, money } from './client';
import { ErrorBox } from './UI';
import { getCachedAccuracy, setCachedAccuracy, formatCacheAge } from './catalogCache';
import { CountUp, GrowBar, PkHero, Ring, Sparkline, stagger, useReveal } from './PredictKit';

const monthYear = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });

function AccuracySkeleton() {
  return (
    <div className="accuracy-container" aria-busy="true" role="status" aria-label="Loading accuracy benchmarks">
      <div className="ex-skel" style={{ height: 190, borderRadius: 26, margin: '6px 0 22px' }} />
      <div className="pk-kpis">{[0, 1, 2, 3].map((i) => <div key={i} className="ex-skel pk-skel-kpi" style={stagger(i)} />)}</div>
      <div className="ex-skel pk-skel-section" />
      <div className="ex-skel pk-skel-section" />
    </div>
  );
}

export function AccuracyView() {
  const cached = getCachedAccuracy();
  const [data, setData] = useState<AccuracyDashboardData | null>(cached ? cached.data : null);
  const [, setLoading] = useState(!cached);
  const [cacheMeta, setCacheMeta] = useState<{cachedAt:number;fromCache:boolean}|null>(
    cached ? {cachedAt: cached.cachedAt, fromCache: true} : null
  );
  const [nonce, setNonce] = useState(0);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (cached && !cached.isExpired && nonce === 0) {
      return;
    }
    setLoadError('');
    api<AccuracyDashboardData>('/accuracy')
      .then((res) => {
        setData(res);
        setCachedAccuracy(res);
        setCacheMeta({cachedAt: Date.now(), fromCache: false});
      })
      .catch((e) => setLoadError((e as Error).message || 'Couldn’t load the accuracy report.'))
      .finally(() => setLoading(false));
  }, [nonce]);

  const revealRef = useReveal<HTMLDivElement>(data);

  if (!data && loadError) return <div className="section"><ErrorBox message={loadError} retry={() => setNonce((n) => n + 1)} /></div>;
  if (!data) return <AccuracySkeleton />;

  const s = data.summary;
  if (data.status !== 'ok' || !s.totalEvaluatedTitles) {
    return (
      <div className="accuracy-container" ref={revealRef}>
        <PkHero icon={ShieldCheck} kicker="Model accuracy" title={<>How accurate is <em>the forecast?</em></>} sub="The backtest hasn't been run on this installation yet. Live calls appear below as they resolve." />
      </div>
    );
  }
  const maxTier = Math.max(1, ...data.budgetTierErrors.map((t) => t.mapePercent));
  const maxGenre = Math.max(1, ...data.genreErrors.map((g) => g.mapePercent));

  return (
    <div className="accuracy-container" ref={revealRef}>
      <PkHero
        icon={ShieldCheck}
        kicker="Model accuracy, in the open"
        title={<>How accurate is <em>the forecast?</em></>}
        aside={cacheMeta && (
          <span className="catalog-sync-indicator" title="Accuracy benchmarks cached for 1 hour to protect database & API quota.">
            <Clock size={10} style={{verticalAlign:'middle'}}/>
            {cacheMeta.fromCache ? `Cached (${formatCacheAge(cacheMeta.cachedAt).ageText})` : 'Synced'} · Refresh in {formatCacheAge(cacheMeta.cachedAt).remainingMinutes}m
            <button
              className="catalog-sync-btn"
              onClick={() => setNonce(n => n + 1)}
              title="Refresh accuracy benchmarks now"
              aria-label="Refresh accuracy benchmarks now"
            >
              <RotateCcw size={10}/>
            </button>
          </span>
        )}
        sub={`We ran the live model on ${s.totalEvaluatedTitles} released films, using only what was known before each release, and checked it against what they actually grossed. ${s.hitRate}% of them were hits.`}
      />

      {/* Summary KPI gauges */}
      <div className="pk-kpis">
        <div className="pk-kpi glass ex-in" style={stagger(0, 70)}>
          {/* Brier skill vs a coin flip (0.25): the ring fills as the score approaches 0. */}
          <Ring fill={Math.max(0, 1 - s.brierScore / 0.25)} label={`Brier score ${s.brierScore.toFixed(3)}`}><b>{s.brierScore.toFixed(2)}</b><small>BRIER</small></Ring>
          <div className="pk-kpi-text"><span>Hit/flop Brier score</span><CountUp value={s.brierScore} decimals={3} className="mint" /><small>0 is perfect, 0.25 is a coin flip. Always guessing the base rate scores {s.baselineBrier.toFixed(3)}.</small></div>
        </div>
        <div className="pk-kpi glass ex-in" style={stagger(1, 70)}>
          <Ring fill={s.hitFlopAccuracy / 100} tone="lavender" label={`Hit or flop called right ${s.hitFlopAccuracy}%`}><b>{Math.round(s.hitFlopAccuracy)}%</b></Ring>
          <div className="pk-kpi-text"><span>Hit or flop called right</span><CountUp value={s.hitFlopAccuracy} decimals={1} suffix="%" /><small>The side the model leaned (50%+ = hit) matched the result</small></div>
        </div>
        <div className="pk-kpi glass ex-in" style={stagger(2, 70)}>
          <Ring fill={1 - s.overallMape / 100} tone="amber" label={`Median absolute percentage error ${s.overallMape}%`}><b>{Math.round(s.overallMape)}%</b></Ring>
          <div className="pk-kpi-text"><span>Median gross error</span><CountUp value={s.overallMape} decimals={1} suffix="%" /><small>How far the most-likely gross typically was from the real one</small></div>
        </div>
        <div className="pk-kpi glass ex-in" style={stagger(3, 70)}>
          <Ring fill={s.intervalCoverage / 100} tone="mint" label={`Range coverage ${s.intervalCoverage}%`}><b>{Math.round(s.intervalCoverage)}%</b></Ring>
          <div className="pk-kpi-text"><span>Landed inside the range</span><CountUp value={s.intervalCoverage} decimals={1} suffix="%" /><small>Real gross between the floor and ceiling (aim: about 80%) · <CountUp value={s.totalEvaluatedTitles} /> films</small></div>
        </div>
      </div>

      {/* Benchmark Head-to-Head */}
      <section className="accuracy-section glass">
        <div className="section-title-wrap">
          <BarChart3 size={20} className="mint" />
          <h2>Does it beat a simple guess?</h2>
        </div>
        <p className="section-sub muted">
          The same films, scored against baselines anyone could compute. If the model can&apos;t beat these, it isn&apos;t adding anything.
        </p>
        <div className="benchmark-table-wrap">
          <table className="benchmark-table">
            <thead>
              <tr>
                <th>Measure</th>
                <th>Simple baseline</th>
                <th>CinePulse model</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {data.benchmarkComparison.map((b, idx) => (
                <tr key={idx} className="ex-in" style={stagger(idx)}>
                  <td><strong>{b.metric}</strong></td>
                  <td className="muted">{b.baseline} <small>({b.baselineLabel})</small></td>
                  <td className="highlight-col"><strong>{b.model}</strong></td>
                  <td className="lift-col"><span className={b.better ? 'lift-pill' : 'lift-pill is-worse'}>{b.better ? 'Model better' : 'Baseline better'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Reliability Curve (Calibration Diagram) */}
      <section className="accuracy-section glass">
        <div className="section-title-wrap">
          <Cpu size={20} className="mint" />
          <h2>When it says 70%, is it right 70% of the time?</h2>
        </div>
        <p className="section-sub muted">
          Films grouped by the hit chance the model gave them, next to how many in each group actually were hits.
        </p>
        <div className="pk-calib-wrap">
          <div>
            <div className="calibration-grid pk-rv">
              {data.reliabilityCurve.map((bin, i) => (
                <div key={i} className="calib-bar-col">
                  <div className="calib-bars-wrap">
                    <div
                      className="calib-bar predicted"
                      style={{ height: `${bin.predictedProbability}%`, animationDelay: `${i * 50}ms` }}
                      title={`Predicted: ${bin.predictedProbability}%`}
                    />
                    <div
                      className="calib-bar observed"
                      style={{ height: `${bin.observedHitFrequency}%`, animationDelay: `${i * 50 + 120}ms` }}
                      title={`Observed: ${bin.observedHitFrequency}%`}
                    />
                  </div>
                  <div className="calib-label">{bin.binRange}</div>
                  <small className="calib-samples">{bin.sampleCount} titles</small>
                </div>
              ))}
            </div>
            <div className="calib-legend">
              <span><i className="legend-dot predicted-dot" /> Nominal Predicted %</span>
              <span><i className="legend-dot observed-dot" /> Realized Hit Frequency %</span>
            </div>
          </div>
          <div className="pk-calib-curve">
            <h4>Calibration curve</h4>
            <Sparkline
              height={110}
              label="Observed hit rate against the predicted chance, per group"
              series={[
                { values: data.reliabilityCurve.map((b) => b.predictedProbability), tone: 'muted', dashed: true },
                { values: data.reliabilityCurve.map((b) => b.observedHitFrequency), tone: 'mint' },
              ]}
            />
            <p>Solid line: actual hit rate per group. Dashed: perfect calibration. The closer they are, the more the odds can be trusted.</p>
          </div>
        </div>
      </section>

      {/* Error Breakdown By Budget Tier & Genre */}
      <div className="accuracy-two-col">
        <section className="accuracy-section glass">
          <div className="section-title-wrap">
            <TrendingUp size={18} className="mint" />
            <h3>Error by Budget Tier</h3>
          </div>
          <div className="tier-error-list">
            {data.budgetTierErrors.map((t, idx) => (
              <div key={idx} className="tier-error-item">
                <div className="tier-meta">
                  <strong>{t.tier} Tier</strong>
                  <span className="muted">{t.rangeLabel} · {t.sampleCount} titles</span>
                </div>
                <div className="tier-stat">
                  <span className="tier-mape">{t.mapePercent}% MAPE</span>
                  <small className="muted">MAE: ${t.maeMillionsUsd}M</small>
                </div>
                <GrowBar className="pk-tier-bar" value={(t.mapePercent / maxTier) * 100} tone="amber" delay={idx * 70} />
              </div>
            ))}
          </div>
        </section>

        <section className="accuracy-section glass">
          <div className="section-title-wrap">
            <BarChart3 size={18} className="mint" />
            <h3>Error by Primary Genre</h3>
          </div>
          <div className="tier-error-list">
            {data.genreErrors.map((g, idx) => (
              <div key={idx} className="tier-error-item">
                <div className="tier-meta">
                  <strong>{g.genre}</strong>
                  <span className="muted">{g.sampleCount} evaluated releases</span>
                </div>
                <div className="tier-stat">
                  <span className="tier-mape">{g.mapePercent}% MAPE</span>
                </div>
                <GrowBar className="pk-tier-bar" value={(g.mapePercent / maxGenre) * 100} tone="amber" delay={idx * 70} />
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Named examples, both ways */}
      <div className="accuracy-two-col">
        {([['Best confident calls', data.bestCalls], ['Biggest misses', data.worstCalls]] as const).map(([heading, calls]) => (
          <section key={heading} className="accuracy-section glass">
            <div className="section-title-wrap">
              {heading === 'Biggest misses' ? <AlertCircle size={18} className="coral" /> : <CheckCircle2 size={18} className="mint" />}
              <h3>{heading}</h3>
            </div>
            <div className="tier-error-list">
              {calls.map((c) => (
                <div key={c.title + c.releaseDate} className="tier-error-item">
                  <div className="tier-meta">
                    <strong>{c.title}</strong>
                    <span className="muted">{monthYear(c.releaseDate)} · said {c.hitProbability}% hit · budget {money(c.budgetUsd)}</span>
                  </div>
                  <div className="tier-stat">
                    <span className={c.actualHit ? 'tag-hit' : 'tag-flop'}>{c.actualHit ? 'HIT' : 'FLOP'}</span>
                    <small className="muted">{money(c.revenueUsd)} actual</small>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      <section className="accuracy-section glass">
        <div className="section-title-wrap">
          <Cpu size={18} className="mint" />
          <h3>How this was measured</h3>
        </div>
        <p className="section-sub muted">{data.method}</p>
        <p className="section-sub muted">{data.sample} Run {data.generatedAt ? new Date(data.generatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''} with {data.modelVersion}. Live calls also use trailer views, Trakt and press, so their accuracy can differ; they are logged below and scored as they resolve.</p>
      </section>

      {/* Serve-Time Audit Log */}
      <section className="accuracy-section glass">
        <div className="section-title-wrap">
          <Database size={20} className="mint" />
          <h2>Live calls on this site</h2>
        </div>
        <p className="section-sub muted">
          Calls the site actually made, saved when they were made and frozen on release day. {data.recentLoggedPredictions.length ? '' : 'None logged yet.'}
        </p>
        <div className="log-table-wrap">
          <table className="log-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Model</th>
                <th>P10 – P90 Band</th>
                <th>P50 Median Forecast</th>
                <th>Hit Prob</th>
                <th>Actual Box Office</th>
                <th>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {data.recentLoggedPredictions.map((log, i) => (
                <tr key={log.id} className="ex-in" style={stagger(i)}>
                  <td><strong>{log.titleName}</strong></td>
                  <td><span className="mini-pill">{log.modelVersion}</span></td>
                  <td className="muted">
                    {log.predictedP10 ? `${money(log.predictedP10)} – ${money(log.predictedP90 || 0)}` : '—'}
                  </td>
                  <td><strong>{log.predictedP50 ? money(log.predictedP50) : '—'}</strong></td>
                  <td><span className="pk-prob-cell"><GrowBar value={log.hitProbability} tone={log.hitProbability >= 55 ? 'mint' : 'coral'} delay={Math.min(i, 12) * 40} /><span className="prob-pill">{log.hitProbability}%</span></span></td>
                  <td><strong>{log.actualRevenue ? money(log.actualRevenue) : 'Pending final release'}</strong></td>
                  <td>
                    {log.actualHit !== null ? (
                      log.actualHit ? (
                        <span className="tag-hit"><CheckCircle2 size={13} /> HIT</span>
                      ) : (
                        <span className="tag-flop"><AlertCircle size={13} /> FLOP</span>
                      )
                    ) : (
                      <span className="tag-open">Tracking</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

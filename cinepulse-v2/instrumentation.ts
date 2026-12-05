/**
 * Runs once when a server instance starts: report configuration problems early.
 *
 * On Vercel every cold start is a new instance, so warnings printed here repeated all day in the
 * runtime logs. There, warnings print once per deployment in the build log instead (next.config.ts
 * runs the same check at build time); errors still print at runtime, since they break requests.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { checkEnvironment } = await import('./lib/env');
  const onVercelRuntime = Boolean(process.env.VERCEL) && process.env.NEXT_PHASE !== 'phase-production-build';
  for (const p of checkEnvironment()) {
    if (onVercelRuntime && p.level !== 'error') continue;
    (p.level === 'error' ? console.error : console.warn)(`[CINEPULSE CONFIG] ${p.level.toUpperCase()}: ${p.message}`);
  }
}

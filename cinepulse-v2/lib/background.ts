/**
 * Work that should happen after the response is sent (emails, cache refreshes, titles).
 *
 * On Vercel a function is frozen as soon as it responds, so a promise simply left running ("void
 * sendEmail()") may never finish. Next's `after()` keeps the function alive until the task is
 * done. Outside a request (tests, scripts, cron helpers) `after()` throws, and the task just runs
 * now. Errors are logged, never thrown: background work must not break the request that started it.
 */
export function runAfterResponse(label: string, task: () => Promise<unknown> | unknown): void {
  const run = async () => {
    try {
      await task();
    } catch (error) {
      console.warn(`[CINEPULSE BG] ${label} failed:`, error instanceof Error ? error.message : error);
    }
  };
  import('next/server')
    .then(({ after }) => {
      try {
        after(run);
      } catch {
        void run();
      }
    })
    .catch(() => { void run(); });
}

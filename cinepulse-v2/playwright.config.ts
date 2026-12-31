import { defineConfig, devices } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const PORT = 3101;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/**
 * Every key in .env.local, blanked. The tests create and delete accounts, so on a developer's
 * machine the server they run against must not reach the real database or Supabase.
 * (Next only fills in variables that are not already set, and an empty one counts as set.)
 */
const blankedLocalEnv = existsSync('.env.local')
  ? Object.fromEntries([...readFileSync('.env.local', 'utf8').matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map((m) => [m[1], '']))
  : {};

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  timeout: 60_000,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // "github" writes each failure onto the run's summary page, so it can be read without the log.
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: ORIGIN,
    headless: true,
    // A renamed button fails in seconds and says which one, instead of using up the whole test's time.
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    // CI has just built the app, so it tests that build; locally the dev server needs no build.
    command: `npm run ${process.env.CI ? 'start' : 'dev'} -- --port ${PORT}`,
    url: `${ORIGIN}/api/config`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      ...blankedLocalEnv,
      DATABASE_URL: '',
      CATALOG_MODE: 'demo',
      DATABASE_PATH: join(tmpdir(), `cinepulse-browser-${randomUUID()}.db`),
      APP_ORIGIN: ORIGIN,
      ADMIN_EMAILS: 'admin@example.test', // tests/verification.spec.ts
      ALLOW_DEV_AUTH: '1', // shows sign-in codes on screen instead of emailing them; ignored on Vercel
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

import { test, expect } from '@playwright/test';
import { signInWithNewAccount } from './helpers/account';
import { violations } from './helpers/a11y';

const ADMIN = 'admin@example.test'; // the one admin on the test server (playwright.config.ts)

test('an admin sees which film was opened, opens it, and reads the audit log', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const name = `Tara ${Date.now() % 100000}`;
  await signInWithNewAccount(page, name, baseURL!);
  const headers = { Origin: baseURL! };
  for (let i = 0; i < 2; i++) expect((await page.request.post('/api/analytics', { headers, data: { eventType: 'movie_opened', metadata: { titleId: 'demo-neon', tab: 'reviews' } } })).ok()).toBe(true);
  const film = ((await (await page.request.get('/api/title/demo-neon')).json()) as { title: { title: string } }).title.title;

  const office = await browser.newContext({ baseURL, reducedMotion: 'reduce' });
  const admin = await office.newPage();
  const account = { headers, data: { name: 'Site Admin', email: ADMIN, password: 'local-test-password-7391' } };
  let joined = await admin.request.post('/api/auth/register', account);
  if (joined.status() === 409) joined = await admin.request.post('/api/auth/login', account); // another test made the account first
  expect(joined.ok(), await joined.text()).toBe(true);

  await admin.goto('/admin?tab=activity');
  await admin.getByLabel('Search activity').fill(name);
  const row = admin.locator('.cpa-log-row', { hasText: film });
  await expect(row).toHaveCount(1); // the two opens are one line…
  await expect(row).toContainText('2×'); // …with a count
  await expect(row).toContainText('Reviews tab');
  await expect(admin.locator('main')).not.toContainText('NaN');
  expect(await violations(admin)).toEqual([]);
  await row.click();
  const panel = admin.getByRole('dialog', { name: 'Film details' });
  await expect(panel.getByRole('heading', { name: film })).toBeVisible();
  await expect(panel.getByText('This film on CinePulse')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Open film page' })).toHaveAttribute('href', '/?title=demo-neon&tab=reviews');
  await expect(panel.locator('.cpa-mini').getByText(name)).toBeVisible();
  expect(await violations(admin)).toEqual([]);
  await panel.getByRole('button', { name: 'All its activity' }).click();
  await expect(panel).toHaveCount(0);
  await expect(admin.getByRole('button', { name: `${film} Clear this filter` })).toBeVisible();

  await admin.getByRole('tab', { name: 'Audit log' }).click();
  await admin.getByLabel('Search the audit log').fill(name);
  const joinedRow = admin.locator('.cpa-log-row', { hasText: 'created an account' });
  await expect(joinedRow).toHaveCount(1);
  await joinedRow.click();
  await expect(joinedRow).toHaveAttribute('aria-expanded', 'true');
  await expect(admin.locator('.cpa-log-more')).toContainText('password');
  expect(await violations(admin)).toEqual([]);
  await admin.locator('.cpa-log-more').getByRole('button', { name: /^Only @/ }).click();
  await expect(admin.getByRole('button', { name: /^By @.* Clear this filter$/ })).toBeVisible();
  await office.close();
});

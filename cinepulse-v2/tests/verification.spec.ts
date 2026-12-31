import { test, expect } from '@playwright/test';
import { signInWithNewAccount } from './helpers/account';
import { violations } from './helpers/a11y';

const ADMIN = 'admin@example.test'; // the one admin on the test server (playwright.config.ts)

test('a member asks for the blue tick, an admin gives it, and it shows by their name', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const name = `Nila ${Date.now() % 100000}`;
  await signInWithNewAccount(page, name, baseURL!);
  await page.goto('/');
  await page.getByLabel('Open your profile', { exact: true }).click();
  const profile = page.getByRole('dialog');
  await profile.getByRole('button', { name: 'Request', exact: true }).click();
  await profile.getByRole('button', { name: 'Send request' }).click();
  await expect(profile.getByText('Pick what describes you best.')).toBeVisible();
  await profile.getByText('Critic or journalist').click();
  await profile.getByLabel(/Why should people know/).fill('I write the Friday film column in a daily newspaper.');
  await profile.getByLabel(/A link that shows it/).fill('https://example.com/column');
  expect(await violations(page, '.vf-card')).toEqual([]);
  await profile.getByRole('button', { name: 'Send request' }).click();
  await expect(profile.getByText('Your request is with the team')).toBeVisible();

  const office = await browser.newContext({ baseURL, reducedMotion: 'reduce' });
  const admin = await office.newPage();
  const account = { headers: { Origin: baseURL! }, data: { name: 'Site Admin', email: ADMIN, password: 'local-test-password-7391' } };
  let joined = await admin.request.post('/api/auth/register', account);
  if (joined.status() === 409) joined = await admin.request.post('/api/auth/login', account); // a retry: the account is already there
  expect(joined.ok(), await joined.text()).toBe(true);
  await admin.goto('/admin');
  await expect(admin.getByRole('button', { name: /1 verification request waiting/ })).toBeVisible();
  expect(await violations(admin)).toEqual([]);
  await admin.getByRole('button', { name: /1 verification request waiting/ }).click();
  await expect(admin).toHaveURL(/tab=verification/);
  await expect(admin.getByText('I write the Friday film column in a daily newspaper.')).toBeVisible();
  expect(await violations(admin)).toEqual([]);
  await admin.getByRole('button', { name: 'Approve' }).click();
  await expect(admin.getByText('No requests waiting.')).toBeVisible();

  // Quick find opens the member; a private note stays with them.
  await admin.keyboard.press('Control+k');
  await admin.getByRole('combobox').fill(name);
  await expect(admin.getByRole('option', { name: new RegExp(name) })).toBeVisible();
  await admin.getByRole('option', { name: new RegExp(name) }).click();
  const panel = admin.getByRole('dialog', { name: 'Member details' });
  await expect(panel.getByRole('img', { name: 'Verified' }).first()).toBeVisible();
  await panel.getByLabel('New admin note').fill('Checked the column by phone.');
  await panel.getByRole('button', { name: 'Add note' }).click();
  await expect(panel.locator('.cpa-note')).toHaveText('Checked the column by phone.');
  await admin.keyboard.press('Escape');

  // Several members at once, then the growth page.
  await admin.getByRole('tab', { name: 'Members', exact: true }).click();
  await admin.getByLabel(`Select ${name}`).check();
  await admin.getByRole('button', { name: 'Remove tick' }).click();
  await expect(admin.getByText('Blue tick removed: 1')).toBeVisible();
  await admin.getByLabel(`Select ${name}`).check();
  await admin.getByRole('button', { name: 'Give tick' }).click();
  await expect(admin.getByText('Blue tick given: 1')).toBeVisible();
  expect(await violations(admin)).toEqual([]);
  await admin.getByRole('tab', { name: 'Insights' }).click();
  await expect(admin.getByRole('heading', { name: 'From visit to regular' })).toBeVisible();
  await expect(admin.locator('.cpa-funnel li')).toHaveCount(4);
  expect(await violations(admin)).toEqual([]);
  await office.close();

  await page.reload();
  await page.getByLabel(/^Notifications/).click();
  await expect(page.getByText('You’re verified.')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('Open your profile', { exact: true }).click();
  await expect(profile.getByText('You’re verified', { exact: true })).toBeVisible();
  await expect(profile.locator('.pf-name').getByRole('img', { name: 'Verified' })).toBeVisible();
});

test('the admin page is closed to everyone else', async ({ page, baseURL }) => {
  await signInWithNewAccount(page, 'Not Admin', baseURL!);
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admin only' })).toBeVisible();
  for (const path of ['attention', 'verification', 'growth', 'members/export.csv', 'members/x/notes']) {
    expect((await page.request.get(`/api/admin/${path}`)).status(), path).toBe(403);
  }
  expect((await page.request.post('/api/admin/members/bulk', { headers: { Origin: baseURL! }, data: { action: 'verify', ids: ['x'] } })).status()).toBe(403);
});

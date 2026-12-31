import { test, expect } from '@playwright/test';
import { signInWithNewAccount } from './helpers/account';
import { violations } from './helpers/a11y';

test('the Films and Reviews boxes on a profile open what they count', async ({ page, browser, baseURL }) => {
  await signInWithNewAccount(page, 'Film Counter', baseURL!);
  const { user } = await (await page.request.get('/api/auth/me')).json();

  // A visitor who isn't signed in, on a phone.
  const visitor = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const phone = await visitor.newPage();
  // Demo films are all unreleased, so none can really be marked as watched here: give the page one.
  // (What the server sends, and to whom, is covered in profile-films.test.ts.)
  const film = { titleId: 'demo-dunes', title: 'Beyond the Dunes', poster: null, releaseDate: '2027-11-19', rating: 4 };
  await phone.route(`**/api/users/${user.username}`, async (route) => {
    const profile = await (await route.fetch()).json();
    await route.fulfill({ json: { ...profile, stats: { ...profile.stats, totalFilmsWatched: 1 } } });
  });
  await phone.route(`**/api/users/${user.username}/films*`, (route) => route.fulfill({ json: { items: [film], nextCursor: null } }));
  await phone.goto(`/u/${user.username}`);
  await phone.getByRole('button', { name: /^1.*Films$/ }).click();
  await expect(phone.getByRole('tab', { name: 'Films' })).toHaveAttribute('aria-selected', 'true');
  const poster = phone.getByRole('button', { name: 'Beyond the Dunes (2027), rated 4 out of 5' });
  await expect(poster).toBeInViewport();
  expect(await violations(phone, '#profile-panel')).toEqual([]);
  if (process.env.SHOT) await phone.screenshot({ path: process.env.SHOT });
  await poster.click();
  await expect(phone.getByRole('dialog').getByRole('heading', { name: film.title }).first()).toBeVisible();
  await phone.keyboard.press('Escape');

  await phone.getByRole('button', { name: /^0.*Reviews$/ }).click();
  await expect(phone.getByRole('tab', { name: 'Reviews' })).toHaveAttribute('aria-selected', 'true');
  await expect(phone.getByText('No reviews written.')).toBeInViewport();
  await visitor.close();
});

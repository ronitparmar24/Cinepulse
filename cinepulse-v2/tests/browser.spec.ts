import { test, expect } from '@playwright/test';
import { deleteAccount, newAccount, signUpInDialog } from './helpers/account';

const fitsWidth = () => document.documentElement.scrollWidth <= window.innerWidth;

test('desktop: discovery, sign-up, watchlist, forecast, review, library, export and account deletion', async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cards = page.locator('.poster-card');
  await page.setViewportSize({ width: 1440, height: 1000 });

  await test.step('spotlight, search and filters', async () => {
    await page.goto('/');
    await expect(cards).toHaveCount(6);
    // The spotlight moves on by itself: pause it so the steps below are predictable.
    await page.getByRole('button', { name: 'Pause spotlight auto-rotation' }).click();
    await page.getByRole('tab', { name: 'Slide 1 of 5: Beyond the Dunes' }).click();
    await expect(page.locator('.hero h1')).toHaveText('Beyond the Dunes');
    await page.getByRole('button', { name: 'Next spotlight', exact: true }).click();
    await expect(page.locator('.hero h1')).toHaveText('Neon District');

    await page.getByLabel(/^Search films, series and actions/).click();
    const search = page.getByRole('dialog', { name: 'Search CinePulse' });
    await search.getByRole('combobox').fill('orbit');
    await expect(search.getByRole('option', { name: /Orbit Nine/ }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);

    await page.getByRole('button', { name: 'Series', exact: true }).click();
    await expect(cards).toHaveCount(2);
    await page.getByRole('button', { name: 'Everything', exact: true }).click();
    await expect(cards).toHaveCount(6);
    await page.getByLabel('Filter by genre').selectOption('Romance');
    await expect(cards).toHaveCount(1);
    await page.getByLabel('Filter by genre').selectOption('');
    await expect(cards).toHaveCount(6);
  });

  await test.step('sign up and save a film', async () => {
    await signUpInDialog(page, newAccount('Cinema Tester'));
    await page.getByLabel('Save Beyond the Dunes', { exact: true }).click();
    await expect(page.getByLabel('Remove Beyond the Dunes', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Remove Beyond the Dunes', { exact: true })).toBeVisible();
  });

  const dialog = page.getByRole('dialog').first();
  await test.step('make a call, change it, and try the break-even lab', async () => {
    await page.getByRole('button', { name: 'Open Beyond the Dunes', exact: true }).click();
    await page.getByRole('tab', { name: 'Prediction desk' }).click();
    await expect(dialog.getByText('no calls yet')).toBeVisible();
    await dialog.getByRole('radio', { name: 'Hit', exact: true }).click();
    await dialog.getByRole('button', { name: 'Lock in my call' }).click();
    await expect(dialog.getByText('1 call', { exact: true })).toBeVisible();
    await expect(dialog.getByText('You called hit', { exact: false })).toBeVisible();
    await dialog.getByRole('radio', { name: 'Flop', exact: true }).click();
    await dialog.getByRole('button', { name: 'Update my call' }).click();
    await expect(dialog.getByText('You called flop', { exact: false })).toBeVisible();
    await expect(dialog.getByText('1 call', { exact: true })).toBeVisible();

    // The dialog must not be able to slide sideways: its left edge would be cut off.
    expect(await dialog.locator('.modal-scroller').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await dialog.getByText('Break-even lab').click();
    await dialog.getByLabel('Production ($m)').fill('100');
    await dialog.getByLabel('Marketing ($m)').fill('50');
    await expect(dialog.getByText('Gross needed to break even')).toContainText('$300M');
  });

  await test.step('share a take', async () => {
    await page.getByRole('tab', { name: 'Community', exact: true }).click();
    await page.getByLabel('Your first impression').fill('Thoughtful science fiction is always worth a conversation.');
    await page.getByRole('button', { name: 'Share my take', exact: true }).click();
    await expect(page.locator('.existing-review .review-body')).toHaveText('Thoughtful science fiction is always worth a conversation.');
    // A new take offers its share card straight away.
    const share = page.getByRole('dialog', { name: 'Share Beyond the Dunes' });
    await share.getByRole('button', { name: 'Close dialog' }).click();
    await expect(share).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.locator('dialog')).toHaveCount(0);
  });

  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await test.step('library and forecasts remember it', async () => {
    await nav.getByRole('button', { name: 'You', exact: true }).click();
    await expect(cards).toHaveCount(1);
    await nav.getByRole('button', { name: 'Predict', exact: true }).click();
    await page.getByRole('tab', { name: /My forecasts/ }).click();
    await expect(page.locator('.pk-call')).toHaveCount(1);
    await expect(page.locator('.pk-call')).toContainText(/flop/i);
  });

  await test.step('export the data, then delete the account', async () => {
    await page.getByLabel('Open your profile', { exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: /Export data/ }).click();
    expect((await download).suggestedFilename()).toBe('cinepulse-export.json');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await deleteAccount(page);
  });
  expect(errors).toEqual([]);
});

test('phone: layout, calendar, empty community and closing a dialog with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.poster-card')).toHaveCount(6);
  expect(await page.evaluate(fitsWidth)).toBe(true);

  const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
  await nav.getByRole('button', { name: 'Films', exact: true }).click();
  await page.getByRole('main').getByRole('button', { name: 'Calendar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Great stories, coming soon.' })).toBeVisible();
  const release = page.getByRole('main').getByRole('button', { name: /Beyond the Dunes/ });
  await release.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);

  await nav.getByRole('button', { name: 'Community', exact: true }).click();
  await expect(page.getByRole('tab', { name: /All takes/ })).toBeVisible();
  expect(await page.evaluate(fitsWidth)).toBe(true);
});

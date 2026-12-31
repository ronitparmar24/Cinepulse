import { test, expect } from '@playwright/test';
import { violations } from './helpers/a11y';

test('accessibility of the title page, the prediction desk and the page behind them', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');

  await page.getByRole('button', { name: 'Open Beyond the Dunes', exact: true }).click();
  await expect(page.locator('.sc2')).toBeVisible();
  expect.soft(await violations(page, '.sc2')).toEqual([]);

  await page.getByRole('tab', { name: 'Prediction desk', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in to make your call' })).toBeVisible();
  expect.soft(await violations(page, '[role="tabpanel"]')).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
  expect.soft(await violations(page, 'main')).toEqual([]);
});

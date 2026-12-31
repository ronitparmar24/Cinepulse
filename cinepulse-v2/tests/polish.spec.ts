import {test,expect} from '@playwright/test';
import { violations } from './helpers/a11y';
import { signInWithNewAccount } from './helpers/account';

test('review editing preloads saved text and spoilers, updates once, and survives refresh', async ({ page, baseURL }) => {
  await signInWithNewAccount(page, 'Review Editor', baseURL!);
  await page.goto('/?title=demo-dunes&tab=reviews');
  const mine = page.locator('.existing-review'), body = page.locator('#review-body');
  const spoilers = page.getByLabel('Contains spoilers', { exact: true });
  const edited = '<img src=x onerror=alert(1)> Updated honest opinion.';

  await page.getByLabel('Your first impression').fill('First     thoughtful take.');
  await spoilers.check();
  await page.getByRole('button', { name: 'Share my take', exact: true }).click();
  await page.getByRole('dialog', { name: 'Share Beyond the Dunes' }).getByRole('button', { name: 'Close dialog' }).click();
  await expect(mine.locator('.review-card')).toHaveCount(1);
  await expect(mine.locator('.review-body')).toHaveCount(0); // covered until someone reveals it
  await expect(mine.getByRole('button', { name: /Reveal this take/ })).toBeVisible();

  await page.getByRole('button', { name: 'Edit my take', exact: true }).click();
  await expect(body).toHaveValue('First thoughtful take.');
  await expect(spoilers).toBeChecked();
  await body.fill(edited);
  await spoilers.uncheck();
  await page.getByRole('button', { name: 'Update my take', exact: true }).click();
  await page.getByRole('dialog', { name: 'Share Beyond the Dunes' }).getByRole('button', { name: 'Close dialog' }).click();
  await expect(mine.locator('.review-body')).toHaveText(edited);
  await expect(mine.locator('.review-body img')).toHaveCount(0);

  await page.reload();
  await expect(mine.locator('.review-body')).toHaveText(edited);
  await page.getByRole('button', { name: 'Edit my take', exact: true }).click();
  await body.fill('Unsaved draft');
  await page.getByRole('button', { name: 'Discard edits', exact: true }).click();
  await expect(mine.locator('.review-body')).toHaveText(edited);
});

test('genre errors show retry and recover without silently appearing empty',async({page})=>{
 let fail=true;await page.route('**/api/genres?*',route=>fail?route.fulfill({status:502,json:{error:'Genre provider unavailable'}}):route.continue());
 await page.goto('/');await expect(page.locator('.error-box')).toContainText('Genre provider unavailable');fail=false;await page.locator('.error-box').getByRole('button',{name:/Try again/}).click();await expect(page.locator('.error-box')).toHaveCount(0);await expect(page.getByLabel('Filter by genre')).toBeEnabled();
});

test('automated accessibility checks on discovery, auth, and title sections',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.setViewportSize({width:1440,height:1000});await page.goto('/');await expect(page.locator('.poster-card')).toHaveCount(6);
 const check=async()=>expect.soft(await violations(page)).toEqual([]);
 await check();await page.getByLabel('Sign in',{exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await check();await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Open Beyond the Dunes',exact:true}).click();await expect(page.getByRole('tab',{name:'Overview',exact:true})).toBeVisible();await check();
 await page.getByRole('tab',{name:'Prediction desk',exact:true}).click();await expect(page.getByRole('button',{name:'Sign in to make your call'})).toBeVisible();await check();
 await page.getByRole('tab',{name:'Community',exact:true}).click();await expect(page.locator('#review-body')).toBeVisible();await check();
});

test('future and unknown movie/TV dates lock viewing controls; released dates unlock them', async ({ page }) => {
  const template = (await (await page.request.get('/api/catalog')).json()).items[0];
  const status = page.getByRole('radiogroup', { name: 'Watch status' });
  for (const mediaType of ['movie', 'tv']) for (const releaseDate of ['2099-01-01', null, '2000-01-01']) {
    await test.step(`${mediaType}, ${releaseDate ?? 'no date'}`, async () => {
      const released = releaseDate === '2000-01-01';
      await page.route('**/api/title/demo-dunes', (route) => route.fulfill({ json: { title: { ...template, mediaType, releaseDate, status: releaseDate === null ? 'unknown' : released ? 'released' : 'upcoming' } } }));
      await page.goto('/?title=demo-dunes');
      await expect(status.getByRole('radio', { name: 'Watchlist' })).toBeEnabled();
      for (const name of ['Watching', 'Watched']) await expect(status.getByRole('radio', { name })).toBeEnabled({ enabled: released });
      await expect(page.getByLabel('Your private rating')).toHaveCount(released ? 1 : 0);
      await page.unroute('**/api/title/demo-dunes');
    });
  }
});

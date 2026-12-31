import { test, expect, type Page } from '@playwright/test';
import { signInWithNewAccount } from './helpers/account';

async function openChat(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' }); // the chat button pulses endlessly otherwise, and a moving target cannot be clicked
  await page.goto('/');
  await page.getByRole('button', { name: 'Ask CinePulse AI Assistant' }).click();
  const chat = page.getByRole('dialog', { name: 'Ask CinePulse AI Assistant' });
  await expect(chat).toBeVisible();
  const ask = async (question: string) => {
    await chat.getByLabel('Chat input message').fill(question);
    await chat.getByLabel('Send message').click();
  };
  return { chat, ask };
}

test('Ask CinePulse without an AI service: says so, and still finds the film asked about', async ({ page }) => {
  const { chat, ask } = await openChat(page);
  await ask('Will Beyond the Dunes be a hit?');
  await expect(chat.getByText(/My AI answers are unavailable for a moment, so here's what I found/)).toBeVisible();
  await expect(chat.locator('.chat-card--list')).toContainText('Beyond the Dunes');
});

test('Ask CinePulse: forecast card, then a confirmed watchlist change on the real account', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signInWithNewAccount(page, 'Cine Critic', baseURL!);

  // The test server has no AI key, so the AI's side of the talk is scripted. Everything else is the real app.
  const events = (list: Array<[string, unknown]>) => list.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  await page.route('**/api/ai/chat', (route) => {
    const wantsSave = /watchlist/i.test(route.request().postDataJSON().message);
    return route.fulfill({
      contentType: 'text/event-stream',
      body: wantsSave
        ? events([
          ['tool_result', { name: 'add_to_library', cardType: 'action', data: { action: { id: 'act_test', toolName: 'add_to_library', args: { titleId: 'demo-dunes', list: 'watchlist' }, description: 'Add "Beyond the Dunes" to your watchlist', titleId: 'demo-dunes' }, titleId: 'demo-dunes', titleName: 'Beyond the Dunes', list: 'watchlist' } }],
          ['token', { text: 'Shall I add it?' }], ['done', { provider: 'test' }],
        ])
        : events([
          ['tool_result', { name: 'get_forecast', cardType: 'forecast', data: { titleId: 'demo-dunes', title: 'Beyond the Dunes', releaseDate: '2027-11-19', isReleased: false, hitProbability: 42, flopProbability: 58, revenueRange: null, revenueEstimate: null, confidence: 'low', topDrivers: [], disclaimer: '' } }],
          ['token', { text: 'It could go either way.' }], ['done', { provider: 'test' }],
        ]),
    });
  });

  const { chat, ask } = await openChat(page);
  await ask('Will Beyond the Dunes be a hit?');
  await expect(chat.locator('.chat-card--forecast .chat-forecast-prob')).toHaveText('42%');

  await ask('Add Beyond the Dunes to my watchlist');
  const action = chat.locator('.chat-card--action');
  await expect(action).toContainText('Add "Beyond the Dunes" to your watchlist');
  await action.getByRole('button', { name: 'Confirm' }).click();
  await expect(action).toContainText('Action Confirmed & Executed');

  const { items } = await (await page.request.get('/api/library')).json();
  expect(items.map((i: { title: { id: string }; status: string }) => [i.title.id, i.status])).toEqual([['demo-dunes', 'watchlist']]);
  expect(errors).toEqual([]);
});

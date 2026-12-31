import { expect, type Page } from '@playwright/test';

export interface TestAccount { name: string; email: string; password: string }

/** A throwaway account. The mailer never sends anything to example.test addresses. */
export const newAccount = (name: string): TestAccount => ({
  name,
  email: `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`,
  password: 'local-test-password-7391',
});

/** Creates an account through the sign-in dialog, the way a visitor does (local servers show the emailed code). */
export async function signUpInDialog(page: Page, account: TestAccount) {
  await page.getByLabel('Sign in', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Create account' }).click();
  await dialog.getByLabel('Your name').fill(account.name);
  await dialog.getByLabel('Email address').fill(account.email);
  await dialog.getByPlaceholder('At least 8 characters').fill(account.password);
  await dialog.getByRole('button', { name: 'Create account', exact: true }).click();
  await dialog.getByRole('button', { name: /Fill & verify/ }).click();
  await expect(page.getByLabel('Open your profile', { exact: true })).toBeVisible();
  await expect(page.locator('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close welcome message' }).click(); // greets every new account
}

/** Signs the browser in with a new account through the API: quicker, for tests about something else. Call before page.goto. */
export async function signInWithNewAccount(page: Page, name: string, origin: string): Promise<TestAccount> {
  const account = newAccount(name);
  const response = await page.request.post('/api/auth/register', { headers: { Origin: origin }, data: account });
  expect(response.ok(), await response.text()).toBe(true);
  return account;
}

/** Deletes the signed-in account from the profile dialog, with the code a local server exposes instead of emailing. */
export async function deleteAccount(page: Page) {
  await page.getByLabel('Open your profile', { exact: true }).click();
  const profile = page.getByRole('dialog');
  await profile.getByRole('button', { name: 'Delete account', exact: true }).click();
  await profile.getByRole('button', { name: 'Email me a deletion code' }).click();
  const firstDigit = profile.locator('.pf-delete-form input').first();
  await expect(firstDigit).toBeVisible();
  const { code } = await (await page.request.get('/api/auth/otp/preview')).json();
  await firstDigit.click();
  await page.keyboard.type(String(code));
  await profile.getByRole('button', { name: 'Permanently delete account' }).click();
  await expect(page.locator('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Sign in', { exact: true })).toBeVisible();
}

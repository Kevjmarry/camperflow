import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Sign-up confirmation link (Cowork 2026-12-28): opened while another account was signed in, it
// showed that company's Team page and no confirmation. Now the login page stays open with a notice
// and offers to sign the other account out. These tests run signed in as the demo staff user.

const LOCALE = 'en';

test('a broken or used confirmation link lands on the login page with "didn\'t work", even when signed in', async ({ page }) => {
  await page.goto(`/api/auth/confirm?code=e2e-not-a-real-code`);
  await expect(page).toHaveURL(/\/staff\/login\?confirm=failed/, { timeout: 30_000 });
  const notice = page.getByTestId('login-confirm-notice');
  await expect(notice).toHaveAttribute('data-state', 'failed');
  await expect(notice).toContainText("didn't work");
  // The signed-in demo account is named, with a way to sign it out.
  await expect(page.getByTestId('login-confirm-other')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('login-confirm-signout')).toBeVisible();
});

test('back from a working link: "Your email is confirmed", with the other account named and the login form below', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/login?confirmed=1`);
  await expect(page).toHaveURL(/\/staff\/login\?confirmed=1/);
  const notice = page.getByTestId('login-confirm-notice');
  await expect(notice).toHaveAttribute('data-state', 'ok', { timeout: 30_000 });
  await expect(notice).toContainText('Your email is confirmed');
  // Not clicked: signing out would end the session every later test shares.
  await expect(page.getByTestId('login-confirm-signout')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#email')).toBeVisible();
});

test('without the confirmation flag a signed-in user still goes straight to the app', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/login`);
  await expect(page).not.toHaveURL(/\/staff\/login/, { timeout: 30_000 });
});

test('the login notice has its texts in all 5 languages', () => {
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${l}.json`), 'utf8'));
    for (const k of ['ok', 'failed', 'otherSignedIn', 'signOut']) {
      expect(typeof m.staffLogin.confirm[k], `${l}: staffLogin.confirm.${k}`).toBe('string');
    }
  }
});

import { test, expect, type Browser } from '@playwright/test';
import { demoStaffClient } from '../fixtures/demo-guard';

// Staff invite and password reset links.
// - The invite page opens without a session (the invitee isn't signed in yet); it used to send
//   them to the home page.
// - It never reuses a session already in the browser: the "set password" form appears only when
//   the signed-in user is the one linked to the invited profile, so it can't change someone
//   else's password.
// - A broken link shows an error instead of the form, on both the invite and reset pages.
// Read-only: nothing is submitted, no accounts are created.

const LOCALE = 'en';
const OTHER_PROFILE = '00000000-0000-4000-8000-000000000000';
const BAD_TOKENS = '#access_token=not-a-real-token&refresh_token=not-a-real-token&type=invite';

async function signedOutPage(browser: Browser, baseURL: string | undefined) {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  return { ctx, page: await ctx.newPage() };
}

test('the invite page opens signed out and refuses a link without valid tokens', async ({ browser, baseURL }) => {
  const { ctx, page } = await signedOutPage(browser, baseURL);
  try {
    await page.goto(`/${LOCALE}/staff/invite/accept?profile_id=${OTHER_PROFILE}`);
    await expect(page).toHaveURL(/\/staff\/invite\/accept/);
    await expect(page.getByTestId('invite-error')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('invite-form')).toHaveCount(0);

    await page.goto(`/${LOCALE}/staff/invite/accept?profile_id=${OTHER_PROFILE}${BAD_TOKENS}`);
    await expect(page).toHaveURL(/\/staff\/invite\/accept/);
    await expect(page.getByTestId('invite-error')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('invite-form')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("a signed-in staff member can't set a password for another profile's invite", async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/invite/accept?profile_id=${OTHER_PROFILE}`);
  await expect(page.getByTestId('invite-error')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('invite-form')).toHaveCount(0);

  // Their own profile (e.g. reloading after signing in from the link) still shows the form.
  const { client, userId } = await demoStaffClient();
  const { data: me } = await client.from('staff_profiles').select('profile_id').eq('auth_user_id', userId).single();
  await page.goto(`/${LOCALE}/staff/invite/accept?profile_id=${me!.profile_id}`);
  await expect(page.getByTestId('invite-form')).toBeVisible({ timeout: 20_000 });

  // The session is untouched.
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page).toHaveURL(/\/staff\/operations/);
});

test('the reset page shows an error, not the form, for a broken link', async ({ browser, baseURL }) => {
  const { ctx, page } = await signedOutPage(browser, baseURL);
  try {
    await page.goto(`/${LOCALE}/staff/reset${BAD_TOKENS.replace('type=invite', 'type=recovery')}`);
    await expect(page.getByTestId('reset-error')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('reset-form')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

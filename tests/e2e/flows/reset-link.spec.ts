import { test, expect, type Browser } from '@playwright/test';

// Reset link (Kevin 2026-12-31, Grace's resend said "Reset link expired or invalid"): the reset page
// reads every Supabase link style (#tokens, ?token_hash, ?code), says when a link was already used
// or has expired (with Supabase's own reason), and offers "Send me a new link", which opens the
// forgot-password form. Checked in a signed-out browser; no e-mail is sent.

const LOCALE = 'en';

async function signedOutPage(browser: Browser, baseURL: string | undefined) {
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch,
  });
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  return { ctx, page: await ctx.newPage() };
}

test('a used or expired link says so, shows the reason and offers a new link', async ({ browser, baseURL }) => {
  const { ctx, page } = await signedOutPage(browser, baseURL);
  await page.goto(`/${LOCALE}/staff/reset#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`);
  await expect(page.getByTestId('reset-error')).toContainText('already used or has expired', { timeout: 30_000 });
  await expect(page.getByTestId('reset-error-reason')).toHaveText('Email link is invalid or has expired');
  await expect(page.getByTestId('reset-form')).toHaveCount(0);

  await page.getByTestId('reset-new-link').click();
  await expect(page).toHaveURL(/\/staff\/login\?forgot=1/);
  await expect(page.locator('#reset-email')).toBeVisible({ timeout: 30_000 });
  await ctx.close();
});

test('a ?token_hash link is checked with Supabase; a bad one says why', async ({ browser, baseURL }) => {
  const { ctx, page } = await signedOutPage(browser, baseURL);
  await page.goto(`/${LOCALE}/staff/reset?token_hash=e2e-not-a-real-token&type=recovery`);
  await expect(page.getByTestId('reset-error')).toContainText('already used or has expired', { timeout: 30_000 });
  await expect(page.getByTestId('reset-error-reason')).not.toHaveText('');
  await expect(page.getByTestId('reset-new-link')).toBeVisible();
  await expect(page.getByTestId('reset-form')).toHaveCount(0);
  await ctx.close();
});

test('no link at all: the old message and the new-link button', async ({ browser, baseURL }) => {
  const { ctx, page } = await signedOutPage(browser, baseURL);
  await page.goto(`/${LOCALE}/staff/reset`);
  await expect(page.getByTestId('reset-error')).toContainText('Reset link expired or invalid', { timeout: 30_000 });
  await expect(page.getByTestId('reset-new-link')).toBeVisible();
  await ctx.close();
});

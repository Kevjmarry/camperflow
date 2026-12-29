import { test, expect, type Browser } from '@playwright/test';

// Copyright line (Kevin 2026-12-29): "© 2026 Kevin Marry. All rights reserved." at the bottom of the
// sign-in pages and the guest pages (see LICENSE). Signed-out browser: the shared staff session is untouched.

async function signedOut(browser: Browser, baseURL: string | undefined) {
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch,
  });
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  return ctx;
}

test('staff login and guest entry show the copyright line', async ({ browser, baseURL }) => {
  const ctx = await signedOut(browser, baseURL);
  const page = await ctx.newPage();
  await page.goto('/en/staff/login');
  const line = page.getByTestId('copyright-line');
  await expect(line).toHaveText('© 2026 Kevin Marry. All rights reserved.', { timeout: 30_000 });
  // Below the sign-in form, inside the screen width.
  const form = (await page.locator('#password').boundingBox())!, b = (await line.boundingBox())!;
  expect(b.y).toBeGreaterThan(form.y);
  expect(b.x + b.width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 2000) + 1);

  await page.goto('/sk/guest');
  await expect(page.getByTestId('copyright-line')).toHaveText('© 2026 Kevin Marry. Všetky práva vyhradené.', { timeout: 30_000 });
  await ctx.close();
});

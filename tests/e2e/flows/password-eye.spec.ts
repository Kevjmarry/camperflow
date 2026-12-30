import { test, expect } from '@playwright/test';

// Password eye (Kevin 2026-12-29): every password box has an eye button to show what was typed.
// Checked on the staff login page in a signed-out browser (the shared staff session is untouched).

const LOCALE = 'en';

test('login: the eye shows and hides the typed password', async ({ browser, baseURL }) => {
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch,
  });
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  const page = await ctx.newPage();
  await page.goto(`/${LOCALE}/staff/login`);
  const pw = page.locator('#password');
  await expect(pw).toBeVisible({ timeout: 30_000 });
  await expect(pw).toHaveAttribute('type', 'password');
  const eye = page.getByTestId('password-toggle');
  await expect(eye).toHaveAttribute('aria-label', 'Show password');

  await expect(async () => {
    await pw.fill('e2e-not-a-real-password');
    await expect(pw).toHaveValue('e2e-not-a-real-password', { timeout: 1_000 });
  }).toPass({ timeout: 15_000 }); // typed before hydration is lost
  await eye.click();
  await expect(pw).toHaveAttribute('type', 'text');
  await expect(pw).toHaveValue('e2e-not-a-real-password');
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await expect(eye).toHaveAttribute('aria-label', 'Hide password');
  // The eye sits at the right end inside the box, not over the label or the next field.
  const b = (await pw.boundingBox())!, e = (await eye.boundingBox())!;
  const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
  expect(cx > b.x + b.width / 2 && cx < b.x + b.width && cy > b.y && cy < b.y + b.height).toBe(true);
  await eye.click();
  await expect(pw).toHaveAttribute('type', 'password');
  await ctx.close();
});

test('the eye has its texts in 5 languages', async () => {
  const fs = await import('node:fs');
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(fs.readFileSync(`messages/${l}.json`, 'utf8'));
    expect(typeof m.passwordField.show, `${l}: show`).toBe('string');
    expect(typeof m.passwordField.hide, `${l}: hide`).toBe('string');
  }
});

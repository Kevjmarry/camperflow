import { test, expect, type Browser } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';
import { ALPINE_DEMO_ID, ALPINE_B_DEMO_ID, requireEnv } from '../fixtures/demo-guard';

// Onboarding quick wins: no duplicate Billing or old extras pointer on the Company page, the
// balance-due wording, links that open the right section, and company notification settings
// for managers only. Read-only: nothing is saved. Alpine demo companies only.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

test('Company page: no Billing section or extras pointer, and the balance-due setting is named plainly', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  await expect(page.locator('#company-info')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('a[href="/api/billing/portal"]')).toHaveCount(0);
  await expect(page.getByTestId('extras-pricing-link')).toHaveCount(0);
  await page.getByTestId('company-tab-reminders').click();
  await expect(page.getByText('Balance due: days before pickup')).toBeVisible();
});

test('a link to a section opens the page at that section', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  await expect(page.locator('#seasons')).toBeInViewport({ timeout: 30_000 });
  await page.goto(`/${LOCALE}/staff/company#driver-requirements`);
  await expect(page.locator('#driver-requirements')).toBeInViewport({ timeout: 30_000 });
});

test('managers see the company and guest notification settings', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-company')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('push-guest')).toBeVisible();
});

async function nonManagerPage(browser: Browser, baseURL: string, viewport: { width: number; height: number } | null) {
  const jar = new Map<string, string>();
  const supabase = createServerClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const { name, value } of cookies) { if (value) jar.set(name, value); else jar.delete(name); } },
    },
  });
  const { data, error } = await supabase.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  expect(error).toBeNull();
  const { data: p } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', data.user!.id).single();
  expect([ALPINE_DEMO_ID, ALPINE_B_DEMO_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await browser.newContext({ baseURL, viewport, storageState: { cookies: [], origins: [] } });
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  const origin = new URL(baseURL);
  await ctx.addCookies([...jar].map(([name, value]) => ({
    name, value, domain: origin.hostname, path: '/', sameSite: 'Lax' as const,
    secure: origin.protocol === 'https:', httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600,
  })));
  await ctx.addInitScript(NO_INSTALL_BANNER);
  return { ctx, page: await ctx.newPage() };
}

test('staff who are not managers only see their own notification settings', async ({ browser, baseURL, page: own }) => {
  test.skip(!process.env.E2E_NONMANAGER_EMAIL || !process.env.E2E_NONMANAGER_PASSWORD, 'no non-manager e2e login configured');
  const { ctx, page } = await nonManagerPage(browser, baseURL!, own.viewportSize());
  try {
    await page.goto(`/${LOCALE}/staff/settings/notifications`);
    await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(page.getByTestId('push-company')).toHaveCount(0);
    await expect(page.getByTestId('push-guest')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('the Company page is split into tabs; a change shows "Unsaved changes" and Discard throws it away', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  await expect(page.getByTestId('company-tabs')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#company-info')).toBeVisible();
  await expect(page.getByTestId('pickup-return')).toBeHidden();
  await page.getByTestId('company-tab-rules').click();
  await expect(page.getByTestId('pickup-return')).toBeVisible();
  await expect(page.locator('#company-info')).toBeHidden();
  await page.getByTestId('company-tab-reminders').click();
  await expect(page.locator('#reminders')).toBeVisible();

  await page.getByTestId('company-tab-company').click();
  const name = page.locator('#name');
  const original = await name.inputValue();
  await expect(page.getByTestId('company-save-bar')).toHaveAttribute('data-dirty', 'false', { timeout: 30_000 });
  await name.fill(`${original} (unsaved e2e)`);
  await expect(page.getByTestId('company-unsaved')).toBeVisible();
  await page.getByTestId('company-discard').click();
  await expect(page.locator('#name')).toHaveValue(original, { timeout: 60_000 });
  await expect(page.getByTestId('company-unsaved')).toHaveCount(0);
});

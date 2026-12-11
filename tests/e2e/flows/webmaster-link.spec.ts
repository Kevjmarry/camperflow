import { test, expect, type Browser, type TestInfo } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 159: "Send to my webmaster". A manager makes a secret link (shown once, 14 days); the
// link opens a page with only the website setup for that company (no login) and one switch,
// source tracking. A cancelled or unknown link shows nothing. The setup guide lists the step with
// its checklist. Links made here are cancelled after; the switch is put back. Demo companies only.

const LOCALE = 'en';
let db: SupabaseClient;
let anon: SupabaseClient;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select('attribution_enabled, widget_public_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { ...s };
  // Start from "source tracking off" so the guide step is open and the switch has work to do.
  expect((await db.from('company_settings').update({ attribution_enabled: false, widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  const { data } = await db.rpc('list_webmaster_links');
  for (const l of (data ?? []) as { id: string }[]) await db.rpc('revoke_webmaster_link', { p_id: l.id });
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

/** A signed-out browser that still passes Vercel's preview protection. */
async function signedOut(browser: Browser, info: TestInfo) {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  return browser.newContext({
    baseURL: info.project.use.baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
}

test('the database refuses links to visitors and fake tokens', async () => {
  const made = await anon.rpc('create_webmaster_link');
  expect(made.error).not.toBeNull();
  expect((await anon.rpc('list_webmaster_links')).error).not.toBeNull();
  const fake = 'a'.repeat(64);
  expect((await anon.rpc('get_webmaster_setup', { p_token: fake })).data).toBeNull();
  expect((await anon.rpc('set_webmaster_attribution', { p_token: fake, p_on: true })).data).toBe(false);
  expect((await anon.from('webmaster_links').select('id')).data ?? []).toEqual([]);
});

test('setup guide: the website step shows its checklist and the webmaster button', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/setup`);
  await expect(page.getByTestId('setup-guide')).toBeVisible({ timeout: 60_000 });
  // The step is in the to-do list, unless this demo company skipped it earlier.
  const step = page.getByTestId('guide-step-website');
  const later = page.getByTestId('guide-later-website');
  await expect(step.or(later)).toBeVisible();
  if (await step.isVisible()) {
    await expect(step.getByTestId('guide-website-checklist').locator('li')).toHaveCount(3);
    await expect(step.getByTestId('webmaster-link-create')).toBeVisible();
  }
});

test('a manager sends a link; the webmaster sees only the website setup and can switch source tracking', async ({ page, browser }, info) => {
  await page.goto(`/${LOCALE}/staff/addons#website-setup`);
  const box = page.getByTestId('webmaster-link');
  await expect(box).toBeVisible({ timeout: 60_000 });
  const before = await box.getByTestId('webmaster-link-live').count();
  await box.getByTestId('webmaster-link-create').click();
  const url = await box.getByTestId('webmaster-link-url').inputValue();
  expect(url).toMatch(new RegExp(`/${LOCALE}/webmaster/[0-9a-f]{64}$`));
  await expect(box.getByTestId('webmaster-link-email')).toHaveAttribute('href', /^mailto:\?subject=/);
  await expect(box.getByTestId('webmaster-link-whatsapp')).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/);
  await expect(box.getByTestId('webmaster-link-live')).toHaveCount(before + 1);
  // Who is it for: one link; the tag picks the part (website + ads by default).
  const audience = box.getByTestId('webmaster-link-audience');
  await expect(audience).toHaveValue('both');
  await audience.selectOption('ads');
  const adsUrl = await box.getByTestId('webmaster-link-url').inputValue();
  expect(adsUrl).toBe(`${url}?for=ads`);
  expect(decodeURIComponent((await box.getByTestId('webmaster-link-email').getAttribute('href')) ?? '')).toContain('Google Ads');
  await audience.selectOption('site');
  const siteUrl = await box.getByTestId('webmaster-link-url').inputValue();
  expect(siteUrl).toBe(`${url}?for=site`);

  // Signed out: the setup page for this company only, with the embed code and the switch.
  const ctx = await signedOut(browser, info);
  const wm = await ctx.newPage();
  await wm.goto(new URL(url).pathname);
  const root = wm.getByTestId('webmaster-page');
  await expect(root).toBeVisible({ timeout: 60_000 });
  await expect(root).toHaveAttribute('data-company', DEMO_COMPANY_ID);
  await expect(wm.getByTestId('webmaster-steps').locator('li')).toHaveCount(5); // website 2 + ads 2 + test
  await expect(wm.getByTestId('embed-analytics-mode')).toBeEnabled();
  await expect(wm.getByTestId('embed-analytics-help')).toHaveAttribute('href', '#analytics-help');
  await expect(wm.getByTestId('analytics-help-source-iframe')).toContainText(DEMO_COMPANY_ID);
  await expect(root).toHaveAttribute('data-part', 'all');
  await expect(wm.getByTestId('webmaster-ads-export')).toBeVisible();
  await expect(wm.getByTestId('analytics-help-events')).toBeVisible();
  // No staff navigation or booking data on the page.
  await expect(wm.locator('a[href*="/staff"]')).toHaveCount(0);

  // Ads person: events, steps and the Google Ads file; no website code or switch.
  await wm.goto(new URL(adsUrl).pathname + '?for=ads');
  await expect(root).toHaveAttribute('data-part', 'ads', { timeout: 60_000 });
  await expect(wm.getByTestId('analytics-help-events')).toBeVisible();
  await expect(wm.getByTestId('webmaster-ads-export')).toBeVisible();
  await expect(wm.getByTestId('embed-analytics-mode')).toHaveCount(0);
  await expect(wm.getByTestId('embed-attribution-toggle')).toHaveCount(0);
  await expect(wm.getByTestId('analytics-help-consent-code')).toHaveCount(0);
  // Website person: code, cookie line and switch; no ads steps.
  await wm.goto(new URL(siteUrl).pathname + '?for=site');
  await expect(root).toHaveAttribute('data-part', 'site', { timeout: 60_000 });
  await expect(wm.getByTestId('embed-analytics-mode')).toBeEnabled();
  await expect(wm.getByTestId('analytics-help-consent-code')).toBeVisible();
  await expect(wm.getByTestId('analytics-help-events')).toHaveCount(0);
  await expect(wm.getByTestId('webmaster-ads-export')).toHaveCount(0);

  const toggle = wm.getByTestId('embed-attribution-toggle');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(wm.getByTestId('embed-attribution')).toHaveAttribute('data-on', '1');
  await expect(wm.getByTestId('embed-attribution-consent')).toBeVisible();
  await expect.poll(async () => (await db.from('company_settings').select('attribution_enabled').eq('id', DEMO_COMPANY_ID).single()).data?.attribution_enabled).toBe(true);

  // The manager cancels the link: the page stops working.
  await page.reload();
  await expect(box.getByTestId('webmaster-link-live').first()).toContainText('opened');
  await box.getByTestId('webmaster-link-revoke').first().click();
  await expect(box.getByTestId('webmaster-link-live')).toHaveCount(before);
  await wm.reload();
  await expect(wm.getByTestId('webmaster-invalid')).toBeVisible({ timeout: 30_000 });
  await expect(wm.getByTestId('webmaster-page')).toHaveCount(0);

  // A made-up token shows the same "no longer works" page.
  await wm.goto(`/${LOCALE}/webmaster/${'b'.repeat(64)}`);
  await expect(wm.getByTestId('webmaster-invalid')).toBeVisible();
  await ctx.close();
});

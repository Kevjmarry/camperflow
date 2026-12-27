import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { daysLeft, monthlyTotal, smallestPlanFor } from '../../../lib/billing/catalog';

// Plans & add-ons PR A (migration 160): 30-day trial, 7 days' grace, then limited (no new
// bookings, vans or staff); demo companies are never limited. Banner and "Your plan" page with
// the plan picker. The demo companies are exempt, so trial / grace / limited screens are shown by
// answering my_billing_status in the browser; the rule itself is checked in the database.

const LOCALE = 'en';
const DAY = 86_400_000;
let db: SupabaseClient;
let anon: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test('prices: plan + add-ons, Complete is 20% off both, smallest plan that fits', () => {
  expect(monthlyTotal('starter', {})).toEqual({ plan: 29, addons: 0, total: 29, complete: false });
  expect(monthlyTotal('core', { online_booking: true })).toMatchObject({ total: 74, complete: false });
  expect(monthlyTotal('growth', { online_booking: true, digital_contracts: true })).toEqual({ plan: 79, addons: 54, total: 133, complete: true });
  expect(monthlyTotal('pro', { digital_contracts: true }).total).toBe(164);
  expect(smallestPlanFor(3, 2)).toBe('starter');
  expect(smallestPlanFor(4, 2)).toBe('core');
  expect(smallestPlanFor(12, 20)).toBe('pro');
  expect(smallestPlanFor(31, 1)).toBeNull();
  expect(daysLeft(new Date(Date.now() + 2.5 * DAY).toISOString())).toBe(3);
  expect(daysLeft(new Date(Date.now() - DAY).toISOString())).toBe(0);
});

test('the rule: trial, then 7 days grace, then limited; paying, exempt and failed payments are never limited', async () => {
  const now = new Date().toISOString();
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const state = async (status: string, trial: string | null, exempt: boolean) =>
    (await db.rpc('billing_state_for', { p_status: status, p_trial_ends_at: trial, p_exempt: exempt, p_now: now })).data;
  expect(await state('none', at(5 * DAY), false)).toBe('trial');
  expect(await state('none', at(-2 * DAY), false)).toBe('grace');
  expect(await state('none', at(-8 * DAY), false)).toBe('limited');
  expect(await state('cancelled', at(-30 * DAY), false)).toBe('limited');
  expect(await state('none', null, false)).toBe('limited');
  expect(await state('active', at(-30 * DAY), false)).toBe('active');
  expect(await state('trialing', null, false)).toBe('active');
  expect(await state('past_due', at(-30 * DAY), false)).toBe('past_due');
  expect(await state('none', at(-30 * DAY), true)).toBe('active');
});

test('demo company: exempt and active; staff cannot change billing fields; visitors see nothing', async () => {
  const { data, error } = await db.rpc('my_billing_status');
  expect(error).toBeNull();
  expect(data).toMatchObject({ state: 'active', exempt: true });
  // Billing columns are not in the staff update list (085).
  const upd = await db.from('companies').update({ billing_exempt: false }).eq('id', DEMO_COMPANY_ID);
  expect(upd.error).not.toBeNull();
  const upd2 = await db.from('companies').update({ trial_ends_at: new Date().toISOString() }).eq('id', DEMO_COMPANY_ID);
  expect(upd2.error).not.toBeNull();
  expect((await db.rpc('my_billing_status')).data).toMatchObject({ exempt: true });
  // Internal helpers are closed; the reminder queue only runs for the own company.
  expect((await db.rpc('company_billing_state', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await anon.rpc('my_billing_status')).error).not.toBeNull();
  expect((await db.rpc('queue_plan_trial_pushes', { p_company_id: DEMO_COMPANY_ID })).data).toBe(0);
  expect((await db.rpc('queue_plan_trial_pushes', { p_company_id: '00000000-0000-4000-8000-000000000001' })).error).not.toBeNull();
});

/** Resolves when the page has its billing status (real or faked). */
const statusAnswered = (page: Page) => page.waitForResponse((r) => r.url().includes('/rpc/my_billing_status'), { timeout: 60_000 });

/** Answer my_billing_status in the browser (the demo companies themselves are exempt). */
async function fakeStatus(page: Page, status: Record<string, unknown>) {
  await page.route('**/rest/v1/rpc/my_billing_status*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ subscription_status: 'none', plan: null, exempt: false, included_vehicles: 0, included_staff: 0, grace_ends_at: null, trial_ends_at: null, ...status }),
  }));
}

test('banner: shown in the last 7 days of the trial, in grace and when limited; never for the exempt demo', async ({ page }) => {
  let answered = statusAnswered(page);
  await page.goto(`/${LOCALE}/staff/operations`);
  await answered;
  await expect(page.getByTestId('billing-banner')).toHaveCount(0);

  await fakeStatus(page, { state: 'trial', trial_ends_at: new Date(Date.now() + 20 * DAY).toISOString() });
  answered = statusAnswered(page);
  await page.reload();
  await answered;
  await expect(page.getByTestId('billing-banner')).toHaveCount(0);

  await page.unroute('**/rest/v1/rpc/my_billing_status*');
  await fakeStatus(page, { state: 'trial', trial_ends_at: new Date(Date.now() + 3 * DAY).toISOString() });
  await page.reload();
  const banner = page.getByTestId('billing-banner');
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText('3 days');
  await expect(banner.getByTestId('billing-banner-link')).toHaveAttribute('href', `/${LOCALE}/staff/settings/billing`);

  await page.unroute('**/rest/v1/rpc/my_billing_status*');
  await fakeStatus(page, { state: 'limited', trial_ends_at: new Date(Date.now() - 10 * DAY).toISOString() });
  await page.reload();
  await expect(page.getByTestId('billing-banner')).toHaveAttribute('data-state', 'limited', { timeout: 30_000 });
});

test('Your plan: the exempt demo looks like day 1 of a trial (no payment); in a trial the picker adds up plan + add-ons', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/billing`);
  const plan = page.getByTestId('your-plan');
  await expect(plan).toBeVisible({ timeout: 60_000 });
  await expect(plan).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('your-plan-state')).toContainText('60 days'); // migration 209
  await expect(page.getByTestId('your-plan-demo-note')).toBeVisible();
  await expect(page.getByTestId('your-plan-subscribe')).toBeDisabled();
  await expect(page.getByTestId('your-plan-addon-online_booking')).toBeVisible();

  await fakeStatus(page, { state: 'trial', plan: 'growth', trial_ends_at: new Date(Date.now() + 12 * DAY).toISOString() });
  await page.reload();
  await expect(page.getByTestId('your-plan')).toHaveAttribute('data-state', 'trial', { timeout: 60_000 });
  await expect(page.getByTestId('your-plan-state')).toContainText('12 days');
  // Starts on the plan from sign-up with no add-ons ticked (Kevin 2026-12-27): the plan price alone.
  await expect(page.getByTestId('your-plan-option-growth').locator('input')).toBeChecked();
  await expect(page.getByTestId('your-plan-pick-online_booking')).not.toBeChecked();
  await expect(page.getByTestId('your-plan-pick-digital_contracts')).not.toBeChecked();
  await expect(page.getByTestId('your-plan-total')).toHaveAttribute('data-total', '79');
  // Both ticked: 79 + 54 (Complete).
  await page.getByTestId('your-plan-pick-online_booking').check();
  await page.getByTestId('your-plan-pick-digital_contracts').check();
  await expect(page.getByTestId('your-plan-total')).toHaveAttribute('data-total', '133');
  await expect(page.getByTestId('your-plan-complete')).toBeVisible();
  await page.getByTestId('your-plan-pick-digital_contracts').uncheck();
  await expect(page.getByTestId('your-plan-total')).toHaveAttribute('data-total', '118');
  await expect(page.getByTestId('your-plan-complete')).toHaveCount(0);
  await page.getByTestId('your-plan-option-starter').click();
  await expect(page.getByTestId('your-plan-total')).toHaveAttribute('data-total', '44');
  await expect(page.getByTestId('your-plan-subscribe')).toBeVisible();
});

test('sign-up remembers the plan from the website link', async ({ page }) => {
  await page.goto(`/${LOCALE}/signup?plan=core`);
  await expect(page.locator('form')).toBeVisible({ timeout: 60_000 });
  // Launch check 2026-12-27: the plan and the card-free trial are named; CamperFlow's terms + privacy linked.
  await expect(page.getByTestId('signup-plan-line')).toHaveText('Core plan · 60-day free trial, no card needed');
  await expect(page.getByTestId('signup-terms-link')).toHaveAttribute('href', `https://www.camperflow.io/${LOCALE}/terms`);
  await expect(page.getByTestId('signup-privacy-link')).toHaveAttribute('href', `https://www.camperflow.io/${LOCALE}/privacy`);
  await expect(page.getByTestId('signup-legal')).toContainText('By creating an account you agree');
  await page.goto(`/${LOCALE}/signup?plan=nonsense`);
  await expect(page.locator('form')).toBeVisible();
  await expect(page.getByTestId('signup-plan-line')).toHaveText('60-day free trial, no card needed');
});

test('login page: new companies are sent to sign-up, staff told about invitations (not "invitation only")', async ({ browser, baseURL }) => {
  // Signed out, but with the preview's protection bypass (see action-sweep.spec.ts).
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch,
  });
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  const page = await ctx.newPage();
  try {
    await page.goto(`/${LOCALE}/staff/login`);
    const hint = page.getByTestId('login-signup-hint');
    await expect(hint).toBeVisible({ timeout: 60_000 });
    await expect(hint).not.toContainText('invitation only');
    await expect(hint).toContainText('invitation from their manager');
    await page.getByTestId('login-signup-link').click();
    await expect(page).toHaveURL(new RegExp(`/${LOCALE}/signup`), { timeout: 30_000 });
    await expect(page.getByTestId('signup-plan-line')).toBeVisible({ timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});

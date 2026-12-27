import { test, expect, type Page } from '@playwright/test';
import { accessFromItems, lookupKeysFor, parseChoice, ALL_LOOKUP_KEYS } from '../../../lib/billing/stripePrices';
import { TRIAL_DAYS, forInterval, monthlyTotal } from '../../../lib/billing/catalog';
import { periodEndOf, renewalReminderDue } from '../../../lib/billing/renewal';
import { createClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Yearly billing and the 60-day trial (2026-12-22, migration 209). Yearly = 10 × the monthly price
// (2 months free); Stripe prices use the same lookup keys plus "_yearly". A real card payment can't
// run in CI and the demo companies never pay, so the browser part answers the billing calls.

const LOCALE = 'en';
const DAY = 86_400_000;

test('yearly lookup keys, choice and subscription → access', () => {
  expect(TRIAL_DAYS).toBe(60);
  expect(lookupKeysFor('growth', { online_booking: true, digital_contracts: true }, 'year')).toEqual(['plan_growth_yearly', 'addon_growth_complete_yearly']);
  expect(lookupKeysFor('core', { online_booking: true }, 'month')).toEqual(['plan_core', 'addon_core_online_booking']);
  expect(ALL_LOOKUP_KEYS).toContain('addon_pro_digital_contracts_yearly');
  expect(parseChoice({ plan: 'core', interval: 'year' })).toMatchObject({ plan: 'core', interval: 'year' });
  expect(parseChoice({ plan: 'core' })).toMatchObject({ interval: 'month' });
  expect(parseChoice({ plan: 'core', interval: 'weekly' })).toBeNull();
  expect(accessFromItems([{ lookupKey: 'plan_growth_yearly', priceId: 'a' }, { lookupKey: 'addon_growth_complete_yearly', priceId: 'b' }]))
    .toEqual({ plan: 'growth', addons: { online_booking: true, digital_contracts: true }, unknown: [], interval: 'year' });
  expect(accessFromItems([{ lookupKey: 'plan_core', priceId: 'a' }, { lookupKey: 'addon_core_online_booking_yearly', priceId: 'b' }]))
    .toMatchObject({ plan: 'core', addons: { online_booking: true, digital_contracts: false } });
  // Growth + Complete: 133 a month, 1,330 a year.
  expect(forInterval(monthlyTotal('growth', { online_booking: true, digital_contracts: true }).total, 'year')).toBe(1330);
});

async function fakeStatus(page: Page, status: Record<string, unknown>) {
  await page.route('**/rest/v1/rpc/my_billing_status*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ subscription_status: 'none', plan: null, exempt: false, included_vehicles: 0, included_staff: 0, grace_ends_at: null, trial_ends_at: null, ...status }),
  }));
}

test('Your plan: the Yearly switch shows yearly prices, sends interval "year" and says when yearly is not ready', async ({ page }) => {
  await fakeStatus(page, { state: 'trial', plan: 'growth', trial_ends_at: new Date(Date.now() + 40 * DAY).toISOString() });
  let sent: unknown = null;
  await page.route('**/api/billing/checkout', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'prices_missing_yearly' }) });
  });
  await page.goto(`/${LOCALE}/staff/settings/billing`);
  await expect(page.getByTestId('your-plan')).toHaveAttribute('data-state', 'trial', { timeout: 60_000 });
  await expect(page.getByTestId('your-plan-interval')).toHaveAttribute('data-interval', 'month');
  // Add-ons start unticked (Kevin 2026-12-27); tick both for the Complete price: 79 + 54.
  await page.getByTestId('your-plan-pick-online_booking').check();
  await page.getByTestId('your-plan-pick-digital_contracts').check();
  await expect(page.getByTestId('your-plan-total')).toHaveAttribute('data-total', '133');

  await page.getByTestId('your-plan-interval-year').click();
  await expect(page.getByTestId('your-plan-interval')).toHaveAttribute('data-interval', 'year');
  await expect(page.getByTestId('your-plan-total')).toHaveAttribute('data-total', '1330');
  await expect(page.getByTestId('your-plan-total')).toContainText('/ year');
  await expect(page.getByTestId('your-plan-option-growth')).toContainText('/ year');

  await page.getByTestId('your-plan-subscribe').click();
  await expect(page.getByTestId('your-plan-error')).toHaveAttribute('data-error', 'prices_missing_yearly');
  await expect(page.getByTestId('your-plan-error')).toContainText('Yearly billing is not available yet');
  expect(sent).toEqual({ plan: 'growth', addons: { online_booking: true, digital_contracts: true }, interval: 'year', locale: LOCALE });
});

test('Your plan: a company paying yearly starts on Yearly', async ({ page }) => {
  await fakeStatus(page, { state: 'active', subscription_status: 'active', plan: 'core' });
  await page.route('**/api/billing/info', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'year' }),
  }));
  await page.goto(`/${LOCALE}/staff/settings/billing`);
  await expect(page.getByTestId('your-plan')).toHaveAttribute('data-state', 'active', { timeout: 60_000 });
  await expect(page.getByTestId('your-plan-interval')).toHaveAttribute('data-interval', 'year', { timeout: 30_000 });
  // Plan changes are invoiced straight away (not at the yearly renewal).
  await expect(page.getByTestId('your-plan-pay-note')).toContainText('charged today');
});

test('yearly renewal reminder (210): due 29–31 days ahead, once per period, active yearly plans only', () => {
  const now = new Date('2027-05-01T07:00:00Z');
  const at = (days: number) => new Date(now.getTime() + days * DAY).toISOString();
  const base = { billing_exempt: false, subscription_status: 'active', billing_interval: 'year', current_period_end: at(30), renewal_reminder_sent_for: null };
  expect(renewalReminderDue(base, now)).toBe(true);
  expect(renewalReminderDue({ ...base, current_period_end: at(29.5) }, now)).toBe(true);
  expect(renewalReminderDue({ ...base, current_period_end: at(35) }, now)).toBe(false);
  expect(renewalReminderDue({ ...base, current_period_end: at(10) }, now)).toBe(false);
  expect(renewalReminderDue({ ...base, billing_interval: 'month' }, now)).toBe(false);
  expect(renewalReminderDue({ ...base, subscription_status: 'trialing' }, now)).toBe(false);
  expect(renewalReminderDue({ ...base, billing_exempt: true }, now)).toBe(false);
  expect(renewalReminderDue({ ...base, renewal_reminder_sent_for: base.current_period_end }, now)).toBe(false);
  // Sent for last year's period: due again for this one.
  expect(renewalReminderDue({ ...base, renewal_reminder_sent_for: at(-335) }, now)).toBe(true);
  // Period end from the subscription, or (newer Stripe API) from its first item.
  expect(periodEndOf({ current_period_end: 1800000000 })).toBe(new Date(1800000000 * 1000).toISOString());
  expect(periodEndOf({ items: { data: [{ current_period_end: 1800000000 }] } })).toBe(new Date(1800000000 * 1000).toISOString());
  expect(periodEndOf({})).toBeNull();
});

test('renewal columns (210): staff read them for their own company but cannot change them; anon cannot read them; the job needs its secret', async ({ playwright, baseURL }) => {
  const { client: db } = await demoStaffClient();
  const own = await db.from('companies').select('billing_interval, current_period_end, renewal_reminder_sent_for').eq('id', DEMO_COMPANY_ID).single();
  expect(own.error).toBeNull();
  const upd = await db.from('companies').update({ billing_interval: 'year' }).eq('id', DEMO_COMPANY_ID);
  expect(upd.error).not.toBeNull();
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
  expect((await anon.from('companies').select('current_period_end').eq('id', DEMO_COMPANY_ID)).error).not.toBeNull();

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const req = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await req.get('/api/cron/account-cleanup')).status()).toBe(401);
  await req.dispose();
});

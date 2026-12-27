import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { DEMO_COMPANY_ID, demoStaffClient } from '../fixtures/demo-guard';
import {
  accessFromItems, isPaying, shouldApplySubscription, subscriptionAmount, isLiveStripeSubscription, planItemChanges,
} from '../../../lib/billing/stripePrices';
import { companyStatusFromStripe, cleanupDecision, lifecycleUpdate, CANCELLED_KEEP_DAYS } from '../../../lib/accounts/lifecycle';

// Launch billing fixes (2026-12-26, migration 225). No real Stripe call can run in CI and the demo
// companies never pay, so the rules are tested as pure functions, the routes by their source, and
// the browser parts answer the API calls. Demo companies only.
//  1. Stripe "unpaid" (all retries failed) = not paying: add-ons off, limited after the trial,
//     data kept the full 90 days (status 'cancelled', not 'none').
//  2. Plan change: pending_if_incomplete, so an unpaid proration invoice never changes the plan.
//  3. "Change plan" uses Your plan, not the Stripe portal; a wrong-size add-on price gives nothing.
//  4. Webhook: only the company's own live subscription changes it; one Stripe customer per company.
//  5. Billing info: plan from lookup keys, price = all lines.
//  6. Van limit in the database (225): the edit page explains the refusal.

const LOCALE = 'en';
const DAY = 86_400_000;
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };
const src = (path: string) => readFileSync(path, 'utf8');

test('unpaid = not paying: add-ons off, limited like an ended plan, data kept 90 days from now', () => {
  expect(companyStatusFromStripe('unpaid')).toBe('cancelled');
  expect(companyStatusFromStripe('incomplete_expired')).toBe('cancelled');
  expect(companyStatusFromStripe('past_due')).toBe('past_due'); // Stripe still retrying: full use
  expect(isPaying(companyStatusFromStripe('unpaid'))).toBe(false);
  expect(isPaying(companyStatusFromStripe('past_due'))).toBe(true);

  // A customer who paid for two years after a trial, then went unpaid today: not deleted sooner
  // than 90 days from today (as 'none' the 12-months-after-trial rule would warn at once).
  const now = new Date('2029-01-10T03:00:00Z');
  const upd = lifecycleUpdate('cancelled', { cancelled_at: null }, now);
  const company = {
    id: '11111111-1111-4111-8111-111111111111', billing_exempt: false, demo_frozen_date: null,
    subscription_status: 'cancelled', cancelled_at: upd.cancelled_at ?? null,
    trial_ends_at: '2026-12-01T00:00:00Z', deletion_warning_sent_at: null,
  };
  expect(cleanupDecision(company, now)).toMatchObject({ action: 'wait', reason: 'cancelled_keep' });
  expect(cleanupDecision(company, new Date(now.getTime() + (CANCELLED_KEEP_DAYS - 1) * DAY)).action).toBe('wait');
  expect(cleanupDecision(company, new Date(now.getTime() + CANCELLED_KEEP_DAYS * DAY)).action).toBe('delete');
  // Paying again clears the date.
  expect(lifecycleUpdate('active', { cancelled_at: upd.cancelled_at ?? null }, now)).toEqual({ cancelled_at: null, deletion_warning_sent_at: null });
});

test('unpaid is limited in the database rule (billing_state_for) once the trial is over', async () => {
  const { client: db } = await demoStaffClient(); // aborts unless the user is in the demo company
  const now = new Date();
  const { data, error } = await db.rpc('billing_state_for', {
    p_status: companyStatusFromStripe('unpaid'), p_trial_ends_at: new Date(now.getTime() - 400 * DAY).toISOString(), p_exempt: false, p_now: now.toISOString(),
  });
  expect(error).toBeNull();
  expect(data).toBe('limited');
});

test('add-on priced for another plan size gives nothing; the matching size still works', () => {
  expect(accessFromItems([{ lookupKey: 'plan_growth', priceId: 'a' }, { lookupKey: 'addon_core_complete', priceId: 'b' }]))
    .toEqual({ plan: 'growth', addons: { online_booking: false, digital_contracts: false }, unknown: ['addon_core_complete'], interval: 'month' });
  // Order of the lines does not matter.
  expect(accessFromItems([{ lookupKey: 'addon_pro_online_booking_yearly', priceId: 'b' }, { lookupKey: 'plan_pro_yearly', priceId: 'a' }]))
    .toEqual({ plan: 'pro', addons: { online_booking: true, digital_contracts: false }, unknown: [], interval: 'year' });
  // No plan line: an add-on alone gives nothing.
  expect(accessFromItems([{ lookupKey: 'addon_core_digital_contracts', priceId: 'b' }]).addons.digital_contracts).toBe(false);
  // Legacy plan price id (no lookup key) with its own size add-on.
  expect(accessFromItems([{ lookupKey: null, priceId: 'price_1TZXVCIhm4YI8m306ZWJWBfu' }, { lookupKey: 'addon_core_online_booking', priceId: 'c' }]).addons.online_booking).toBe(true);
});

test('plan change lines: new prices on existing lines, new lines added, dropped add-on removed separately', () => {
  const coreComplete = [{ id: 'si_plan', price: 'p_core', lookupKey: 'plan_core' }, { id: 'si_add', price: 'a_core_complete', lookupKey: 'addon_core_complete' }];
  // Core + Complete -> Growth + Complete: both lines get the Growth prices, nothing added or removed.
  expect(planItemChanges(coreComplete, ['p_growth', 'a_growth_complete']))
    .toEqual({ swaps: [{ id: 'si_plan', price: 'p_growth' }, { id: 'si_add', price: 'a_growth_complete' }], adds: [], removes: [] });
  // Same plan, add-on dropped: only a removal (never part of the pending update).
  expect(planItemChanges(coreComplete, ['p_core'])).toEqual({ swaps: [], adds: [], removes: ['si_add'] });
  // Core + Complete -> Growth only: the plan line is switched (even when listed second), the add-on removed.
  expect(planItemChanges([...coreComplete].reverse(), ['p_growth'])).toEqual({ swaps: [{ id: 'si_plan', price: 'p_growth' }], adds: [], removes: ['si_add'] });
  // Core -> Core + Online booking: one new line.
  expect(planItemChanges([coreComplete[0]], ['p_core', 'a_core_ob'])).toEqual({ swaps: [], adds: ['a_core_ob'], removes: [] });
  // Nothing to do.
  expect(planItemChanges(coreComplete, ['p_core', 'a_core_complete'])).toEqual({ swaps: [], adds: [], removes: [] });
});

test('webhook guard: only the stored live subscription, or a new one after it ended, changes the company', () => {
  expect(shouldApplySubscription(null, null, 'sub_new')).toBe(true);
  expect(shouldApplySubscription('sub_a', 'active', 'sub_a')).toBe(true);
  expect(shouldApplySubscription('sub_a', 'canceled', 'sub_a')).toBe(true);
  // A late event from an old subscription, or a second one while the stored one runs: ignored.
  for (const live of ['active', 'trialing', 'past_due', 'incomplete'])
    expect(shouldApplySubscription('sub_a', live, 'sub_old'), live).toBe(false);
  // The stored one is over (or gone from Stripe): the new one takes its place.
  for (const over of ['canceled', 'incomplete_expired', 'unpaid'])
    expect(shouldApplySubscription('sub_a', over, 'sub_b'), over).toBe(true);
  expect(shouldApplySubscription('sub_a', null, 'sub_b')).toBe(true);

  expect(['active', 'trialing', 'past_due'].every(isLiveStripeSubscription)).toBe(true);
  expect(['canceled', 'unpaid', 'incomplete_expired', 'incomplete'].some(isLiveStripeSubscription)).toBe(false);
});

test('billing info price adds up all lines (plan + add-on), not only the first', () => {
  expect(subscriptionAmount([
    { unitAmount: 4900, quantity: 1, currency: 'eur', interval: 'month' },
    { unitAmount: 3500, quantity: 1, currency: 'eur', interval: 'month' },
  ])).toEqual({ amount: 8400, currency: 'eur', interval: 'month' });
  expect(subscriptionAmount([])).toEqual({ amount: null, currency: null, interval: null });
  expect(subscriptionAmount([{ unitAmount: null, quantity: 1, currency: 'eur', interval: 'year' }]).amount).toBeNull();
});

test('routes: plan change waits for payment, checkout reuses one customer, webhook re-reads the subscription', () => {
  const change = src('app/api/billing/change/route.ts');
  expect(change).toContain("payment_behavior: 'pending_if_incomplete'");
  expect(change).toContain("proration_behavior: 'always_invoice'");
  expect(change).toContain('pending_update');
  expect(change).toContain('planItemChanges');
  expect(change).toContain("'payment_failed'");

  const checkout = src('app/api/billing/checkout/route.ts');
  expect(checkout).not.toContain('customer_email');
  expect(checkout).toContain('customer: customer.id');
  expect(checkout).toContain('idempotencyKey');

  const webhook = src('app/api/webhooks/stripe/route.ts');
  expect(webhook).toContain('stripe.subscriptions.retrieve(subId)');
  expect(webhook).toContain('shouldApplySubscription');
  expect(webhook).not.toContain('syncSubscription(supabase, sub)');

  const info = src('app/api/billing/info/route.ts');
  expect(info).toContain('accessFromItems');
  expect(info).not.toContain('PRICE_PLAN_MAP');

  // The portal no longer offers its one-line plan switch.
  expect(src('app/api/billing/portal/route.ts')).not.toContain("'subscription_update'");

  const sql = src('supabase/migrations/225_vehicle_limit_trigger.sql');
  expect(sql).toContain('BEFORE INSERT OR UPDATE OF lifecycle_status ON public.vehicles');
  expect(sql).toContain('REVOKE ALL ON FUNCTION public.enforce_vehicle_limit() FROM PUBLIC, anon, authenticated');
  expect(sql).toContain("HINT = 'vehicle_limit'");
});

test('van-limit message exists in all 5 languages; Your plan explains a refused payment', () => {
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(src(`messages/${l}.json`)) as Record<string, Record<string, unknown>>;
    expect(typeof m.staffVehicleEdit.vehicleLimitReached, l).toBe('string');
    expect(typeof (m.yourPlan.errors as Record<string, unknown>).payment_failed, l).toBe('string');
    expect(typeof m.yourPlan.payInvoice, l).toBe('string');
  }
});

async function fakeStatus(page: Page, status: Record<string, unknown>) {
  await page.route('**/rest/v1/rpc/my_billing_status*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ subscription_status: 'none', plan: null, exempt: false, included_vehicles: 0, included_staff: 0, grace_ends_at: null, trial_ends_at: null, ...status }),
  }));
}

test.describe('browser', () => {
  test.beforeEach(async ({ page }) => { await page.addInitScript(NO_INSTALL_BANNER); });

  test('"Change plan" goes to the plan picker on the page, never to the Stripe portal', async ({ page }) => {
    let portal = false;
    await page.route('**/api/billing/portal**', async (route) => { portal = true; await route.abort(); });
    await page.goto(`/${LOCALE}/staff/settings/billing`);
    const button = page.getByTestId('billing-change-plan');
    await expect(button).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('your-plan-picker')).toHaveCount(1, { timeout: 60_000 });
    await button.click();
    await expect(page.getByTestId('your-plan-picker')).toBeInViewport({ timeout: 10_000 });
    expect(page.url()).toContain(`/${LOCALE}/staff/settings/billing`);
    expect(portal).toBe(false);
  });

  test('a refused proration payment: plan not changed, link to pay the invoice', async ({ page }) => {
    await fakeStatus(page, { state: 'active', subscription_status: 'active', plan: 'core' });
    await page.route('**/api/billing/change', (route) => route.fulfill({
      status: 402, contentType: 'application/json',
      body: JSON.stringify({ error: 'payment_failed', invoice_url: 'https://invoice.stripe.com/i/e2e-test' }),
    }));
    await page.goto(`/${LOCALE}/staff/settings/billing`);
    await expect(page.getByTestId('your-plan')).toHaveAttribute('data-state', 'active', { timeout: 60_000 });
    await page.getByTestId('your-plan-option-growth').click();
    await page.getByTestId('your-plan-update').click();
    const err = page.getByTestId('your-plan-error');
    await expect(err).toHaveAttribute('data-error', 'payment_failed');
    await expect(err).toContainText('plan was not changed');
    await expect(page.getByTestId('your-plan-invoice-link')).toHaveAttribute('href', 'https://invoice.stripe.com/i/e2e-test');
    await expect(page.getByTestId('your-plan-notice-updated')).toHaveCount(0);
  });

  test('van edit: a refusal by the van limit (225) shows the plan message, not "failed to save"', async ({ page }) => {
    const { client: db } = await demoStaffClient(); // aborts unless the user is in the demo company
    const { data: van, error } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1).single();
    expect(error).toBeNull();
    // The demo company is billing exempt (never limited), so the database answer is played here;
    // nothing is written.
    await page.route('**/rest/v1/vehicles?**', (route) => (route.request().method() === 'PATCH'
      ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'P0001', message: 'vehicle_limit: the plan allows 3 active vans', hint: 'vehicle_limit', details: null }) })
      : route.continue()));
    await page.goto(`/${LOCALE}/staff/vehicles/${van!.id}/edit`);
    await expect(page.getByTestId('vehicle-lifecycle-status')).toHaveValue('active', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Your plan allows no more active vans.')).toBeVisible({ timeout: 30_000 });
    expect(page.url()).toContain('/edit');
  });
});

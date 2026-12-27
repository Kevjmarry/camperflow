import { test, expect, type Page } from '@playwright/test';
import { accessFromItems, keepTrialUntil, lookupKeysFor, parseChoice, ALL_LOOKUP_KEYS } from '../../../lib/billing/stripePrices';

// Plans & add-ons PR B: paying in the app through Stripe. Prices are found by lookup key
// (plan_<plan>, addon_<plan>_<online_booking|digital_contracts|complete>), the webhook turns a
// subscription into plan + paid add-ons. A real card payment cannot run in CI, and the demo
// companies never pay (the routes refuse them), so the browser part answers the API calls.

const LOCALE = 'en';
const DAY = 86_400_000;

test('lookup keys: one plan line plus one add-on line (both = Complete)', () => {
  expect(lookupKeysFor('core', {})).toEqual(['plan_core']);
  expect(lookupKeysFor('core', { online_booking: true })).toEqual(['plan_core', 'addon_core_online_booking']);
  expect(lookupKeysFor('pro', { digital_contracts: true })).toEqual(['plan_pro', 'addon_pro_digital_contracts']);
  expect(lookupKeysFor('starter', { online_booking: true, digital_contracts: true })).toEqual(['plan_starter', 'addon_starter_complete']);
  expect(ALL_LOOKUP_KEYS).toHaveLength(32);
  expect(new Set(ALL_LOOKUP_KEYS).size).toBe(32);
  expect(parseChoice({ plan: 'growth', addons: { online_booking: true, digital_contracts: 'yes' } }))
    .toEqual({ plan: 'growth', addons: { online_booking: true, digital_contracts: false }, interval: 'month' });
  expect(parseChoice({ plan: 'enterprise' })).toBeNull();
  expect(parseChoice(null)).toBeNull();
});

test('subscription → access: plan, add-ons, Complete gives both, legacy plan price ids still work', () => {
  expect(accessFromItems([{ lookupKey: 'plan_growth', priceId: 'price_x' }, { lookupKey: 'addon_growth_complete', priceId: 'price_y' }]))
    .toEqual({ plan: 'growth', addons: { online_booking: true, digital_contracts: true }, unknown: [], interval: 'month' });
  expect(accessFromItems([{ lookupKey: 'plan_core', priceId: 'a' }, { lookupKey: 'addon_core_digital_contracts', priceId: 'b' }]))
    .toEqual({ plan: 'core', addons: { online_booking: false, digital_contracts: true }, unknown: [], interval: 'month' });
  // The website's existing plan price (test mode) without a lookup key.
  expect(accessFromItems([{ lookupKey: null, priceId: 'price_1TZXVCIhm4YI8m306ZWJWBfu' }]).plan).toBe('core');
  expect(accessFromItems([{ lookupKey: 'something_else', priceId: 'price_z' }]))
    .toEqual({ plan: null, addons: { online_booking: false, digital_contracts: false }, unknown: ['something_else'], interval: 'month' });
});

test('trial days are kept only when the trial still has more than 2 days', () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  const end = '2026-12-20T10:00:00Z';
  expect(keepTrialUntil(end, now)).toBe(Date.parse(end) / 1000);
  expect(keepTrialUntil('2026-12-12T10:00:00Z', now)).toBeNull(); // Stripe needs 48 h ahead
  expect(keepTrialUntil(null, now)).toBeNull();
});

test('billing routes: signed-out callers get 401; the demo company is refused; the webhook needs a Stripe signature', async ({ page, playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const anon = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  const choice = { plan: 'core', addons: { online_booking: true }, locale: LOCALE };
  expect((await anon.post('/api/billing/checkout', { data: choice })).status()).toBe(401);
  expect((await anon.post('/api/billing/change', { data: choice })).status()).toBe(401);
  // No signature, or a wrong one: refused before anything is read or written.
  expect((await anon.post('/api/webhooks/stripe', { data: { type: 'customer.subscription.updated' } })).status()).toBe(400);
  expect((await anon.post('/api/webhooks/stripe', {
    data: { type: 'checkout.session.completed' }, headers: { 'stripe-signature': 't=1,v1=bad' },
  })).status()).toBe(400);
  await anon.dispose();

  // The signed-in demo manager: the demo company never pays.
  for (const path of ['/api/billing/checkout', '/api/billing/change']) {
    const res = await page.request.post(path, { data: choice });
    expect(res.status(), path).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('exempt');
  }
});

async function fakeStatus(page: Page, status: Record<string, unknown>) {
  await page.route('**/rest/v1/rpc/my_billing_status*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ subscription_status: 'none', plan: null, exempt: false, included_vehicles: 0, included_staff: 0, grace_ends_at: null, trial_ends_at: null, ...status }),
  }));
}

test('Your plan: Subscribe sends the choice to checkout and shows why it could not open', async ({ page }) => {
  await fakeStatus(page, { state: 'trial', plan: 'growth', trial_ends_at: new Date(Date.now() + 12 * DAY).toISOString() });
  let sent: unknown = null;
  await page.route('**/api/billing/checkout', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'prices_missing' }) });
  });
  await page.goto(`/${LOCALE}/staff/settings/billing`);
  await expect(page.getByTestId('your-plan')).toHaveAttribute('data-state', 'trial', { timeout: 60_000 });
  // The trial continues after paying: the note names the date of the first charge.
  await expect(page.getByTestId('your-plan-pay-note')).toContainText('first charge');
  await expect(page.getByTestId('your-plan-pick-digital_contracts')).not.toBeChecked(); // add-ons start unticked (Kevin 2026-12-27)
  await page.getByTestId('your-plan-pick-online_booking').check();
  await page.getByTestId('your-plan-subscribe').click();
  await expect(page.getByTestId('your-plan-error')).toHaveAttribute('data-error', 'prices_missing');
  expect(sent).toEqual({ plan: 'growth', addons: { online_booking: true, digital_contracts: false }, interval: 'month', locale: LOCALE });
});

test('Your plan: a paying company updates in place; back from Stripe it waits for the plan to be active', async ({ page }) => {
  await fakeStatus(page, { state: 'active', subscription_status: 'active', plan: 'core' });
  let sent: unknown = null;
  await page.route('**/api/billing/change', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, changed: true }) });
  });
  await page.goto(`/${LOCALE}/staff/settings/billing?checkout=success`);
  await expect(page.getByTestId('your-plan')).toHaveAttribute('data-state', 'active', { timeout: 60_000 });
  await expect(page.getByTestId('your-plan-notice-activated')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('your-plan-subscribe')).toHaveCount(0);
  await page.getByTestId('your-plan-option-growth').click();
  await page.getByTestId('your-plan-update').click();
  await expect(page.getByTestId('your-plan-notice-updated')).toBeVisible();
  expect((sent as { plan: string }).plan).toBe('growth');

  await page.goto(`/${LOCALE}/staff/settings/billing?checkout=cancelled`);
  await expect(page.getByTestId('your-plan-notice-cancelled')).toBeVisible({ timeout: 60_000 });
});

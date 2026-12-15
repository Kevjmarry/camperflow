import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { toInstantConfig, instantApplies, depositFor } from '../../../lib/booking/instant';

// Instant booking, part 2: the widget's "Book now" with a deposit. The rule (which vans, how many
// days ahead, how big the deposit is) is checked directly. The demo company has no connected
// Stripe account, so its widget keeps the normal request button and the API never asks Stripe;
// the banner a guest sees when coming back from the payment page is checked on the widget.

const LOCALE = 'en';
let db: SupabaseClient | null = null;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select('widget_public_enabled, booking_requests_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (db && original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the rule: chosen vans, days ahead, deposit as percent / fixed / all', () => {
  const base = { vehicle_ids: ['van-a'], deposit_type: 'percent', deposit_value: 30, min_days: 7, currency: 'EUR', today: '2096-03-01' };
  const cfg = toInstantConfig(base)!;
  expect(cfg).not.toBeNull();
  expect(toInstantConfig(null)).toBeNull();
  expect(toInstantConfig({ deposit_type: 'percent' })).toBeNull(); // no company date

  expect(instantApplies(cfg, 'van-a', '2096-03-08')).toBe(true); // exactly 7 days ahead
  expect(instantApplies(cfg, 'van-a', '2096-03-07')).toBe(false); // 6 days: a request
  expect(instantApplies(cfg, 'van-b', '2096-04-01')).toBe(false); // van not chosen
  expect(instantApplies(cfg, 'van-a', 'soon')).toBe(false);
  expect(instantApplies(null, 'van-a', '2096-04-01')).toBe(false);
  expect(instantApplies({ ...cfg, vehicle_ids: null, min_days: 0 }, 'any-van', '2096-03-01')).toBe(true); // all vans, today

  expect(depositFor(cfg, 1000)).toBe(300);
  expect(depositFor(cfg, 333.33)).toBe(100); // rounded to cents
  expect(depositFor({ ...cfg, deposit_type: 'fixed', deposit_value: 250 }, 1000)).toBe(250);
  expect(depositFor({ ...cfg, deposit_type: 'fixed', deposit_value: 250 }, 180)).toBe(180); // never above the price
  expect(depositFor({ ...cfg, deposit_type: 'full' }, 812.5)).toBe(812.5);
  expect(depositFor(cfg, 0)).toBe(0);
  expect(depositFor({ ...cfg, deposit_value: 150 }, 100)).toBe(100); // percent capped at 100
});

test('a company without a connected Stripe account keeps the request button', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('request-submit')).not.toHaveText(/Book now/);
  await expect(page.getByTestId('instant-deposit')).toHaveCount(0);
  await expect(page.getByTestId('instant-pay-step')).toHaveCount(0);
});

test('coming back from the payment page: paid and not-finished banners', async ({ page }) => {
  const banner = page.getByTestId('widget-instant-result');
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?instant=paid`);
  await expect(banner).toHaveAttribute('data-state', 'paid', { timeout: 60_000 });
  await expect(banner).toContainText('payment went through');
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?instant=cancelled`);
  await expect(banner).toHaveAttribute('data-state', 'cancelled', { timeout: 60_000 });
  await expect(banner).toContainText('Nothing was charged');
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?instant=whatever`);
  await expect(page.getByRole('button', { name: 'Request booking' }).first()).toBeVisible({ timeout: 60_000 });
  await expect(banner).toHaveCount(0);
});

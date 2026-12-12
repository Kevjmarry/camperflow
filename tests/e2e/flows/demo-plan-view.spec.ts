import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Demo plan view (migration 164) and locked add-on cards:
//  * only a demo company's manager can switch its add-ons (demo_set_addons); visitors cannot;
//  * Your plan in the demo looks like day 1 of a trial, with a presenter switch
//    (Complete / Standard / + Online booking / + Digital contracts) and no payment;
//  * where an add-on is off, staff see what it gives and a "See plans" link instead of nothing.
// Demo companies only: both add-ons are switched back on afterwards and the test booking deleted.

const LOCALE = 'en';
let db: SupabaseClient;
let tb: TestBooking;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  await db.rpc('demo_set_addons', { p_online_booking: true, p_digital_contracts: true });
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

const has = async (key: string) => (await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: key })).data;

test('only demo managers can switch the demo add-ons; visitors cannot', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  expect((await anon.rpc('demo_set_addons', { p_online_booking: false, p_digital_contracts: false })).error).not.toBeNull();

  expect((await db.rpc('demo_set_addons', { p_online_booking: false, p_digital_contracts: true })).error).toBeNull();
  expect(await has('online_booking')).toBe(false);
  expect(await has('digital_contracts')).toBe(true);
  expect((await db.rpc('demo_set_addons', { p_online_booking: true, p_digital_contracts: true })).error).toBeNull();
  expect(await has('online_booking')).toBe(true);
});

test('presenter switch: Standard locks both add-ons with upgrade cards; Complete brings everything back', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/billing`);
  const sw = page.getByTestId('your-plan-demo-switch');
  await expect(sw).toBeVisible({ timeout: 60_000 });
  await expect(sw).toHaveAttribute('data-level', 'complete');
  await expect(page.getByTestId('your-plan-state')).toContainText('30 days');
  await expect(page.getByTestId('your-plan-picker')).toBeVisible();
  await expect(page.getByTestId('your-plan-subscribe')).toBeDisabled();
  await test.info().attach(`your plan demo (${test.info().project.name})`, { body: await page.getByTestId('your-plan').screenshot(), contentType: 'image/png' });

  await page.getByTestId('your-plan-demo-standard').click();
  await expect(sw).toHaveAttribute('data-level', 'standard', { timeout: 20_000 });
  await expect(page.getByTestId('your-plan-addon-online_booking')).toHaveAttribute('data-kind', 'off');

  // Booking page: the contract card becomes an upgrade card.
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const locked = page.getByTestId('contract-addon-locked');
  await expect(locked).toBeVisible({ timeout: 60_000 });
  await expect(locked).toContainText('Digital contracts');
  await test.info().attach(`locked contract (${test.info().project.name})`, { body: await locked.screenshot(), contentType: 'image/png' });

  // Requests: an upgrade card instead of a grey note.
  await page.goto(`/${LOCALE}/staff/requests`);
  const req = page.getByTestId('requests-addon-off');
  await expect(req).toBeVisible({ timeout: 60_000 });
  await expect(req).toContainText('Online booking');

  // Reports: a short note where the Requests & sources tab would be.
  await page.goto(`/${LOCALE}/staff/reports`);
  await expect(page.getByTestId('reports-addon-locked')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('reports-tabs')).toHaveCount(0);

  // "See plans" goes back to Your plan.
  await page.getByTestId('reports-addon-locked').getByTestId('addon-locked-upgrade').click();
  await expect(page).toHaveURL(/\/staff\/settings\/billing/, { timeout: 30_000 });

  // + Online booking only: requests open again, contracts stay locked.
  await page.getByTestId('your-plan-demo-online_booking').click();
  await expect(page.getByTestId('your-plan-demo-switch')).toHaveAttribute('data-level', 'online_booking', { timeout: 20_000 });
  await page.goto(`/${LOCALE}/staff/requests`);
  await expect(page.getByTestId('requests-tab-pending')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('requests-addon-off')).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await expect(page.getByTestId('contract-addon-locked')).toBeVisible({ timeout: 60_000 });

  // Complete: nothing locked.
  await page.goto(`/${LOCALE}/staff/settings/billing`);
  await page.getByTestId('your-plan-demo-complete').click();
  await expect(page.getByTestId('your-plan-demo-switch')).toHaveAttribute('data-level', 'complete', { timeout: 20_000 });
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await expect(page.getByTestId('booking-payments').or(page.getByTestId('booking-agreed-price')).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('contract-addon-locked')).toHaveCount(0);
  expect(await has('online_booking')).toBe(true);
  expect(await has('digital_contracts')).toBe(true);
});

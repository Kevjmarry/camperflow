import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Special arrangement (was "free stay"; migration 185, Kevin 2026-12-14): a friends & family
// booking starts at 0, but a manager can type in a reduced price on the booking page.
// One throwaway E2E booking two years ahead; deleted afterwards. Demo companies only.

const DAY = 86_400_000;
const LOCALE = 'en';
const YEAR = new Date().getFullYear() + 2;

let db: SupabaseClient;
let tb: TestBooking;
let manager = false;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  const pickup = new Date(Date.UTC(YEAR, 4, 1, 10) + (Date.now() % 40) * DAY);
  tb = await createTestBooking(db, { pickupAt: pickup, returnAt: new Date(pickup.getTime() + 3 * DAY) });
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('booking page: "Special arrangement" starts at 0 and a manager can set a reduced price', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  expect((await db.from('bookings').update({ free_stay: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('free-stay');
  await expect(card).toHaveAttribute('data-free', 'true', { timeout: 60_000 });
  await expect(card).toContainText('Special arrangement (friends & family)');
  await expect(card).not.toContainText(/free stay/i);

  const price = page.getByTestId('booking-agreed-price');
  await expect(price).toHaveAttribute('data-amount', '0', { timeout: 15_000 });
  await price.getByTestId('agreed-price-input').fill('120');
  await price.getByTestId('agreed-price-save').click();
  await expect(price).toHaveAttribute('data-amount', '120', { timeout: 15_000 });
  const { data } = await db.from('bookings').select('free_stay, agreed_price, balance_invoice_reminder_enabled').eq('id', tb.bookingId).single();
  expect(data).toMatchObject({ free_stay: true, balance_invoice_reminder_enabled: false });
  expect(Number(data!.agreed_price)).toBe(120);
});

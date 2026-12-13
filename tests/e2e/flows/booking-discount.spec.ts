import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { bookingTotal, loadEarnings } from '../../../lib/finance/bookingTotal';

// Discounts PR D3 (migration 174): a manual discount on a booking (% max 50 or fixed), off the
// rental only, counted where CamperFlow works the total out (saved lines / price list); an agreed
// price wins, and bookings confirmed from a widget request use the agreed price instead.
// One throwaway E2E booking two years ahead; deleted afterwards. Demo companies only.

const DAY = 86_400_000;
const LOCALE = 'en';
const YEAR = new Date().getFullYear() + 2;
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

let db: SupabaseClient;
let tb: TestBooking;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const pickup = new Date(Date.UTC(YEAR, 2, 1, 10) + (Date.now() % 40) * DAY);
  tb = await createTestBooking(db, { pickupAt: pickup, returnAt: new Date(pickup.getTime() + 4 * DAY) });
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('total rule: off the rental only, where the total is worked out; agreed / confirmed win', () => {
  expect(bookingTotal({ savedLinesTotal: 100, rental: 600, manualDiscount: { type: 'percent', value: 10 } })).toEqual({ amount: 640, source: 'lines', discount: 60 });
  expect(bookingTotal({ calculated: 700, rental: 600, manualDiscount: { type: 'amount', value: 900 } })).toEqual({ amount: 100, source: 'calculated', discount: 600 });
  expect(bookingTotal({ agreedPrice: 500, calculated: 700, rental: 600, manualDiscount: { type: 'percent', value: 10 } })).toEqual({ amount: 500, source: 'agreed' });
  expect(bookingTotal({ confirmedPrice: 650, calculated: 700, rental: 600, manualDiscount: { type: 'percent', value: 10 } })).toEqual({ amount: 650, source: 'confirmed' });
  expect(bookingTotal({ calculated: 700, rental: 600, manualDiscount: { type: 'percent', value: 60 } })).toEqual({ amount: 700, source: 'calculated' });
});

test('the database refuses a % over 50 and a type without a value', async () => {
  const over = await db.from('bookings').update({ discount_type: 'percent', discount_value: 60 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(over.error).not.toBeNull();
  const half = await db.from('bookings').update({ discount_type: 'amount', discount_value: null }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(half.error).not.toBeNull();
});

test('a manager sets, sees and removes a discount on the booking page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('booking-discount');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card).toHaveAttribute('data-set', 'false');

  await card.getByTestId('booking-discount-type').selectOption('percent');
  await card.getByTestId('booking-discount-value').fill('60');
  await card.getByTestId('booking-discount-save').click();
  await expect(card.getByTestId('booking-discount-msg')).toHaveAttribute('data-ok', 'false');

  await card.getByTestId('booking-discount-value').fill('12,5');
  await card.getByTestId('booking-discount-note').fill('Loyal friend');
  await card.getByTestId('booking-discount-save').click();
  await expect(card).toHaveAttribute('data-set', 'true', { timeout: 15_000 });
  const { data } = await db.from('bookings').select('discount_type, discount_value, discount_note').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(data).toMatchObject({ discount_type: 'percent', discount_note: 'Loyal friend' });
  expect(Number(data!.discount_value)).toBe(12.5);

  // Same numbers as the shared loader (Earnings, contract, payments).
  const e = await loadEarnings(db, DEMO_COMPANY_ID, '', '', tb.bookingId);
  const row = e.rows[0];
  expect(row.manualDiscount).toMatchObject({ type: 'percent', value: 12.5, note: 'Loyal friend' });
  if (row.withoutAgreed.source === 'lines' || row.withoutAgreed.source === 'calculated') {
    expect(row.withoutAgreed.discount ?? 0).toBeGreaterThan(0);
    await expect(card).toHaveAttribute('data-applied', String(row.withoutAgreed.discount));
  }

  // An agreed price wins over the discount.
  await page.getByTestId('agreed-price-input').fill('777');
  await page.getByTestId('agreed-price-save').click();
  await expect(page.getByTestId('booking-agreed-price')).toHaveAttribute('data-amount', '777', { timeout: 15_000 });
  await expect(card.getByTestId('booking-discount-summary')).toContainText('agreed price above wins');
  await page.getByTestId('agreed-price-clear').click();
  await expect(page.getByTestId('booking-agreed-price')).not.toHaveAttribute('data-source', 'agreed', { timeout: 15_000 });

  await card.getByTestId('booking-discount-clear').click();
  await expect(card).toHaveAttribute('data-set', 'false', { timeout: 15_000 });
  const after = await db.from('bookings').select('discount_type, discount_value, discount_note').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(after.data).toEqual({ discount_type: null, discount_value: null, discount_note: null });
});

test('a booking confirmed from a request points to the agreed price instead', async ({ page }) => {
  const { data: b } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const meta = { ...((b?.staff_metadata as Record<string, unknown> | null) ?? {}), booking_request: { final_price: 850 } };
  expect((await db.from('bookings').update({ staff_metadata: meta }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('booking-discount');
  await expect(card.getByTestId('booking-discount-from-request')).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('booking-discount-save')).toHaveCount(0);
});

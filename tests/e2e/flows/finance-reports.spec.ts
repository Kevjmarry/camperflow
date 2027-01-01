import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, companyYear, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { bookingTotal, loadEarnings } from '../../../lib/finance/bookingTotal';

// Finance reports (migration 157): the agreed price on a booking, the one "what is it worth" rule
// shared with the contract, and Reports → Earnings by month and by van. One throwaway E2E booking
// next year (no collision with demo bookings); deleted afterwards. Demo companies only.

const DAY = 86_400_000;
const LOCALE = 'en';
let NEXT_YEAR = new Date().getFullYear() + 1; // set from the company's (frozen demo) year in beforeAll

let db: SupabaseClient;
let tb: TestBooking;
let vehicleId: string | null = null;
let monthKey = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  NEXT_YEAR = (await companyYear(db)) + 1;
  const pickup = new Date(Date.UTC(NEXT_YEAR, 10, 1, 10) + (Date.now() % 25) * DAY);
  tb = await createTestBooking(db, { pickupAt: pickup, returnAt: new Date(pickup.getTime() + 3 * DAY) });
  const { data, error } = await db.from('bookings').select('vehicle_id, pickup_at').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  vehicleId = data!.vehicle_id as string | null;
  monthKey = (data!.pickup_at as string).slice(0, 7);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('one rule: agreed → confirmed → rental + extras → import → price list', () => {
  expect(bookingTotal({ agreedPrice: '900', confirmedPrice: 800, calculated: 700 })).toEqual({ amount: 900, source: 'agreed' });
  expect(bookingTotal({ agreedPrice: null, confirmedPrice: 800, calculated: 700 })).toEqual({ amount: 800, source: 'confirmed' });
  expect(bookingTotal({ savedLinesTotal: 150.25, rental: 600, calculated: 999, importedTotal: '500' })).toEqual({ amount: 750.25, source: 'lines' });
  expect(bookingTotal({ importedTotal: '0', calculated: 640 })).toEqual({ amount: 640, source: 'calculated' });
  expect(bookingTotal({ importedTotal: '512.40', calculated: 640 })).toEqual({ amount: 512.4, source: 'imported' });
  expect(bookingTotal({ agreedPrice: -5 })).toEqual({ amount: null, source: 'none' });
});

test('the agreed price is saved on the booking and wins in the earnings', async () => {
  expect((await db.from('bookings').update({ agreed_price: 1234.5 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const e = await loadEarnings(db, DEMO_COMPANY_ID, `${NEXT_YEAR}-01-01`, `${NEXT_YEAR + 1}-01-01`);
  const row = e.rows.find((r) => r.id === tb.bookingId);
  expect(row).toMatchObject({ amount: 1234.5, source: 'agreed', earned: false, nights: 3 });
  expect(row!.withoutAgreed.source).not.toBe('agreed');
  // Negative prices are refused by the database.
  expect((await db.from('bookings').update({ agreed_price: -1 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).not.toBeNull();
});

test('Reports → Earnings shows the booking by month and by van', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/reports`);
  const report = page.getByTestId('earnings-report');
  await expect(report).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await page.getByTestId('reports-period').selectOption(String(NEXT_YEAR));
  const month = page.getByTestId(`reports-month-${monthKey}`);
  await expect.poll(async () => Number(await month.getAttribute('data-upcoming')), { timeout: 30_000 }).toBeGreaterThanOrEqual(1234.5);
  await expect(page.getByTestId(`reports-month-${NEXT_YEAR}-01`)).toBeVisible();
  await expect(page.getByTestId(`reports-month-${NEXT_YEAR}-12`)).toBeVisible();
  await expect(page.getByTestId('reports-legend')).toBeVisible();

  // Same numbers as the shared loader.
  const e = await loadEarnings(db, DEMO_COMPANY_ID, `${NEXT_YEAR}-01-01`, `${NEXT_YEAR + 1}-01-01`);
  const vanTotal = e.rows.filter((r) => (r.vehicleId ?? '') === (vehicleId ?? '')).reduce((a, r) => a + (r.amount ?? 0), 0);
  await expect(page.getByTestId(`reports-van-${vehicleId || 'none'}`)).toHaveAttribute('data-amount', vanTotal.toFixed(2));
  await expect(page.getByTestId('reports-van-table')).toBeVisible();

  // Tap a month: the readout names its numbers; the table view lists every month.
  await month.click();
  await expect(page.getByTestId('reports-readout')).toContainText(String(NEXT_YEAR));
  await page.getByTestId('reports-month-table-toggle').click();
  await expect(page.getByTestId('reports-month-table').locator('tbody tr')).toHaveCount(12);

  // Custom dates narrow the period.
  await page.getByTestId('reports-period').selectOption('custom');
  await expect(page.getByTestId('reports-from')).toBeVisible();
});

test('staff set and remove the agreed price on the booking page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('booking-agreed-price');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card).toHaveAttribute('data-source', 'agreed');
  await card.getByTestId('agreed-price-input').fill('abc');
  await card.getByTestId('agreed-price-save').click();
  await expect(card.getByTestId('agreed-price-msg')).toBeVisible();
  await card.getByTestId('agreed-price-input').fill('999,90');
  await card.getByTestId('agreed-price-save').click();
  await expect(card).toHaveAttribute('data-amount', '999.9', { timeout: 15_000 });
  const { data } = await db.from('bookings').select('agreed_price').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(Number(data!.agreed_price)).toBe(999.9);

  await card.getByTestId('agreed-price-clear').click();
  await expect(card).not.toHaveAttribute('data-source', 'agreed', { timeout: 15_000 });
  const after = await db.from('bookings').select('agreed_price').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(after.data!.agreed_price).toBeNull();
});

test('the new booking form has the optional agreed price field', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  await expect(page.getByTestId('booking-new-agreed-price')).toBeVisible({ timeout: 60_000 });
});

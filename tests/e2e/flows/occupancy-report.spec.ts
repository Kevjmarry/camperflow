import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { buildOccupancy, nightsOf } from '../../../lib/finance/occupancy';

// Reports → Occupancy: nights each van was rented in a period, the fleet total and month by month.
// One throwaway 3-night E2E booking next year; deleted afterwards. Demo companies only.

const DAY = 86_400_000;
const LOCALE = 'en';
const NEXT_YEAR = new Date().getFullYear() + 1;

let db: SupabaseClient;
let tb: TestBooking;
let vehicleId = '';
let fromDay = '';
let toDay = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const pickup = new Date(Date.UTC(NEXT_YEAR, 8, 1, 10) + (Date.now() % 40) * DAY);
  tb = await createTestBooking(db, { pickupAt: pickup, returnAt: new Date(pickup.getTime() + 3 * DAY) });
  const { data, error } = await db.from('bookings').select('vehicle_id').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  vehicleId = String(data!.vehicle_id);
  fromDay = pickup.toISOString().slice(0, 10);
  toDay = new Date(pickup.getTime() + 2 * DAY).toISOString().slice(0, 10); // the 3 nights
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('the rule: pickup day to the night before return; retired vans stop counting', () => {
  expect(nightsOf('2030-01-30', '2030-02-02')).toEqual(['2030-01-30', '2030-01-31', '2030-02-01', '2030-02-02']);
  const vans = [
    { id: 'a', name: 'A', retiredAt: null },
    { id: 'b', name: 'B', retiredAt: '2030-01-03' },
    { id: 'c', name: 'C', retiredAt: '2029-01-01' },
  ];
  const r = buildOccupancy(vans, [
    { vehicleId: 'a', pickupDay: '2029-12-30', returnDay: '2030-01-03' }, // 2 nights inside (1st, 2nd)
    { vehicleId: 'a', pickupDay: '2030-01-05', returnDay: '2030-01-05' }, // same day: 1 night
    { vehicleId: 'b', pickupDay: '2030-01-01', returnDay: '2030-01-02' }, // 1 night
    { vehicleId: null, pickupDay: '2030-01-01', returnDay: '2030-01-04' }, // no van: ignored
  ], '2030-01-01', '2030-01-10');
  expect(r.vans.map((v) => v.id)).toEqual(['b', 'a']); // busiest first; C was gone before the period
  expect(r.vans[1]).toMatchObject({ nights: 3, available: 10, pct: 30, bookings: 2 });
  expect(r.vans[0]).toMatchObject({ nights: 1, available: 2, pct: 50, bookings: 1 });
  expect(r).toMatchObject({ nights: 4, available: 12, bookings: 3 });
  expect(r.months).toEqual([{ month: '2030-01', nights: 4, available: 12, pct: 33.3 }]);
});

test('Reports → Occupancy shows the booked van full for its 3 nights', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/reports`);
  const report = page.getByTestId('occupancy-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  // Whole year by default, with a month list.
  await expect(page.getByTestId('occ-from')).toHaveValue(/-01-01$/);
  await expect(page.getByTestId('occ-to')).toHaveValue(/-12-31$/);

  await page.getByTestId('occ-to').fill(toDay);
  await page.getByTestId('occ-from').fill(fromDay);
  const row = page.locator(`[data-testid="occ-van-row"][data-van="${vehicleId}"]`);
  await expect(row).toHaveAttribute('data-nights', '3', { timeout: 30_000 });
  await expect(row).toHaveAttribute('data-available', '3');
  await expect(row).toHaveAttribute('data-pct', '100');
  // Top of the list: nothing beats 100 %.
  await expect(page.getByTestId('occ-van-row').first()).toHaveAttribute('data-pct', '100');
  await expect(page.getByTestId('occ-top')).not.toHaveAttribute('data-van', '');
  const total = page.getByTestId('occ-total');
  expect(Number(await total.getAttribute('data-nights'))).toBeGreaterThanOrEqual(3);

  // A wrong range says so.
  await page.getByTestId('occ-from').fill(`${NEXT_YEAR + 5}-01-01`);
  await expect(page.getByTestId('occ-invalid')).toBeVisible();
});

test('the month list appears for a longer period and the table fits the screen', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/reports`);
  const report = page.getByTestId('occupancy-report');
  await expect(report).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await page.getByTestId('occ-to').fill(`${NEXT_YEAR}-12-31`);
  await page.getByTestId('occ-from').fill(`${NEXT_YEAR}-01-01`);
  await expect(page.locator(`[data-testid="occ-van-row"][data-van="${vehicleId}"]`)).toHaveAttribute('data-nights', /^[3-9]|\d{2,}$/, { timeout: 30_000 });
  await page.getByTestId('occ-months-box').locator('summary').click();
  await expect(page.getByTestId('occ-month-row')).toHaveCount(12);
  // No sideways scroll of the whole page on phones.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

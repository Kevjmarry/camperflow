import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// New booking: the times typed in the form are the staff member's local time. With the browser in
// Slovakia (summer time, UTC+2), 10:00 must be saved as 08:00 UTC, not 10:00 UTC (the form used to
// send the time without a zone). Throwaway E2E booking and client, deleted afterwards.

test.use({ timezoneId: 'Europe/Bratislava' });

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = Date.now();
const EMAIL = `e2e-tz-${RUN}@example.com`;

let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
});

test.afterAll(async () => {
  await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).eq('customer_email', EMAIL);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL);
});

test('a booking typed as 10:00 in Slovakia is saved as 10:00 Slovak time', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  // A summer week far ahead, shifted per run, on a van that is free then.
  const pickup = Date.UTC(2033, 5, 1) + (RUN % 60) * DAY;
  const ret = pickup + 3 * DAY;
  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  const { data: busy } = await db.from('bookings').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID)
    .lt('pickup_at', new Date(ret + DAY).toISOString()).gt('return_at', new Date(pickup - DAY).toISOString());
  const taken = new Set((busy ?? []).map((b) => b.vehicle_id));
  const vehicleId = ((vehicles ?? []).find((v) => !taken.has(v.id))?.id as string) ?? '';
  test.skip(!vehicleId, 'no free demo van');

  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const vehicle = page.locator('select[name="vehicle_id"]');
  await expect(vehicle).toBeVisible({ timeout: 60_000 });
  await expect(vehicle.locator(`option[value="${vehicleId}"]`)).toHaveCount(1, { timeout: 30_000 });
  await vehicle.selectOption(vehicleId);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  await page.locator('input[name="pickup_at"]').fill(`${day(pickup)}T10:00`);
  await page.locator('input[name="return_at"]').fill(`${day(ret)}T17:00`);
  await page.locator('input[name="customer_name"]').fill('E2E Timezone');
  await page.locator('input[name="customer_last_name"]').fill(String(RUN));
  await page.locator('input[name="customer_phone"]').fill('+421900555777');
  await page.locator('input[name="customer_email"]').fill(EMAIL);
  if (await page.getByTestId('block-overlap-accept').count()) await page.getByTestId('block-overlap-accept').check();
  await page.getByTestId('booking-new-submit').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/bookings$`), { timeout: 30_000 });

  const { data: booking } = await db.from('bookings').select('pickup_at, return_at').eq('company_id', DEMO_COMPANY_ID)
    .eq('customer_email', EMAIL).single();
  expect(booking).toBeTruthy();
  // Summer time in Slovakia is UTC+2.
  expect(new Date(booking!.pickup_at as string).toISOString()).toBe(`${day(pickup)}T08:00:00.000Z`);
  expect(new Date(booking!.return_at as string).toISOString()).toBe(`${day(ret)}T15:00:00.000Z`);
});

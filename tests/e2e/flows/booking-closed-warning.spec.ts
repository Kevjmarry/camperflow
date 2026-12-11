import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Staff booking forms warn when the van is closed / blocked (vehicle_blocks) on the chosen dates:
// saving needs "Book anyway" ticked. A throwaway E2E booking (far future) and a temporary closed
// period on its van, both deleted afterwards. Demo companies only.

const LOCALE = 'en';
const DAY = 86_400_000;

let db: SupabaseClient;
let tb: TestBooking | undefined;
let vehicleId = '';
let blockId = '';
let pickup = 0;

// datetime-local value; times at 10:00 / 17:00 keep every date well inside whole blocked days.
const local = (ms: number, hhmm: string) => `${new Date(ms).toISOString().slice(0, 10)}T${hhmm}`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  tb = await createTestBooking(db);
  const { data: b, error } = await db.from('bookings').select('vehicle_id, pickup_at').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  expect(b!.vehicle_id, 'the test booking needs a vehicle').toBeTruthy();
  vehicleId = b!.vehicle_id as string;
  pickup = Date.parse(`${(b!.pickup_at as string).slice(0, 10)}T00:00:00Z`);

  // Closed from pickup+40 days to pickup+48 days (whole days, like the closed-days feature).
  const ins = await db.from('vehicle_blocks').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, source_type: 'manual',
    source_booking_id: `manual_e2e_${Date.now()}`, label: 'E2E Closed', block_type: 'unavailable',
    start_at: new Date(pickup + 40 * DAY).toISOString(), end_at: new Date(pickup + 48 * DAY).toISOString(),
  }).select('id').single();
  expect(ins.error).toBeNull();
  blockId = ins.data!.id as string;
});

test.afterAll(async () => {
  if (blockId) await db.from('vehicle_blocks').delete().eq('id', blockId).eq('company_id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('new booking: closed dates warn and need "Book anyway"; other dates do not', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const vehicle = page.locator('select[name="vehicle_id"]');
  await expect(vehicle).toBeVisible({ timeout: 60_000 });
  await expect(vehicle.locator(`option[value="${vehicleId}"]`)).toHaveCount(1, { timeout: 30_000 });
  await vehicle.selectOption(vehicleId);
  await page.locator('input[name="pickup_at"]').fill(local(pickup + 41 * DAY, '10:00'));
  await page.locator('input[name="return_at"]').fill(local(pickup + 44 * DAY, '17:00'));

  const warning = page.getByTestId('block-overlap-warning');
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await expect(warning).toContainText('E2E Closed');
  const submit = page.getByTestId('booking-new-submit');
  await expect(submit).toBeDisabled();
  await page.getByTestId('block-overlap-accept').check();
  await expect(submit).toBeEnabled();

  // Dates outside the closed period: no warning.
  await page.locator('input[name="pickup_at"]').fill(local(pickup + 60 * DAY, '10:00'));
  await page.locator('input[name="return_at"]').fill(local(pickup + 63 * DAY, '17:00'));
  await expect(warning).toHaveCount(0, { timeout: 15_000 });
});

test('edit booking: moving into the closed period warns; saving after "Book anyway" works', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('booking-action-edit').click();
  const warning = page.getByTestId('block-overlap-warning');
  // The booking's own dates are outside the period: nothing shown.
  await expect(page.locator('input[name="pickup_at"]')).toBeVisible();
  await expect(warning).toHaveCount(0);

  await page.locator('input[name="pickup_at"]').fill(local(pickup + 41 * DAY, '10:00'));
  await page.locator('input[name="return_at"]').fill(local(pickup + 44 * DAY, '17:00'));
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await expect(warning).toContainText('E2E Closed');
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();
  await page.getByTestId('block-overlap-accept').check();
  await expect(save).toBeEnabled();
  await save.click();

  await expect.poll(async () => {
    const { data } = await db.from('bookings').select('pickup_at').eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    return (data?.pickup_at as string | undefined)?.slice(0, 10);
  }, { timeout: 20_000 }).toBe(new Date(pickup + 41 * DAY).toISOString().slice(0, 10));
});

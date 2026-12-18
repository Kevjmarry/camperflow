import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 150: saving the booking edit page sends only the keys the form owns, so checklist
// data saved on another device while the page was open is kept. Throwaway E2E- booking, deleted after.

const LOCALE = 'en';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

async function meta(): Promise<Record<string, unknown>> {
  const { data, error } = await db.from('bookings').select('staff_metadata').eq('id', tb!.bookingId).single();
  expect(error).toBeNull();
  return (data?.staff_metadata ?? {}) as Record<string, unknown>;
}

test('the multi-key function sets and removes only the given keys', async () => {
  await db.rpc('patch_booking_staff_meta', { p_booking_id: tb!.bookingId, p_key: 'e2e_keep', p_value: 'kept' });
  const { data, error } = await db.rpc('patch_booking_staff_meta_keys', {
    p_booking_id: tb!.bookingId,
    p_patch: { e2e_a: 1, e2e_b: { nested: null }, e2e_keep_gone: null },
  });
  expect(error).toBeNull();
  expect(data).toBeTruthy();
  let m = await meta();
  expect(m.e2e_keep).toBe('kept');
  expect(m.e2e_a).toBe(1);
  expect(m.e2e_b).toEqual({ nested: null });
  await db.rpc('patch_booking_staff_meta_keys', { p_booking_id: tb!.bookingId, p_patch: { e2e_a: null, e2e_b: null } });
  m = await meta();
  expect('e2e_a' in m || 'e2e_b' in m).toBe(false);
  expect(m.e2e_keep).toBe('kept');

  const other = await db.rpc('patch_booking_staff_meta_keys', {
    p_booking_id: '00000000-0000-4000-8000-0000000000ff',
    p_patch: { e2e_x: 1 },
  });
  expect(other.error).toBeNull();
  expect(other.data).toBeNull();
});

test('saving the edit page keeps checklist data saved meanwhile', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('booking-action-edit').click();
  await expect(page.locator('#customer_name')).toBeVisible();

  // Another device saves checklist data while this page is open.
  const stamp = `E2E ${Date.now()}`;
  const { error } = await db.rpc('patch_booking_staff_meta', {
    p_booking_id: tb!.bookingId, p_key: 'e2e_checklist_meanwhile', p_value: stamp,
  });
  expect(error).toBeNull();

  await page.getByTestId('booking-guest-count').fill('2');
  let browserDialogs = 0;
  page.on('dialog', (d) => { browserDialogs++; void d.dismiss(); });
  await page.getByRole('button', { name: 'Save changes' }).click();
  // "Booking updated" shows in the page now, not in the browser's alert box.
  await expect(page.getByTestId('booking-saved')).toBeVisible({ timeout: 20_000 });
  expect(browserDialogs).toBe(0);

  await expect.poll(async () => (await meta()).guest_count, { timeout: 20_000 }).toBe(2);
  const m = await meta();
  expect(m.e2e_checklist_meanwhile).toBe(stamp);
  expect(m.e2e_keep).toBe('kept');
});

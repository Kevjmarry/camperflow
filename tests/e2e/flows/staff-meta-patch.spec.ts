import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 149: patch_booking_staff_meta changes ONE key of bookings.staff_metadata in the
// database, so two devices saving at the same moment never overwrite each other's key.
// Throwaway E2E- booking in the demo company; deleted afterwards.

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking | undefined;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId);
});

async function meta(): Promise<Record<string, unknown>> {
  const { data, error } = await db.from('bookings').select('staff_metadata').eq('id', tb!.bookingId).single();
  expect(error).toBeNull();
  return (data?.staff_metadata ?? {}) as Record<string, unknown>;
}

test('two saves at the same moment both stay, other keys untouched', async () => {
  const before = await meta();
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      db.rpc('patch_booking_staff_meta', { p_booking_id: tb!.bookingId, p_key: `e2e_key_${i}`, p_value: { n: i } }),
    ),
  );
  for (const r of results) {
    expect(r.error).toBeNull();
    expect(r.data).toBeTruthy();
  }
  const after = await meta();
  for (let i = 0; i < 6; i++) expect(after[`e2e_key_${i}`]).toEqual({ n: i });
  for (const k of Object.keys(before)) expect(after[k]).toEqual(before[k]);
});

test('null removes the key', async () => {
  const { error } = await db.rpc('patch_booking_staff_meta', { p_booking_id: tb!.bookingId, p_key: 'e2e_key_0', p_value: null });
  expect(error).toBeNull();
  const after = await meta();
  expect('e2e_key_0' in after).toBe(false);
  expect(after.e2e_key_1).toEqual({ n: 1 });
});

test('a booking outside the own company is not changed', async () => {
  // Another company's booking looks the same as a missing one to the function.
  const { data, error } = await db.rpc('patch_booking_staff_meta', {
    p_booking_id: '00000000-0000-4000-8000-0000000000ff',
    p_key: 'e2e_key_x',
    p_value: 1,
  });
  expect(error).toBeNull();
  expect(data).toBeNull();
});

test('signed-out visitors cannot call it', async () => {
  const { error } = await anon.rpc('patch_booking_staff_meta', { p_booking_id: tb!.bookingId, p_key: 'e2e_anon', p_value: 1 });
  expect(error).not.toBeNull();
  expect('e2e_anon' in (await meta())).toBe(false);
});

test('dismissing the invoice reminder keeps the checklist keys', async ({ page }) => {
  const res = await page.request.post(`/api/staff/bookings/${tb!.bookingId}/dismiss-invoice-reminder`);
  expect(res.status()).toBe(200);
  const after = await meta();
  expect(typeof after.invoice_reminder_dismissed_at).toBe('string');
  expect(after.e2e_key_1).toEqual({ n: 1 });
  const missing = await page.request.post('/api/staff/bookings/00000000-0000-4000-8000-0000000000ff/dismiss-invoice-reminder');
  expect(missing.status()).toBe(404);
});

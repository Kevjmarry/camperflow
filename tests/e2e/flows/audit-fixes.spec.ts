import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Bug-hunt fixes (2026-12-08):
// 1. Checklist set-up (service role inside) only runs for a booking of the caller's own company:
//    any other booking id is "not found". The own booking still works.
// 2. Guest feedback is saved and answered "ok"; the company e-mail is now awaited and goes
//    through the shared sender (dry-run on previews).

let db: SupabaseClient;
let tb: TestBooking | null = null;
const RUN = Date.now().toString(36);

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('checklist set-up refuses a booking outside the own company', async ({ page }) => {
  // A booking id this company does not have (another company's booking looks the same to the route).
  const res = await page.request.post('/api/staff/admin/provision-booking-checklists', {
    data: { bookingId: '00000000-0000-4000-8000-0000000000ff' },
  });
  expect(res.status()).toBe(404);
  expect((await page.request.post('/api/staff/admin/provision-booking-checklists', { data: {} })).status()).toBe(400);
});

test('checklist set-up still works for the own booking', async ({ page }) => {
  const res = await page.request.post('/api/staff/admin/provision-booking-checklists', {
    data: { bookingId: tb!.bookingId },
  });
  expect(res.status()).toBe(200);
});

test('guest feedback is saved and answered ok', async ({ page }) => {
  const { data, error } = await db.from('bookings').select('guest_access_token')
    .eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const token = data!.guest_access_token as string;
  const message = `E2E feedback ${RUN}`;

  const wrong = await page.request.post('/api/guest/feedback', {
    data: { code: tb!.bookingNumber, token: '00000000-0000-4000-8000-000000000000', message },
  });
  expect(wrong.status()).toBe(404);

  const res = await page.request.post('/api/guest/feedback', { data: { code: tb!.bookingNumber, token, message } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });

  const saved = await db.from('guest_feedback').select('message, company_id')
    .eq('booking_code', tb!.bookingNumber).eq('company_id', DEMO_COMPANY_ID);
  expect(saved.error).toBeNull();
  expect(saved.data?.map((r) => r.message)).toContain(message);
});

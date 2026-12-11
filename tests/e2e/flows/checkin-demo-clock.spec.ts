import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, requireEnv } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 155: online check-in locks once the return has passed on the COMPANY's clock
// (get_company_now: the frozen demo date in the demo, real time elsewhere). Two throwaway E2E
// bookings around the demo company's "today"; deleted afterwards.

const DAY = 86_400_000;

let db: SupabaseClient;
let anon: SupabaseClient;
const made: TestBooking[] = [];

const renter = {
  renter_type: 'individual', full_name: 'E2E Clock Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456',
  street: 'Testova 1', postal_code: '81101', city: 'Bratislava', country: 'Slovakia', phone: '+421900000000', email: 'e2e-clock@example.com',
};

async function booking(pickupOffsetDays: number, returnOffsetDays: number, now: number) {
  const tb = await createTestBooking(db, { pickupAt: new Date(now + pickupOffsetDays * DAY), returnAt: new Date(now + returnOffsetDays * DAY) });
  made.push(tb);
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  return { code: tb.bookingNumber, token: data!.guest_access_token as string };
}

test.describe.configure({ mode: 'serial' });

let companyNow = 0;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  companyNow = new Date(data as string).getTime();
});

test.afterAll(async () => {
  for (const tb of made) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('a booking returning after the company "today" can be checked in', async () => {
  // In the frozen demo this return is in the real past: before 155 it was locked.
  const b = await booking(60, 62, companyNow);
  const view = await anon.rpc('guest_get_checkin', { p_code: b.code, p_token: b.token });
  expect(view.error).toBeNull();
  expect(view.data).toMatchObject({ locked: false });
  const save = await anon.rpc('guest_save_checkin', { p_code: b.code, p_token: b.token, p_renter: renter, p_drivers: [] });
  expect(save.error).toBeNull();
  expect(save.data).toMatchObject({ ok: true });
});

test('a booking that returned before the company "today" stays locked', async () => {
  const b = await booking(-200, -198, companyNow);
  const view = await anon.rpc('guest_get_checkin', { p_code: b.code, p_token: b.token });
  expect(view.error).toBeNull();
  expect(view.data).toMatchObject({ locked: true });
  const save = await anon.rpc('guest_save_checkin', { p_code: b.code, p_token: b.token, p_renter: renter, p_drivers: [] });
  expect(save.data).toEqual({ ok: false, error: 'locked' });
});

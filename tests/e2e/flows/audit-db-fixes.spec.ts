import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Full-app audit (Kevin 2026-12-27), database fixes in migration 230:
// - a booking can't hold a van of another company (the id below exists in no demo company);
// - guests read the company's address and phones only with their booking's secret token;
// - guest trip info names the van, so guest pages need no anonymous read of vans;
// - the deposit shown to a guest is 0 on a special arrangement, as staff see it;
// - online check-in is locked once the trip started, and says why.
// Throwaway E2E- booking in the demo company, deleted after.

test.describe.configure({ mode: 'serial' });

const NOT_OURS = '33333333-3333-4333-8333-333333333333';
const WRONG_TOKEN = '44444444-4444-4444-8444-444444444444';

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking | null = null;
let token = '';
let vehicleName: string | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db);
  const { data, error } = await db
    .from('bookings')
    .select('guest_access_token, vehicle_id')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error || !data?.guest_access_token) throw new Error(`No guest token on the test booking: ${error?.message ?? ''}`);
  token = data.guest_access_token as string;
  if (data.vehicle_id) {
    const { data: v } = await db.from('vehicles').select('name').eq('id', data.vehicle_id).eq('company_id', DEMO_COMPANY_ID).single();
    vehicleName = (v?.name as string) ?? null;
  }
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('bookings: a van that is not the company\'s own is refused', async () => {
  const { error } = await db
    .from('bookings')
    .update({ vehicle_id: NOT_OURS })
    .eq('id', tb!.bookingId)
    .eq('company_id', DEMO_COMPANY_ID);
  expect(error?.message ?? '').toContain('vehicle_other_company');
});

test('guest contacts: address and phones only with the booking\'s token', async () => {
  const ok = await anon.rpc('get_guest_company_contacts', { p_code: tb!.bookingNumber, p_token: token });
  expect(ok.error).toBeNull();
  expect(ok.data).not.toBeNull();
  expect(Object.keys(ok.data as object)).toEqual(expect.arrayContaining(['address', 'contact_phone', 'emergency_accident_phone_primary']));
  const bad = await anon.rpc('get_guest_company_contacts', { p_code: tb!.bookingNumber, p_token: WRONG_TOKEN });
  expect(bad.error).toBeNull();
  expect(bad.data).toBeNull();
});

test('guest trip info names the booking\'s van', async () => {
  const { data, error } = await anon.rpc('get_guest_trip_info', { p_code: tb!.bookingNumber, p_token: token });
  expect(error).toBeNull();
  expect(data).toHaveProperty('vehicle_name');
  expect((data as { vehicle_name: string | null }).vehicle_name).toBe(vehicleName);
});

test('guest payments: no deposit shown on a special arrangement', async () => {
  const upd = await db
    .from('bookings')
    .update({ free_stay: true, free_stay_deposit: false })
    .eq('id', tb!.bookingId)
    .eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).toBeNull();
  const { data, error } = await anon.rpc('get_guest_payments', { p_code: tb!.bookingNumber, p_token: token });
  expect(error).toBeNull();
  const deposit = (data as { deposit: { amount: number } | null } | null)?.deposit;
  // No deposit at all (company takes none) or an amount of 0: either way the guest owes nothing.
  if (deposit) expect(Number(deposit.amount)).toBe(0);
});

test('online check-in: locked once the trip started, with the reason', async () => {
  const upd = await db.from('bookings').update({ status: 'on_rent' }).eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).toBeNull();
  const { data, error } = await anon.rpc('guest_get_checkin', { p_code: tb!.bookingNumber, p_token: token });
  expect(error).toBeNull();
  const c = data as { locked: boolean; lock_reason: string | null };
  expect(c.locked).toBe(true);
  expect(c.lock_reason).toBe('started');
});

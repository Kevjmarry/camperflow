import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';

// Security audit 2026-12-06, part 2 (migration 136):
// - the redacted booking list (cleaners / mechanics) finds staff by their login and returns only
//   their own company's bookings; visitors without a login can't call it
// - the user_metadata helpers can't be called, and staff can't insert or delete company settings
// Read-only for the demo company: the only writes tried are expected to be refused, and they
// target a made-up id or the other demo company.

const OTHER_COMPANY_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;

let db: SupabaseClient;
let anon: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test('redacted booking list: own company only, found by login', async () => {
  const { data, error } = await db.rpc('list_staff_bookings_redacted');
  expect(error, error?.message).toBeNull();
  const rows = (data ?? []) as { id: string; company_id: string }[];
  expect(rows.length, 'the demo company has bookings').toBeGreaterThan(0);
  expect(rows.every((r) => r.company_id === DEMO_COMPANY_ID)).toBe(true);

  const one = await db.rpc('get_staff_booking_redacted', { p_booking_id: rows[0].id });
  expect(one.error, one.error?.message).toBeNull();
  expect((one.data ?? []).length).toBe(1);
});

test('visitors without a login cannot call the redacted booking functions', async () => {
  const list = await anon.rpc('list_staff_bookings_redacted');
  expect(list.error).not.toBeNull();
  const one = await anon.rpc('get_staff_booking_redacted', { p_booking_id: crypto.randomUUID() });
  expect(one.error).not.toBeNull();
});

test('the user_metadata helpers are not callable', async () => {
  for (const fn of ['get_user_company_id', 'is_staff_user']) {
    expect((await anon.rpc(fn)).error, `anon ${fn}`).not.toBeNull();
    expect((await db.rpc(fn)).error, `staff ${fn}`).not.toBeNull();
  }
});

test('staff cannot insert or delete company settings rows', async () => {
  const ins = await db.from('company_settings').insert({ id: crypto.randomUUID(), name: 'E2E should be refused' }).select('id');
  expect(ins.error, 'insert must be refused').not.toBeNull();

  const del = await db.from('company_settings').delete().eq('id', OTHER_COMPANY_ID).select('id');
  expect(del.data ?? []).toHaveLength(0);
});

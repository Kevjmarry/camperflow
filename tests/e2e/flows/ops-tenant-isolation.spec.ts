import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 083: ops_bookings must respect tenant isolation.
//   - a logged-out (anon) request reads nothing;
//   - the demo staff user sees only demo-company rows, including their own test booking;
//   - the Operations page still loads.
// Reads only; the only write is the usual throwaway demo-company test booking.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test('anon cannot read ops_bookings', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await anon.from('ops_bookings').select('id').limit(1);
  // After 083 PostgREST refuses (permission denied). Never any rows.
  expect(data ?? []).toHaveLength(0);
  expect(error, 'anon SELECT on ops_bookings should be refused').not.toBeNull();
});

test('demo staff sees only demo-company rows', async () => {
  // Deliberately NOT filtered by company_id: RLS alone must scope the view.
  const { data, error } = await db.from('ops_bookings').select('company_id').limit(1000);
  expect(error).toBeNull();
  const foreign = (data ?? []).filter((r) => r.company_id !== DEMO_COMPANY_ID);
  expect(foreign, 'rows from other companies leaked through ops_bookings').toHaveLength(0);
});

test('demo staff still sees their own booking in ops_bookings', async () => {
  const { data, error } = await db
    .from('ops_bookings')
    .select('id, booking_number')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .maybeSingle();
  expect(error).toBeNull();
  expect(data?.booking_number).toBe(tb.bookingNumber);
});

// Migration 084: same rules for v_vehicle_open_issues.
test('anon cannot read v_vehicle_open_issues', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await anon.from('v_vehicle_open_issues').select('id').limit(1);
  expect(data ?? []).toHaveLength(0);
  expect(error, 'anon SELECT on v_vehicle_open_issues should be refused').not.toBeNull();
});

test('demo staff sees only demo-company vehicle issues', async () => {
  // Deliberately NOT filtered by company_id: RLS alone must scope the view.
  const { data, error } = await db.from('v_vehicle_open_issues').select('company_id').limit(1000);
  expect(error).toBeNull();
  const foreign = (data ?? []).filter((r) => r.company_id !== DEMO_COMPANY_ID);
  expect(foreign, 'rows from other companies leaked through v_vehicle_open_issues').toHaveLength(0);
});

test('Operations page still loads', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1, h2').first()).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/staff\/operations/);
});

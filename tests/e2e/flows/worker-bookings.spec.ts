import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Worker data limits, part 2 (migration 248, Kevin 2027-01-01):
// - the bookings and booking_requests tables are managers only; staff pages read staff_bookings()
//   and staff_ops_bookings();
// - staff without "Can do handovers" (now opt-in) get no guest name, phone, e-mail, prices or guest
//   links, and no renters / drivers (licence) rows;
// - handover staff put a booking on rent and close it with staff_booking_advance(), and save km /
//   extras with patch_booking_staff_meta() (checklist keys only): before, only managers could write bookings.
// Demo companies only; the throwaway booking is deleted and the tick put back.

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let manager = false;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: p } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  manager = p?.role === 'admin' || p?.can_manage === true;
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

async function worker() {
  const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error } = await staff.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  expect(error).toBeNull();
  const { data: mine } = await staff.from('staff_profiles').select('profile_id, company_id, can_handover').eq('auth_user_id', auth.user!.id).single();
  return { staff, mine: mine! };
}

const setTick = (profileId: string, on: boolean) =>
  db.from('staff_profiles').update({ can_handover: on }).eq('profile_id', profileId).eq('company_id', DEMO_COMPANY_ID);

test('managers read bookings as before, and through the staff functions with every column', async () => {
  test.skip(!manager, 'managers only');
  const direct = await db.from('bookings').select('id, customer_name').eq('company_id', DEMO_COMPANY_ID).not('customer_name', 'is', null).limit(1).single();
  expect(direct.error, JSON.stringify(direct.error)).toBeNull();
  const viaFn = await db.rpc('staff_bookings').select('id, customer_name').eq('id', direct.data!.id).single();
  expect(viaFn.error, JSON.stringify(viaFn.error)).toBeNull();
  expect(viaFn.data!.customer_name).toBe(direct.data!.customer_name);
  const ops = await db.from('ops_bookings').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
  const opsFn = await db.rpc('staff_ops_bookings', {}, { count: 'exact', head: true }).select('id');
  expect(opsFn.error, JSON.stringify(opsFn.error)).toBeNull();
  expect(opsFn.count).toBe(ops.count);
});

test('Team page: managers see what "Can do handovers" does and where to tick it', async ({ page }) => {
  test.skip(!manager, 'managers only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto('/en/staff/team');
  const notice = page.getByTestId('team-settings').getByTestId('team-handover-notice');
  await expect(notice).toBeVisible({ timeout: 60_000 });
  await expect(notice).toContainText('Can do handovers and returns');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

test('staff without "Can do handovers": no bookings table, no guest details, prices or licences', async () => {
  test.skip(!manager, 'the manager login sets the tick');
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { staff, mine } = await worker();
  test.skip(mine.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const was = mine.can_handover === true;
  try {
    expect((await setTick(mine.profile_id, false)).error).toBeNull();
    const table = await staff.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID).limit(5);
    expect(table.data ?? []).toHaveLength(0);
    const requests = await staff.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).limit(5);
    expect(requests.data ?? []).toHaveLength(0);
    const renters = await staff.from('booking_renters').select('booking_id').eq('company_id', DEMO_COMPANY_ID).limit(5);
    expect(renters.data ?? []).toHaveLength(0);

    const rows = await staff.rpc('staff_bookings').select('id, booking_number, pickup_at, customer_name, customer_phone, customer_email, agreed_price, guest_access_token, internal_notes').limit(20);
    expect(rows.error, JSON.stringify(rows.error)).toBeNull();
    const list = (rows.data ?? []) as Record<string, unknown>[];
    expect(list.length).toBeGreaterThan(0);
    for (const r of list) {
      expect(r.booking_number).toBeTruthy();
      expect(r.customer_name).toBeNull();
      expect(r.customer_phone).toBeNull();
      expect(r.customer_email).toBeNull();
      expect(r.agreed_price).toBeNull();
      expect(r.guest_access_token).toBeNull();
      expect(r.internal_notes).toBeNull();
    }
    const ops = await staff.rpc('staff_ops_bookings').select('id, customer_name, vehicle_name').limit(20);
    expect(ops.error, JSON.stringify(ops.error)).toBeNull();
    for (const r of (ops.data ?? []) as Record<string, unknown>[]) expect(r.customer_name).toBeNull();
    const reqFn = await staff.rpc('staff_booking_requests').select('id').limit(5);
    expect(reqFn.data ?? []).toHaveLength(0);

    // No handover rights: the booking's status stays with managers and handover staff.
    const { data: any1 } = await db.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID).eq('status', 'confirmed').limit(1).maybeSingle();
    if (any1) {
      const denied = await staff.rpc('staff_booking_advance', { p_booking_id: any1.id, p_to: 'on_rent' });
      expect(denied.error?.code).toBe('42501');
    }
  } finally {
    await setTick(mine.profile_id, was);
  }
});

test('handover staff see the guest, and put a booking on rent and close it', async () => {
  test.skip(!manager, 'the manager login makes the test booking and sets the tick');
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { staff, mine } = await worker();
  test.skip(mine.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const was = mine.can_handover === true;
  tb = await createTestBooking(db);
  try {
    expect((await setTick(mine.profile_id, true)).error).toBeNull();
    const { data: full } = await db.from('bookings').select('customer_name').eq('id', tb.bookingId).single();
    const seen = await staff.rpc('staff_bookings').select('id, customer_name').eq('id', tb.bookingId).single();
    expect(seen.error, JSON.stringify(seen.error)).toBeNull();
    expect(seen.data!.customer_name).toBe(full!.customer_name);
    const renters = await staff.from('booking_renters').select('booking_id').eq('company_id', DEMO_COMPANY_ID).limit(1);
    expect(renters.error).toBeNull();

    // Checklist keys only: km saves, a price key is refused (no row changed, nothing returned).
    const meta = await staff.rpc('patch_booking_staff_meta', { p_booking_id: tb.bookingId, p_key: 'handover_vehicle_data', p_value: { km: 12345 } });
    expect(meta.error, JSON.stringify(meta.error)).toBeNull();
    expect(((meta.data as Record<string, unknown> | null)?.handover_vehicle_data as { km?: number } | undefined)?.km).toBe(12345);
    const price = await staff.rpc('patch_booking_staff_meta_keys', { p_booking_id: tb.bookingId, p_patch: { booking_request: { final_price: 1 } } });
    expect(price.data ?? null).toBeNull();
    const { data: after } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).single();
    expect((after!.staff_metadata as Record<string, unknown> | null)?.booking_request).toBeUndefined();

    const onRent = await staff.rpc('staff_booking_advance', { p_booking_id: tb.bookingId, p_to: 'on_rent' });
    expect(onRent.error, JSON.stringify(onRent.error)).toBeNull();
    expect(onRent.data).toBe('on_rent');
    const again = await staff.rpc('staff_booking_advance', { p_booking_id: tb.bookingId, p_to: 'on_rent' });
    expect(again.data).toBe('on_rent'); // already there: no change, no error
    const closed = await staff.rpc('staff_booking_advance', { p_booking_id: tb.bookingId, p_to: 'completed' });
    expect(closed.error, JSON.stringify(closed.error)).toBeNull();
    expect(closed.data).toBe('completed');
    const bad = await staff.rpc('staff_booking_advance', { p_booking_id: tb.bookingId, p_to: 'cancelled' });
    expect(bad.error?.code).toBe('22023');
  } finally {
    await setTick(mine.profile_id, was);
  }
});

test('worker pages still work: Operations, checklists list and a handover checklist', async ({ browser, baseURL, page: own }) => {
  test.skip(!manager, 'the manager login makes the test booking');
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { mine } = await worker();
  test.skip(mine.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const was = mine.can_handover === true;
  const booking = await createTestBooking(db);
  const { ctx, page } = await nonManagerPage(browser, baseURL!, own.viewportSize());
  try {
    expect((await setTick(mine.profile_id, true)).error).toBeNull();
    await page.goto('/en/staff/operations');
    await expect(page.getByTestId('ops-today')).toBeVisible({ timeout: 60_000 });
    await page.goto('/en/staff/checklists');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
    await page.goto(`/en/staff/checklists/${booking.handoverId}`);
    await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
    const res = await page.request.get('/api/staff/offline-checklists');
    expect(res.status()).toBe(200);
  } finally {
    await setTick(mine.profile_id, was);
    await ctx.close();
    await db.from('bookings').delete().eq('id', booking.bookingId).eq('company_id', DEMO_COMPANY_ID);
  }
});

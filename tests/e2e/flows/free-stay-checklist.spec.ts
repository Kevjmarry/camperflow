import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { noDepositNeeded } from '../../../lib/checklists/freeStayDeposit';

// Free stay without a deposit (migration 179, Kevin 2026-12-14): the handover and return checklists
// show "No deposit" instead of the deposit step, and don't require it. With "Ask for the deposit
// anyway" on, the deposit step is back. One throwaway E2E booking in the demo company, deleted after.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking | null = null;
let manager = false;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  if (!manager) return;
  tb = await createTestBooking(db);
  const u = await db.from('bookings').update({ free_stay: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('the rule: only a free stay without "ask for the deposit" skips the deposit', () => {
  expect(noDepositNeeded({ free_stay: true, free_stay_deposit: false })).toBe(true);
  expect(noDepositNeeded({ free_stay: true, free_stay_deposit: true })).toBe(false);
  expect(noDepositNeeded({ free_stay: false, free_stay_deposit: false })).toBe(false);
  expect(noDepositNeeded(null)).toBe(false);
});

test('handover and return show "No deposit" for a free stay; asking for the deposit brings the step back', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.handoverId}`);
  await expect(page.getByTestId('handover-no-deposit')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Office confirmations', { exact: true })).toBeVisible();

  await page.goto(`/${LOCALE}/staff/checklists/${tb!.returnId}`);
  await expect(page.getByTestId('return-no-deposit')).toBeVisible({ timeout: 60_000 });

  const u = await db.from('bookings').update({ free_stay_deposit: true }).eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.handoverId}`);
  await expect(page.getByText('Office confirmations', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('handover-no-deposit')).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.returnId}`);
  await expect(page.getByText('Deposit status', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('return-no-deposit')).toHaveCount(0);
});

// Migration 180, needs the non-manager demo login (Alpine Demo B only): a non-manager can't create
// a free stay for a client who isn't friends & family (the database may also refuse the insert).
test('a non-manager cannot create a free stay', async () => {
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  test.skip(!email || !password, 'no non-manager e2e login configured');
  test.skip(!manager, 'the e2e login is not a manager');
  const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error } = await staff.auth.signInWithPassword({ email: email!, password: password! });
  expect(error).toBeNull();
  const { data: p } = await staff.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', auth.user!.id).single();
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);
  test.skip(p!.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');

  const stamp = Date.now();
  const pickup = new Date(Date.UTC(2093, 0, 1) + (stamp % 300) * 86_400_000);
  const { data, error: insErr } = await staff.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}fs${stamp}`, status: 'draft',
    pickup_at: pickup.toISOString(), return_at: new Date(pickup.getTime() + 2 * 86_400_000).toISOString(),
    customer_name: 'E2E free stay', customer_phone: '', free_stay: true,
  }).select('id, free_stay').maybeSingle();
  if (data?.id) {
    await db.from('bookings').delete().eq('id', data.id).eq('company_id', DEMO_COMPANY_ID);
    expect(data.free_stay).toBe(false);
  } else {
    expect(insErr).not.toBeNull(); // staff can't create bookings here at all
  }
  await staff.auth.signOut();
});

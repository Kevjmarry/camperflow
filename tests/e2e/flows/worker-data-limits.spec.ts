import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';

// Worker data limits, part 1 (migration 247, Kevin 2027-01-01):
// - guest contacts (customers) and payments (booking_payments) are managers only;
// - a handover checklist asks booking_deposit_paid() (yes/no) instead of reading payments;
// - only managers delete van problems and checklists; workers still read, add and change them;
// - /api/staff/ops-snapshot follows the Operations page: no invoice reminders and no guest
//   names or phones for cleaners and mechanics.
// Demo companies only; the one problem row the test adds is removed again.

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let manager = false;
const TITLE = 'e2e 247 delete check';

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: p } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  manager = p?.role === 'admin' || p?.can_manage === true;
  // A run stopped halfway may have left the test problem behind.
  if (manager) await db.from('vehicle_issues').delete().eq('company_id', DEMO_COMPANY_ID).eq('title', TITLE);
});

// One sign-in per run for the worker login (each sign-in costs disk IO on the hosted project).
let worker: Promise<{ staff: SupabaseClient; mine: { profile_id: string; company_id: string } }> | null = null;
function workerClient() {
  worker ??= signInWorker();
  return worker;
}
async function signInWorker() {
  const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error } = await staff.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  expect(error).toBeNull();
  const { data: mine } = await staff.from('staff_profiles').select('profile_id, company_id').eq('auth_user_id', auth.user!.id).single();
  return { staff, mine: mine! };
}

test('managers still read guest contacts, payments and checklists', async () => {
  test.skip(!manager, 'managers only');
  // Demo B starts each run with no bookings or guests, so this checks access, not counts.
  const customers = await db.from('customers').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
  expect(customers.error, JSON.stringify(customers.error)).toBeNull();
  const payments = await db.from('booking_payments').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  expect(payments.error, JSON.stringify(payments.error)).toBeNull();
  const checklists = await db.from('checklist_instances').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
  expect(checklists.error, JSON.stringify(checklists.error)).toBeNull();
});

test('workers see no guest contacts or payments, but still see checklists and problems', async () => {
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { staff, mine } = await workerClient();
  test.skip(mine.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');

  const customers = await staff.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).limit(5);
  expect(customers.error).toBeNull();
  expect(customers.data ?? []).toHaveLength(0);
  const payments = await staff.from('booking_payments').select('id').eq('company_id', DEMO_COMPANY_ID).limit(5);
  expect(payments.data ?? []).toHaveLength(0);

  // The handover deposit check still answers (yes or no) without opening payments.
  const { data: booking } = await db.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1).maybeSingle();
  if (booking) {
    const paid = await staff.rpc('booking_deposit_paid', { p_booking_id: booking.id });
    expect(paid.error, JSON.stringify(paid.error)).toBeNull();
    expect(typeof paid.data).toBe('boolean');
  }

  // Workers see the same checklists as managers (read stays company-wide).
  const checklists = await staff.from('checklist_instances').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
  expect(checklists.error).toBeNull();
  if (manager) {
    const all = await db.from('checklist_instances').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
    expect(checklists.count).toBe(all.count);
  }
  const issues = await staff.from('vehicle_issues').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  expect(issues.error).toBeNull();
});

test('only managers delete van problems', async () => {
  test.skip(!manager, 'the manager login adds and removes the test problem');
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { staff, mine } = await workerClient();
  test.skip(mine.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const { data: van } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1).single();
  const ins = await db.from('vehicle_issues').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: van!.id, title: TITLE, resolved: false, severity: 'low', blocking: false,
  }).select('id').single();
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  const id = ins.data!.id as string;
  try {
    const tried = await staff.from('vehicle_issues').delete().eq('id', id).select('id');
    expect(tried.data ?? []).toHaveLength(0);
    const still = await db.from('vehicle_issues').select('id').eq('id', id).maybeSingle();
    expect(still.data?.id).toBe(id);
  } finally {
    const gone = await db.from('vehicle_issues').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID).select('id');
    expect(gone.data ?? []).toHaveLength(1);
  }
});

test('ops snapshot: no invoice reminders or guest names for workers', async ({ browser, baseURL, page: own }) => {
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { mine } = await workerClient();
  test.skip(mine.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const { ctx, page } = await nonManagerPage(browser, baseURL!, own.viewportSize());
  try {
    const res = await page.request.get('/api/staff/ops-snapshot');
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.invoiceReminders).toEqual([]);
    const names: string[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
          if (/^(customer|guest)(Name|Phone|Email)$/.test(k) && typeof x === 'string' && x) names.push(k);
          else walk(x);
        }
      }
    };
    walk(body);
    expect(names, 'guest details reached a worker').toHaveLength(0);
  } finally {
    await ctx.close();
  }
});

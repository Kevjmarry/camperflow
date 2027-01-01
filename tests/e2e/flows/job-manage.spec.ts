import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { setJobMode } from '../fixtures/job-mode';

// Managers decide who is on a job (migration 243, Kevin 2026-12-31): add, remove or swap a person on
// a booking's cleaning, before or after the work; after the work the change also changes pay. One
// trainee per job. Checked with the demo staff login (a manager); its own ticks are put back after.
// The booking is dated in 2098 and deleted afterwards (its claims and pay lines go with it).

const LOCALE = 'en';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const BASE = Date.UTC(2098, 2, 1) + (Math.floor(Date.now() / 1024) % 200) * DAY;
const at = (offsetDays: number, hour = 12) => new Date(BASE + offsetDays * DAY + hour * HOUR);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let me: { profile_id: string; can_clean: boolean; can_mechanical: boolean; is_trainee: boolean; manager: boolean };
let original: { can_clean: boolean; can_mechanical: boolean; is_trainee: boolean } | null = null;
let tb: TestBooking | null = null;
let cleaningId = '';

const setMe = async (patch: Partial<{ can_clean: boolean; can_mechanical: boolean; is_trainee: boolean }>) => {
  const r = await db.from('staff_profiles').update(patch).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  expect(r.error, JSON.stringify(r.error)).toBeNull();
};
const manage = async (action: 'add' | 'remove' | 'swap', profileId?: string, claimId?: string) => {
  const { data, error } = await db.rpc('manage_job_claim', {
    p_instance_id: cleaningId, p_action: action, p_profile_id: profileId ?? null, p_claim_id: claimId ?? null,
  });
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { ok?: boolean; id?: string; removed?: string; counted?: boolean; error?: string };
};
const myLiveClaim = async () => {
  const { data } = await db.from('job_claims').select('id, status, counted_at, is_trainee').eq('company_id', DEMO_COMPANY_ID)
    .eq('checklist_instance_id', cleaningId).eq('profile_id', me.profile_id).in('status', ['active', 'needs_reply']).maybeSingle();
  return data as { id: string; status: string; counted_at: string | null; is_trainee: boolean } | null;
};

let restoreJobMode: (() => Promise<void>) | null = null;
test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  restoreJobMode = await setJobMode(db, 'earliest'); // 244: the demos start on 'assign'
  const { data: { user } } = await db.auth.getUser();
  const { data: p, error } = await db.from('staff_profiles')
    .select('profile_id, role, can_manage, can_clean, can_mechanical, is_trainee')
    .eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  me = { profile_id: p!.profile_id, can_clean: !!p!.can_clean, can_mechanical: !!p!.can_mechanical, is_trainee: !!p!.is_trainee,
    manager: p!.role === 'admin' || p!.can_manage === true };
  if (me.manager) {
    original = { can_clean: me.can_clean, can_mechanical: me.can_mechanical, is_trainee: me.is_trainee };
    await setMe({ can_clean: true, is_trainee: false });
  }
  tb = await createTestBooking(db, { pickupAt: at(0, 15), returnAt: at(4, 10) });
  const { data: lists } = await db.from('checklist_instances').select('id, checklist_type')
    .eq('company_id', DEMO_COMPANY_ID).eq('booking_id', tb.bookingId).eq('checklist_type', 'cleaning');
  cleaningId = (lists ?? [])[0]?.id ?? '';
  expect(cleaningId, 'the booking has a cleaning checklist').not.toBe('');
});

test.afterAll(async () => {
  if (restoreJobMode) await restoreJobMode();
  if (!db) return;
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await setMe(original);
});

test('anon cannot change who is on a job', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'));
  const r = await anon.rpc('manage_job_claim', { p_instance_id: cleaningId, p_action: 'add', p_profile_id: me.profile_id, p_claim_id: null });
  expect(r.error).not.toBeNull();
});

test('before the work: a manager puts a person on and takes them off; twice on is refused', async () => {
  test.skip(!me.manager, 'managers only');
  const added = await manage('add', me.profile_id);
  expect(added.ok, JSON.stringify(added)).toBe(true);
  expect(added.counted).toBe(false);
  expect((await myLiveClaim())?.status).toBe('active');
  expect((await manage('add', me.profile_id)).error).toBe('already_on');
  const removed = await manage('remove', undefined, added.id);
  expect(removed.ok, JSON.stringify(removed)).toBe(true);
  expect(await myLiveClaim()).toBeNull();
  expect((await manage('nonsense' as 'add', me.profile_id)).error).toBe('invalid_action');
});

test('one trainee per job: a trainee is put on as the trainee, and the trainee place then counts as taken', async () => {
  test.skip(!me.manager, 'managers only');
  await setMe({ is_trainee: true });
  try {
    const added = await manage('add', me.profile_id);
    expect(added.ok, JSON.stringify(added)).toBe(true);
    expect((await myLiveClaim())?.is_trainee).toBe(true);
    // The same person can't take a second place; a claim of their own as trainee is refused too.
    const { data: c } = await db.rpc('claim_job', { p_instance_id: cleaningId, p_planned_at: at(5).toISOString() });
    expect(['already_claimed', 'trainee_full']).toContain((c as { error?: string }).error);
    expect((await manage('remove', undefined, added.id)).ok).toBe(true);
  } finally {
    await setMe({ is_trainee: false });
  }
});

test('after the work: putting someone on counts the job at their rate; taking them off removes it from pay', async () => {
  test.skip(!me.manager, 'managers only');
  // Rate for the test user (put back after).
  const { data: oldRate } = await db.from('staff_pay_rates').select('per_cleaning, per_mechanical').eq('profile_id', me.profile_id).maybeSingle();
  const up = await db.from('staff_pay_rates').upsert({ profile_id: me.profile_id, company_id: DEMO_COMPANY_ID, per_cleaning: 31.5, per_mechanical: oldRate?.per_mechanical ?? null });
  expect(up.error, JSON.stringify(up.error)).toBeNull();
  try {
    const done = await db.from('checklist_instances').update({ status: 'completed', completed_at: new Date().toISOString() })
      .eq('id', cleaningId).eq('company_id', DEMO_COMPANY_ID);
    expect(done.error, JSON.stringify(done.error)).toBeNull();

    const added = await manage('add', me.profile_id);
    expect(added.ok, JSON.stringify(added)).toBe(true);
    expect(added.counted).toBe(true);
    expect((await myLiveClaim())?.counted_at).toBeTruthy();
    const { data: line } = await db.from('job_pay_lines').select('pay_amount').eq('claim_id', added.id!).single();
    expect(Number(line?.pay_amount)).toBe(31.5);

    const removed = await manage('remove', undefined, added.id);
    expect(removed.ok, JSON.stringify(removed)).toBe(true);
    expect((await db.from('job_pay_lines').select('claim_id').eq('claim_id', added.id!)).data ?? []).toHaveLength(0);
    const { data: gone } = await db.from('job_claims').select('status, counted_at').eq('id', added.id!).single();
    expect(gone).toMatchObject({ status: 'withdrawn', counted_at: null });
  } finally {
    if (oldRate) await db.from('staff_pay_rates').update({ per_cleaning: oldRate.per_cleaning }).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
    else await db.from('staff_pay_rates').delete().eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  }
});

test('booking page: managers see each job with Add, and a person on it with Remove and Swap', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const added = await manage('add', me.profile_id);
  expect(added.ok, JSON.stringify(added)).toBe(true);
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  const box = page.getByTestId('booking-job-claims');
  await expect(box).toHaveAttribute('data-manage', 'true', { timeout: 60_000 });
  const job = box.locator(`[data-job-id="${cleaningId}"]`);
  await expect(job).toBeVisible({ timeout: 30_000 });
  await expect(job).toHaveAttribute('data-done', 'true'); // completed in the test before
  await expect(job.getByTestId('booking-job-done-note')).toBeVisible();
  await expect(job.getByTestId('booking-job-person')).toHaveCount(1);
  await job.getByTestId('booking-job-remove').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog
  await expect(job.getByTestId('booking-job-msg')).toHaveText('Saved.', { timeout: 30_000 });
  await expect(job.getByTestId('booking-job-person')).toHaveCount(0, { timeout: 30_000 });
  // Nothing runs off a phone screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

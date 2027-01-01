import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { setJobMode } from '../fixtures/job-mode';
import { zonedInput } from '../../../lib/time/zonedInput';

// How jobs are given out (migration 244, Kevin 2027-01-01): a company setting. 'assign' (the default):
// managers give each job to a person with a time window and staff can't claim; 'first_come': staff
// claim, no earlier-time bumping; 'earliest': 239's rules. In every mode a manager can assign, and a
// person a manager put on is never bumped by an earlier time. Checked with the demo staff login (a
// manager); its own flags are put back after. The booking is dated in 2098 and deleted afterwards.

const LOCALE = 'en';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const BASE = Date.UTC(2098, 5, 1) + (Math.floor(Date.now() / 1024) % 200) * DAY;
const at = (offsetDays: number, hour = 12) => new Date(BASE + offsetDays * DAY + hour * HOUR);

test.describe.configure({ mode: 'serial' });

type Claim = { id: string; status: string; planned_at: string; window_end: string | null; assigned: boolean; replaced_by: string | null };

let db: SupabaseClient;
let me: { profile_id: string; can_clean: boolean; is_trainee: boolean; manager: boolean };
let original: { can_clean: boolean; is_trainee: boolean } | null = null;
let other: string | null = null; // another active cleaner of the demo company, if there is one
let tz = 'UTC';
let tb: TestBooking | null = null;
let cleaningId = '';
let restoreJobMode: (() => Promise<void>) | null = null;

const setMe = async (patch: Partial<{ can_clean: boolean; is_trainee: boolean }>) => {
  const r = await db.from('staff_profiles').update(patch).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  expect(r.error, JSON.stringify(r.error)).toBeNull();
};
const assign = async (profileId: string, start: Date, end: Date, claimId?: string) => {
  const { data, error } = await db.rpc('assign_job', {
    p_instance_id: cleaningId, p_profile_id: profileId, p_start: start.toISOString(), p_end: end.toISOString(), p_claim_id: claimId ?? null,
  });
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { ok?: boolean; id?: string; error?: string };
};
const claim = async (when: Date) => {
  const { data, error } = await db.rpc('claim_job', { p_instance_id: cleaningId, p_planned_at: when.toISOString() });
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { id?: string; error?: string; job_time?: string };
};
const claimRow = async (id: string) => {
  const { data } = await db.from('job_claims').select('id, status, planned_at, window_end, assigned, replaced_by').eq('id', id).single();
  return data as Claim;
};
// Everyone off the job between tests.
const clearJob = async () => {
  const { data } = await db.from('job_claims').select('id').eq('company_id', DEMO_COMPANY_ID)
    .eq('checklist_instance_id', cleaningId).in('status', ['active', 'needs_reply']);
  for (const c of data ?? []) {
    await db.rpc('manage_job_claim', { p_instance_id: cleaningId, p_action: 'remove', p_profile_id: null, p_claim_id: c.id });
  }
};

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  restoreJobMode = await setJobMode(db, 'assign');
  const { data: { user } } = await db.auth.getUser();
  const { data: p, error } = await db.from('staff_profiles')
    .select('profile_id, role, can_manage, can_clean, is_trainee')
    .eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  me = { profile_id: p!.profile_id, can_clean: !!p!.can_clean, is_trainee: !!p!.is_trainee, manager: p!.role === 'admin' || p!.can_manage === true };
  if (me.manager) {
    original = { can_clean: me.can_clean, is_trainee: me.is_trainee };
    await setMe({ can_clean: true, is_trainee: false });
  }
  const { data: others } = await db.from('staff_profiles').select('profile_id')
    .eq('company_id', DEMO_COMPANY_ID).eq('active', true).eq('can_clean', true).eq('is_trainee', false)
    .neq('profile_id', me.profile_id).limit(1);
  other = (others?.[0]?.profile_id as string | undefined) ?? null;
  const { data: cs } = await db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).single();
  tz = (cs as { company_timezone: string | null } | null)?.company_timezone || 'UTC';
  tb = await createTestBooking(db, { pickupAt: at(0, 15), returnAt: at(4, 10) });
  const { data: lists } = await db.from('checklist_instances').select('id')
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

test('anon cannot assign a job', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'));
  const r = await anon.rpc('assign_job', { p_instance_id: cleaningId, p_profile_id: me.profile_id, p_start: at(4, 12).toISOString(), p_end: at(4, 15).toISOString(), p_claim_id: null });
  expect(r.error).not.toBeNull();
});

test('manager assigns: staff cannot claim; a manager gives the job with a time window and can change it', async () => {
  test.skip(!me.manager, 'managers only');
  await setJobMode(db, 'assign');
  expect((await claim(at(4, 12))).error).toBe('manager_assigns');

  expect((await assign(me.profile_id, at(4, 15), at(4, 12))).error).toBe('bad_window');
  const a = await assign(me.profile_id, at(4, 12), at(4, 15));
  expect(a.ok, JSON.stringify(a)).toBe(true);
  let row = await claimRow(a.id!);
  expect(row).toMatchObject({ status: 'active', assigned: true });
  expect(Date.parse(row.planned_at)).toBe(at(4, 12).getTime());
  expect(Date.parse(row.window_end!)).toBe(at(4, 15).getTime());

  // Same person again is refused; the window of their claim can be changed.
  expect((await assign(me.profile_id, at(4, 12), at(4, 15))).error).toBe('already_on');
  const moved = await assign(me.profile_id, at(4, 13), at(4, 16), a.id);
  expect(moved.ok, JSON.stringify(moved)).toBe(true);
  row = await claimRow(a.id!);
  expect(Date.parse(row.planned_at)).toBe(at(4, 13).getTime());
  expect(Date.parse(row.window_end!)).toBe(at(4, 16).getTime());
  await clearJob();
});

test('earlier time wins: a person a manager assigned is not bumped by an earlier claim', async () => {
  test.skip(!me.manager, 'managers only');
  test.skip(!other, 'the demo company needs a second cleaner');
  await setJobMode(db, 'earliest');
  const a = await assign(other!, at(4, 14), at(4, 17));
  expect(a.ok, JSON.stringify(a)).toBe(true);
  const c = await claim(at(4, 11)); // earlier than the assigned time
  expect(c.id, JSON.stringify(c)).toBeTruthy();
  const kept = await claimRow(a.id!);
  expect(kept).toMatchObject({ status: 'active', assigned: true, replaced_by: null });
  expect(Date.parse(kept.planned_at)).toBe(at(4, 14).getTime()); // keeps its own window
  expect(Date.parse((await claimRow(c.id!)).planned_at)).toBe(at(4, 11).getTime());
  await clearJob();
});

test('first come: an earlier time bumps nobody; the new person joins at the planned time', async () => {
  test.skip(!me.manager, 'managers only');
  test.skip(!other, 'the demo company needs a second cleaner');
  await setJobMode(db, 'first_come');
  const a = await assign(other!, at(4, 14), at(4, 17));
  expect(a.ok, JSON.stringify(a)).toBe(true);
  // 11:00 is earlier than the 14:00 planned: in 'earliest' it would set the time (test above); here the
  // new person joins at the planned 14:00 and nobody is asked to move.
  const c = await claim(at(4, 11));
  expect(c.id, JSON.stringify(c)).toBeTruthy();
  expect(Date.parse((await claimRow(c.id!)).planned_at)).toBe(at(4, 14).getTime());
  expect(await claimRow(a.id!)).toMatchObject({ status: 'active', replaced_by: null });
  await clearJob();
});

test('Team page: a manager sees how jobs are given out and can change it', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  await setJobMode(db, 'assign');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  // Everyone's jobs are on My jobs -> Team; the setting is on the Team page (Cowork staff plan, 2027-01-01).
  await page.goto(`/${LOCALE}/staff/availability?tab=team`);
  await expect(page.getByTestId('jobs-open')).toContainText('Cleanings and repair checks', { timeout: 60_000 });
  await expect(page.getByTestId('jobs-mode')).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/team`);
  const mode = page.getByTestId('team-settings').getByTestId('jobs-mode');
  await expect(mode).toHaveAttribute('data-mode', 'assign', { timeout: 60_000 });
  await expect(async () => {
    await page.getByTestId('jobs-mode-select').selectOption('first_come');
    await expect(page.getByTestId('jobs-mode-msg')).toHaveText('Saved.', { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(mode).toHaveAttribute('data-mode', 'first_come');
  const { data } = await db.from('company_settings').select('job_mode').eq('id', DEMO_COMPANY_ID).single();
  expect((data as { job_mode: string }).job_mode).toBe('first_come');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await setJobMode(db, 'assign');
});

test('booking page: Add with a from/until time assigns that window and marks the person "set by manager"', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  const box = page.getByTestId('booking-job-claims');
  await expect(box).toHaveAttribute('data-manage', 'true', { timeout: 60_000 });
  const job = box.locator(`[data-job-id="${cleaningId}"]`);
  await expect(job).toBeVisible({ timeout: 30_000 });
  const from = zonedInput(at(4, 12).getTime(), tz);
  const to = zonedInput(at(4, 15).getTime(), tz);
  await expect(async () => {
    await job.getByTestId('booking-job-add-pick').selectOption(me.profile_id);
    await job.getByTestId('booking-job-add-from').fill(from);
    await job.getByTestId('booking-job-add-to').fill(to);
    await expect(job.getByTestId('booking-job-add-to')).toHaveValue(to, { timeout: 2_000 });
    await expect(job.getByTestId('booking-job-add')).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await job.getByTestId('booking-job-add').click();
  await page.getByTestId('confirm-ok').click();
  await expect(job.getByTestId('booking-job-msg')).toHaveText('Saved.', { timeout: 30_000 });
  await expect(job.getByTestId('booking-job-person')).toContainText('set by manager', { timeout: 30_000 });
  const { data: rows } = await db.from('job_claims').select('planned_at, window_end, assigned').eq('company_id', DEMO_COMPANY_ID)
    .eq('checklist_instance_id', cleaningId).eq('profile_id', me.profile_id).eq('status', 'active');
  expect(rows).toHaveLength(1);
  expect(Date.parse(rows![0].window_end as string)).toBe(at(4, 15).getTime());
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await clearJob();
});

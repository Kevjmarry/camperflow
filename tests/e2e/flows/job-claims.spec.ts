import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { setJobMode } from '../fixtures/job-mode';
import { zonedInput, zonedInputToIso } from '../../../lib/time/zonedInput';

// My jobs (migration 239, Kevin 2026-12-31): cleaners and mechanics claim a booking's cleaning or
// mechanical job with a time after the return and before the van's next handover. Checked with the
// demo staff login: the window, one live claim per person, dropping out, time off, the trainee path
// and the job-type ticks. The test user's own ticks are put back afterwards. Bookings are dated in
// 2096 and deleted afterwards (their claims go with them).

const LOCALE = 'en';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const BASE = Date.UTC(2096, 6, 1) + (Math.floor(Date.now() / 1024) % 200) * DAY;
const at = (offsetDays: number, hour = 12) => new Date(BASE + offsetDays * DAY + hour * HOUR);
const NOTE = `E2E-Jobs-${Date.now().toString(36)}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let me: { profile_id: string; can_clean: boolean; can_mechanical: boolean; is_trainee: boolean; manager: boolean };
let original: { can_clean: boolean; can_mechanical: boolean; is_trainee: boolean } | null = null;
let tb: TestBooking | null = null;
let nextId: string | null = null;
let cleaningId = '';
let mechanicalId: string | null = null;

const setMe = async (patch: Partial<{ can_clean: boolean; can_mechanical: boolean; is_trainee: boolean }>) => {
  const r = await db.from('staff_profiles').update(patch).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  expect(r.error, JSON.stringify(r.error)).toBeNull();
};
const claim = async (instance: string, when: Date) => {
  const { data, error } = await db.rpc('claim_job', { p_instance_id: instance, p_planned_at: when.toISOString() });
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { id?: string; error?: string; trainee?: boolean; job_time?: string };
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
    await setMe({ can_clean: true, can_mechanical: true, is_trainee: false });
  }

  tb = await createTestBooking(db, { pickupAt: at(0, 15), returnAt: at(4, 10) });
  // The same van's next booking: its pickup is the deadline.
  const { data: b } = await db.from('bookings').select('vehicle_id').eq('id', tb.bookingId).single();
  expect(b?.vehicle_id, 'a demo van is free in 2096').toBeTruthy();
  const { data: next, error: nextError } = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: b!.vehicle_id, booking_number: `E2E-JOBNEXT-${Date.now()}`, status: 'confirmed',
    pickup_at: at(7, 15).toISOString(), return_at: at(10, 10).toISOString(), customer_name: 'E2E Test Customer', customer_phone: '+000000000',
  }).select('id').single();
  expect(nextError, JSON.stringify(nextError)).toBeNull();
  nextId = next!.id;
  const { data: lists } = await db.from('checklist_instances').select('id, checklist_type')
    .eq('company_id', DEMO_COMPANY_ID).eq('booking_id', tb.bookingId).in('checklist_type', ['cleaning', 'mechanical']);
  cleaningId = (lists ?? []).find((l) => l.checklist_type === 'cleaning')?.id ?? '';
  mechanicalId = (lists ?? []).find((l) => l.checklist_type === 'mechanical')?.id ?? null;
  expect(cleaningId, 'the booking has a cleaning checklist').not.toBe('');
});

test.afterAll(async () => {
  if (restoreJobMode) await restoreJobMode();
  if (!db) return;
  await db.from('staff_unavailability').delete().eq('company_id', DEMO_COMPANY_ID).eq('note', NOTE);
  for (const id of [tb?.bookingId, nextId]) if (id) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  if (original) await setMe(original);
});

test('anon cannot claim or read the job board', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'));
  const c = await anon.rpc('claim_job', { p_instance_id: cleaningId, p_planned_at: at(5).toISOString() });
  expect(c.error).not.toBeNull();
  const b = await anon.rpc('list_job_board', { p_from: at(-1).toISOString(), p_to: at(20).toISOString() });
  expect(b.error).not.toBeNull();
  const r = await anon.from('job_claims').select('id').limit(1);
  expect(r.data ?? []).toEqual([]);
});

test('the window: after the return, before the next handover; one live claim per person', async () => {
  test.skip(!me.manager, 'the test user must be a manager to tick Cleaning for itself');
  expect((await claim(cleaningId, at(3))).error).toBe('outside_window'); // before the return
  expect((await claim(cleaningId, at(8))).error).toBe('outside_window'); // after the next pickup
  const ok = await claim(cleaningId, at(5, 9));
  expect(ok.id, JSON.stringify(ok)).toBeTruthy();
  expect(Date.parse(ok.job_time!)).toBe(at(5, 9).getTime());
  expect((await claim(cleaningId, at(5, 8))).error).toBe('already_claimed');

  const { data } = await db.rpc('list_job_board', { p_from: at(3).toISOString(), p_to: at(6).toISOString() });
  const board = data as { jobs: { instance_id: string; next_pickup_at: string | null; job_time: string | null; places: number; claims: { mine: boolean; status: string }[] }[] };
  const job = board.jobs.find((j) => j.instance_id === cleaningId)!;
  expect(job, 'the cleaning is on the board').toBeTruthy();
  expect(job.places).toBe(2);
  expect(Date.parse(job.next_pickup_at!)).toBe(at(7, 15).getTime());
  expect(job.claims.filter((c) => c.mine && c.status === 'active')).toHaveLength(1);
});

test('dropping out frees the place; a new claim sets the time again', async () => {
  test.skip(!me.manager, 'the test user must be a manager to tick Cleaning for itself');
  const { data: mine } = await db.from('job_claims').select('id').eq('company_id', DEMO_COMPANY_ID)
    .eq('checklist_instance_id', cleaningId).eq('profile_id', me.profile_id).eq('status', 'active').single();
  const w = await db.rpc('withdraw_job_claim', { p_claim_id: mine!.id });
  expect((w.data as { status?: string }).status).toBe('withdrawn');
  const again = await claim(cleaningId, at(4, 18));
  expect(again.id).toBeTruthy();
  expect(Date.parse(again.job_time!)).toBe(at(4, 18).getTime());
});

test('the booking page shows who does the cleaning', async ({ page }) => {
  test.skip(!me.manager, 'needs the claim from the tests above');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-job-cleaning')).toBeVisible({ timeout: 60_000 });
});

test('no claim inside your own time off; a mechanical job has one place', async () => {
  test.skip(!me.manager, 'the test user must be a manager to tick its job types');
  const day = at(6).toISOString().slice(0, 10);
  const off = await db.rpc('request_time_off', { p_start: day, p_end: day, p_part: 'full', p_note: NOTE });
  expect(off.error, JSON.stringify(off.error)).toBeNull();
  if (mechanicalId) {
    expect((await claim(mechanicalId, at(6, 10))).error).toBe('time_off');
    const m = await claim(mechanicalId, at(5, 10));
    expect(m.id, JSON.stringify(m)).toBeTruthy();
    const { data } = await db.rpc('list_job_board', { p_from: at(3).toISOString(), p_to: at(6).toISOString() });
    const job = (data as { jobs: { instance_id: string; places: number }[] }).jobs.find((j) => j.instance_id === mechanicalId);
    expect(job?.places).toBe(1);
  }
});

test('trainees join on top of the places and never move the time; without the tick: not allowed', async () => {
  test.skip(!me.manager, 'the test user must be a manager to change its own ticks');
  const { data: mine } = await db.from('job_claims').select('id').eq('company_id', DEMO_COMPANY_ID)
    .eq('checklist_instance_id', cleaningId).eq('profile_id', me.profile_id).eq('status', 'active').single();
  await db.rpc('withdraw_job_claim', { p_claim_id: mine!.id });

  await setMe({ is_trainee: true, can_clean: false });
  const t1 = await claim(cleaningId, at(4, 12));
  expect(t1.trainee).toBe(true);
  const { data: rows } = await db.from('job_claims').select('is_trainee, status').eq('company_id', DEMO_COMPANY_ID)
    .eq('checklist_instance_id', cleaningId).eq('profile_id', me.profile_id).eq('status', 'active');
  expect(rows?.[0]?.is_trainee).toBe(true);
  const { data } = await db.rpc('list_job_board', { p_from: at(3).toISOString(), p_to: at(6).toISOString() });
  const job = (data as { jobs: { instance_id: string; job_time: string | null }[] }).jobs.find((j) => j.instance_id === cleaningId)!;
  expect(job.job_time, 'a trainee alone does not set the job time').toBeNull();
  await db.rpc('withdraw_job_claim', { p_claim_id: t1.id });

  await setMe({ is_trainee: false, can_clean: false });
  expect((await claim(cleaningId, at(4, 12))).error).toBe('not_allowed');
  await setMe({ can_clean: true });
});

test('My jobs page: the board loads under the new name', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/availability`);
  await expect(page.getByRole('heading', { level: 1, name: 'My jobs' })).toBeVisible({ timeout: 60_000 });
  // The board shows for people who clean, fix vans or manage (the test user is set to clean above).
  if (me.manager || me.can_clean || me.can_mechanical) {
    await expect(page.getByTestId('jobs-board')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  }
});

test('job times are the company clock, not the phone or server clock (clock changes too)', async () => {
  const tz = 'Europe/Bratislava';
  // Winter (UTC+1), summer (UTC+2) and both clock-change days of 2027.
  expect(zonedInputToIso('2027-01-15T10:00', tz)).toBe('2027-01-15T09:00:00.000Z');
  expect(zonedInputToIso('2027-07-15T10:00', tz)).toBe('2027-07-15T08:00:00.000Z');
  expect(zonedInputToIso('2027-03-28T12:00', tz)).toBe('2027-03-28T10:00:00.000Z');
  expect(zonedInputToIso('2027-10-31T12:00', tz)).toBe('2027-10-31T11:00:00.000Z');
  expect(zonedInput(Date.parse('2027-07-15T08:00:00Z'), tz)).toBe('2027-07-15T10:00');
  expect(zonedInput(Date.parse('2027-12-31T23:30:00Z'), tz)).toBe('2028-01-01T00:30');
  for (const v of ['2027-02-01T07:45', '2027-08-20T18:05']) expect(zonedInput(Date.parse(zonedInputToIso(v, tz)), tz)).toBe(v);
});

test('242: who pushed whom out is recorded, the helpers stay internal, the two new pushes exist', async () => {
  // replaced_by is readable with the claims (same company only, like the rest of job_claims).
  const { error } = await db.from('job_claims').select('id, replaced_by').eq('company_id', DEMO_COMPANY_ID).limit(1);
  expect(error).toBeNull();
  // job_restore / job_push_claim run only inside the claim functions, never from the app.
  expect((await db.rpc('job_restore', { p_claim_id: '00000000-0000-4000-8000-000000000000' })).error).not.toBeNull();
  expect((await db.rpc('job_push_claim', { p_claim_id: '00000000-0000-4000-8000-000000000000', p_type: 'job_back' })).error).not.toBeNull();
  const { data: types } = await db.from('notification_types').select('key').in('key', ['job_replaced', 'job_back']);
  expect((types ?? []).map((t) => t.key).sort()).toEqual(['job_back', 'job_replaced']);
});

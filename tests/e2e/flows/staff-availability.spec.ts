import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID } from '../fixtures/demo-guard';
import { dayState, blocksOn, monthDays, needsAvailability } from '../../../lib/staff/availability';

// Staff availability (migration 177, Kevin 2026-12-14): staff block whole or part days; with the
// company switch on, blocks wait for a manager who approves or declines; off, they apply at once.
// Demo companies only. Blocks use far-future dates and are deleted afterwards; the company switch
// is put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NOTE = `E2E-Avail-${RUN}`;
// Far ahead, so the blocks never show in the demo's current months.
const BASE = Date.UTC(2096, 0, 5) + (Math.floor(Date.now() / 1024) % 300) * 86_400_000;
const day = (n: number) => new Date(BASE + n * 86_400_000).toISOString().slice(0, 10);
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

let db: SupabaseClient;
let original: boolean | null = null;
let manager = false;
// Kevin 2026-12-24: admins/managers have no availability unless they also clean or fix vans.
let ownAvailability = true;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings').select('staff_time_off_approval').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data!.staff_time_off_approval as boolean;
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage, can_clean, can_mechanical').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  ownAvailability = needsAvailability(me!);
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('staff_unavailability').delete().eq('company_id', DEMO_COMPANY_ID).like('note', 'E2E-Avail-%');
  if (original !== null) await db.from('company_settings').update({ staff_time_off_approval: original }).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

const setApproval = async (on: boolean) => {
  expect((await db.from('company_settings').update({ staff_time_off_approval: on }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
};
const request = async (client: SupabaseClient, args: Record<string, unknown>) => {
  const { data, error } = await client.rpc('request_time_off', { p_part: 'full', p_note: NOTE, ...args });
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { id?: string; status?: string; error?: string };
};

test('day states: whole day off, part day, waiting, free; declined and cancelled do not count', () => {
  const b = (start_date: string, end_date: string, part: string, status: string) => ({ start_date, end_date, part, status }) as never;
  const blocks = [b('2096-03-02', '2096-03-04', 'full', 'approved'), b('2096-03-05', '2096-03-05', 'morning', 'approved'),
    b('2096-03-06', '2096-03-06', 'full', 'pending'), b('2096-03-07', '2096-03-07', 'full', 'declined'), b('2096-03-08', '2096-03-08', 'full', 'cancelled')];
  expect(['2096-03-02', '2096-03-04', '2096-03-05', '2096-03-06', '2096-03-07', '2096-03-08', '2096-03-09'].map((d) => dayState(blocks, d)))
    .toEqual(['off', 'off', 'part', 'pending', 'free', 'free', 'free']);
  expect(blocksOn(blocks, '2096-03-03')).toHaveLength(1);
  expect(monthDays(2096, 1)).toHaveLength(29); // leap year
});

test('who has availability: staff yes; admins and managers only if they also clean or fix vans', () => {
  expect(needsAvailability({ role: 'staff', can_manage: false })).toBe(true);
  expect(needsAvailability({ role: 'admin', can_manage: false })).toBe(false);
  expect(needsAvailability({ role: 'staff', can_manage: true })).toBe(false);
  expect(needsAvailability({ role: 'admin', can_clean: true })).toBe(true);
  expect(needsAvailability({ role: 'staff', can_manage: true, can_mechanical: true })).toBe(true);
});

test('team calendar lists only people who do the jobs; a manager without jobs sees a note instead of the form', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  const { data: people, error } = await db.from('staff_profiles').select('profile_id, role, can_manage, can_clean, can_mechanical')
    .eq('company_id', DEMO_COMPANY_ID).eq('active', true);
  expect(error).toBeNull();
  // The team calendar is on the Team tab, the person's own form on Mine (Kevin 2027-01-01).
  await page.goto(`/${LOCALE}/staff/availability?tab=team`);
  await expect(page.getByTestId('avail-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('avail-team-section')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  for (const p of people ?? []) {
    await expect(page.getByTestId(`avail-team-row-${p.profile_id}`)).toHaveCount(needsAvailability(p) ? 1 : 0);
  }
  await expect(page.locator('[data-testid="avail-job"] option[value="managers"]')).toHaveCount(0);
  await page.getByTestId('jobs-tab-mine').click();
  await expect(page.getByTestId('avail-team-section')).toHaveCount(0);
  if (ownAvailability) {
    await expect(page.getByTestId('avail-form')).toBeVisible();
    await expect(page.getByTestId('avail-not-needed')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('avail-not-needed')).toBeVisible();
    await expect(page.getByTestId('avail-form')).toHaveCount(0);
    await expect(page.getByTestId('avail-mine')).toHaveCount(0);
  }
});

test('approval off: a block applies at once; on: it waits, then a manager approves or declines', async () => {
  test.skip(!manager, 'the e2e login is not a manager');
  await setApproval(false);
  const direct = await request(db, { p_start: day(0), p_end: day(2) });
  expect(direct.status).toBe('approved');

  await setApproval(true);
  const a = await request(db, { p_start: day(10), p_end: day(10), p_part: 'hours', p_start_time: '08:00', p_end_time: '12:30' });
  expect(a.status).toBe('pending');
  expect((await db.rpc('decide_time_off', { p_id: a.id, p_approve: true })).data).toEqual({ ok: true });
  const b = await request(db, { p_start: day(20), p_end: day(21), p_part: 'afternoon' });
  expect(b.status).toBe('pending');
  expect((await db.rpc('decide_time_off', { p_id: b.id, p_approve: false, p_reason: 'Busy weekend' })).data).toEqual({ ok: true });
  // A decided block cannot be decided again.
  expect((await db.rpc('decide_time_off', { p_id: b.id, p_approve: true })).data).toEqual({ error: 'not_pending' });

  const { data: rows } = await db.from('staff_unavailability').select('id, status, part, start_time, end_time, decline_reason, decided_at, company_id')
    .in('id', [direct.id, a.id, b.id]).eq('company_id', DEMO_COMPANY_ID);
  const byId = Object.fromEntries((rows ?? []).map((r) => [r.id, r]));
  expect(byId[direct.id!]).toMatchObject({ status: 'approved', part: 'full', start_time: null });
  expect(byId[a.id!]).toMatchObject({ status: 'approved', part: 'hours', start_time: '08:00:00', end_time: '12:30:00' });
  expect(byId[b.id!]).toMatchObject({ status: 'declined', decline_reason: 'Busy weekend' });
  expect(byId[b.id!].decided_at).toBeTruthy();

  // Cancel: own approved block in the future.
  expect((await db.rpc('cancel_time_off', { p_id: direct.id })).data).toEqual({ ok: true });
  expect((await db.rpc('cancel_time_off', { p_id: direct.id })).data).toEqual({ error: 'not_cancellable' });
});

test('bad input is refused: past dates, more than a year, hours the wrong way round, long notes', async () => {
  expect(await request(db, { p_start: '2020-01-01', p_end: '2020-01-02' })).toEqual({ error: 'invalid_dates' });
  expect(await request(db, { p_start: day(0), p_end: day(400) })).toEqual({ error: 'invalid_dates' });
  expect(await request(db, { p_start: day(30), p_end: day(30), p_part: 'hours', p_start_time: '14:00', p_end_time: '09:00' })).toEqual({ error: 'invalid_time' });
  expect(await request(db, { p_start: day(30), p_end: day(30), p_part: 'sometimes' })).toEqual({ error: 'invalid_time' });
  expect(await request(db, { p_start: day(30), p_end: day(30), p_note: `E2E-Avail-${'x'.repeat(200)}` })).toEqual({ error: 'note_too_long' });
});

test('anonymous visitors get nothing; another company\'s ids do nothing', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const read = await anon.from('staff_unavailability').select('id').limit(1);
  expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
  for (const [fn, args] of [
    ['request_time_off', { p_start: day(40), p_end: day(40) }],
    ['cancel_time_off', { p_id: crypto.randomUUID() }],
    ['decide_time_off', { p_id: crypto.randomUUID(), p_approve: true }],
  ] as const) {
    const { error } = await anon.rpc(fn, args);
    expect(error, `${fn} must be refused for anon`).not.toBeNull();
  }
  // Staff of this company see only their company's rows; unknown ids are not found.
  const { data: rows } = await db.from('staff_unavailability').select('company_id').limit(200);
  expect((rows ?? []).every((r) => r.company_id === DEMO_COMPANY_ID)).toBe(true);
  expect((await db.rpc('cancel_time_off', { p_id: crypto.randomUUID() })).data).toEqual({ error: 'not_found' });
  if (manager) expect((await db.rpc('decide_time_off', { p_id: crypto.randomUUID(), p_approve: true })).data).toEqual({ error: 'not_pending' });
});

// Needs the non-manager demo login (Alpine Demo B only).
test('staff who are not managers block their own time, see only their own blocks, and cannot decide or delete', async () => {
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  test.skip(!email || !password, 'no non-manager e2e login configured');
  test.skip(!manager, 'the e2e login is not a manager');
  const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error } = await staff.auth.signInWithPassword({ email: email!, password: password! });
  expect(error).toBeNull();
  const { data: p } = await staff.from('staff_profiles').select('profile_id, company_id, role, can_manage').eq('auth_user_id', auth.user!.id).single();
  expect([ALPINE_DEMO_ID, DEMO_COMPANY_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);
  test.skip(p!.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');

  await setApproval(true);
  const mine = await request(staff, { p_start: day(50), p_end: day(51) });
  expect(mine.status).toBe('pending');
  const theirs = await request(db, { p_start: day(60), p_end: day(60) }); // the manager's own block

  const { data: seen } = await staff.from('staff_unavailability').select('id, profile_id').eq('company_id', DEMO_COMPANY_ID);
  expect((seen ?? []).every((r) => r.profile_id === p!.profile_id)).toBe(true);
  expect((seen ?? []).map((r) => r.id)).not.toContain(theirs.id);

  expect((await staff.rpc('decide_time_off', { p_id: mine.id, p_approve: true })).data).toEqual({ error: 'not_allowed' });
  expect((await staff.rpc('cancel_time_off', { p_id: theirs.id })).data).toEqual({ error: 'not_allowed' });
  await staff.from('staff_unavailability').delete().eq('id', theirs.id!);
  const still = await db.from('staff_unavailability').select('id').eq('id', theirs.id!);
  expect(still.data ?? []).toHaveLength(1);

  // The manager approves it; the staff member can still cancel their own block.
  expect((await db.rpc('decide_time_off', { p_id: mine.id, p_approve: true })).data).toEqual({ ok: true });
  expect((await staff.rpc('cancel_time_off', { p_id: mine.id })).data).toEqual({ ok: true });
  await staff.auth.signOut();
});

test('page: block part of a day; with approval on it waits, the manager approves it on the same page', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  await setApproval(true);
  await page.goto(`/${LOCALE}/staff/availability?tab=team`);
  await expect(page.getByTestId('avail-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('avail-team-section')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  // The company rule is shown here and set on the Team page (settings audit fix 9).
  await expect(page.getByTestId('avail-approval-state')).toHaveAttribute('data-on', 'true');
  await expect(page.getByTestId('avail-approval-team-link')).toHaveAttribute('href', `/${LOCALE}/staff/team#time-off-approval`);
  // The person's own form is on the Mine tab.
  await page.getByTestId('jobs-tab-mine').click();

  if (ownAvailability) {
    await page.getByTestId('avail-start').fill(day(70));
    await page.getByTestId('avail-part').selectOption('hours');
    await page.getByTestId('avail-from-time').fill('13:00');
    await page.getByTestId('avail-to-time').fill('17:00');
    await page.getByTestId('avail-note').fill(NOTE);
    await page.getByTestId('avail-submit').click();
    await expect(page.getByTestId('avail-msg')).toHaveAttribute('data-status', 'pending', { timeout: 30_000 });
  } else {
    // No form for a manager without jobs: the same block made directly still waits for approval.
    await expect(page.getByTestId('avail-not-needed')).toBeVisible();
    expect((await request(db, { p_start: day(70), p_end: day(70), p_part: 'hours', p_start_time: '13:00', p_end_time: '17:00' })).status).toBe('pending');
  }

  const { data: row } = await db.from('staff_unavailability').select('id, status, start_date, end_date, part')
    .eq('company_id', DEMO_COMPANY_ID).eq('note', NOTE).eq('start_date', day(70)).single();
  expect(row).toMatchObject({ status: 'pending', end_date: day(70), part: 'hours' });
  if (ownAvailability) await expect(page.getByTestId(`avail-item-${row!.id}`)).toHaveAttribute('data-status', 'pending', { timeout: 30_000 });

  // The manager's list on the same page (the address still opens the Team tab).
  await page.reload();
  const pending = page.getByTestId(`avail-pending-${row!.id}`);
  await expect(pending).toBeVisible({ timeout: 60_000 });
  await pending.getByTestId(`avail-approve-${row!.id}`).click();
  await expect(pending).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await db.from('staff_unavailability').select('status').eq('id', row!.id).single()).data?.status).toBe('approved');

  // Switch off on the Team page: the company setting follows.
  await page.goto(`/${LOCALE}/staff/team#time-off-approval`);
  const sw = page.getByTestId('team-time-off-approval');
  await expect(sw).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(sw.getByTestId('team-time-off-approval-on')).toBeChecked();
  await sw.getByTestId('team-time-off-approval-on').uncheck();
  await expect(sw.getByTestId('team-time-off-approval-msg')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await db.from('company_settings').select('staff_time_off_approval').eq('id', DEMO_COMPANY_ID).single()).data?.staff_time_off_approval).toBe(false);
});

test('menu: everyone has Availability; the Team page links to it for managers', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/team`);
  if (manager) {
    await expect(page.getByTestId('team-availability-link')).toHaveAttribute('href', `/${LOCALE}/staff/availability`, { timeout: 60_000 });
  }
  const desktop = (page.viewportSize()?.width ?? 0) >= 768;
  if (desktop) {
    await expect(page.locator('nav.staff-top-nav').getByTestId('nav-link-availability')).toHaveAttribute('href', `/${LOCALE}/staff/availability`, { timeout: 60_000 });
  }
});

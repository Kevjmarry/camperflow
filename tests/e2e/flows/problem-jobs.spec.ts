import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { companyNowMs, freeDemoVehicle } from '../fixtures/checklist-data';

// A van problem becomes a job (migration 245, Kevin 2027-01-01): mechanics and managers take it
// ("I'll fix it"), managers give it to a mechanic or manager, the owner or a manager drops it; a fixed
// problem keeps its owner but is not paid. The owner columns change only through set_issue_owner.
// The problem is shown on the van page, on My jobs (Mine and Team), on Operations → Today for its
// owner, and as "nobody on it" to managers when it stops the van. Checked with the demo staff login
// (a manager) on one demo van with no booking in the next days; the problem is resolved and deleted after.

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const TITLE = `E2E problem job ${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let me: { profile_id: string; manager: boolean };
let vehicleId: string | null = null;
let issueId = '';
let nowMs = 0;

const owner = async () => {
  const { data, error } = await db.from('vehicle_issues').select('assigned_profile_id, planned_at, assigned_by, resolved')
    .eq('id', issueId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { assigned_profile_id: string | null; planned_at: string | null; assigned_by: string | null; resolved: boolean };
};
const setOwner = async (profileId: string | null, when?: Date) => {
  const { data, error } = await db.rpc('set_issue_owner', { p_issue_id: issueId, p_profile_id: profileId, p_planned_at: when ? when.toISOString() : null });
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { ok?: boolean; error?: string; assigned_profile_id?: string | null; planned_at?: string | null };
};

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: p, error } = await db.from('staff_profiles').select('profile_id, role, can_manage')
    .eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  me = { profile_id: p!.profile_id, manager: p!.role === 'admin' || p!.can_manage === true };
  nowMs = await companyNowMs(db);
  vehicleId = await freeDemoVehicle(db, new Date(nowMs - DAY), new Date(nowMs + 3 * DAY));
  if (!vehicleId) return;
  // Not blocking at first: a blocking problem would mark the van not ready (052) until it is fixed.
  const ins = await db.from('vehicle_issues').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, title: TITLE, resolved: false, severity: 'low', blocking: false,
    assigned_profile_id: me.profile_id, // refused quietly: a new problem starts with nobody on it
  }).select('id').single();
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  issueId = ins.data!.id as string;
});

test.afterAll(async () => {
  if (!issueId) return;
  // Resolve first (the readiness trigger runs on that), then remove the test row.
  await db.from('vehicle_issues').update({ resolved: true, blocking: false }).eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('vehicle_issues').delete().eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
});

test('database: owner changes only through set_issue_owner, with its rules and the company clock', async () => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only (the demo login is a manager)');
  expect((await owner()).assigned_profile_id).toBeNull();

  // A direct update of the owner is refused (every staff member may update other columns).
  const direct = await db.from('vehicle_issues').update({ assigned_profile_id: me.profile_id }).eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
  expect(direct.error?.code).toBe('42501');

  // Take it: the time defaults to the company's now (a frozen date on demo companies).
  const took = await setOwner(me.profile_id);
  expect(took.ok).toBe(true);
  const row = await owner();
  expect(row.assigned_profile_id).toBe(me.profile_id);
  expect(row.assigned_by).toBe(me.profile_id);
  expect(Math.abs(Date.parse(row.planned_at!) - nowMs)).toBeLessThan(5 * 60_000);

  // A time far away is refused; so is someone without the Mechanical tick who is not a manager.
  expect((await setOwner(me.profile_id, new Date(nowMs + 400 * DAY))).error).toBe('bad_time');
  const { data: staff } = await db.from('staff_profiles').select('profile_id, role, can_manage, can_mechanical')
    .eq('company_id', DEMO_COMPANY_ID).eq('active', true);
  const cleaner = (staff ?? []).find((s) => s.role !== 'admin' && !s.can_manage && !s.can_mechanical);
  if (cleaner) expect((await setOwner(cleaner.profile_id as string)).error).toBe('cannot_fix');

  // Drop it: nobody on it again.
  expect((await setOwner(null)).ok).toBe(true);
  expect((await owner()).assigned_profile_id).toBeNull();

  // Signed out: no access.
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
  const denied = await anon.rpc('set_issue_owner', { p_issue_id: issueId, p_profile_id: null, p_planned_at: null });
  expect(denied.error).not.toBeNull();
});

test('van page: "I\'ll fix it" makes me the owner; Vehicles shows the open problem', async ({ page }) => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/vehicles/${vehicleId}`);
  await expect(page.locator('#issues')).toContainText(TITLE, { timeout: 60_000 });
  const mine = page.locator(`[data-testid="vehicle-issue"][data-issue-id="${issueId}"]`).getByTestId('issue-owner');
  await expect(mine).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(mine.getByTestId('issue-owner-line')).toHaveText('Nobody is fixing this yet');
  await mine.getByTestId('issue-take').click();
  await expect(mine.getByTestId('issue-owner-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  await expect(mine).toHaveAttribute('data-mine', 'true');
  await expect(mine.getByTestId('issue-owner-line')).toContainText('You are fixing it');
  await expect.poll(async () => (await owner()).assigned_profile_id, { timeout: 15_000 }).toBe(me.profile_id);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // Vehicles list: the van carries the "Open problem" note, whatever its status (Cowork 2027-01-01).
  const { data: v } = await db.from('vehicles').select('lifecycle_status, operational_hold').eq('id', vehicleId!).eq('company_id', DEMO_COMPANY_ID).single();
  if ((v?.lifecycle_status ?? 'active') === 'active' && !v?.operational_hold) {
    await page.goto(`/${LOCALE}/staff/vehicles`);
    await expect(page.getByTestId(`vehicle-row-${vehicleId}`)).toContainText('Open problem', { timeout: 60_000 });
  }
});

test('My jobs: my problem is on Mine; on Team it shows its owner and leaves the "nobody on it" filter', async ({ page }) => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only');
  // Mine, planned now on the company clock (a demo company's frozen date), whatever the page sent.
  expect((await setOwner(me.profile_id, new Date(nowMs))).ok).toBe(true);
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });

  await page.goto(`/${LOCALE}/staff/availability?tab=mine`);
  const row = page.locator(`[data-testid="jobs-problem-row"][data-issue-id="${issueId}"]`);
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row).toContainText('Van problem');
  // Planned for today: in the Today range too.
  await page.getByTestId('jobs-range-today').click();
  await expect(page.getByTestId('jobs-mine')).toHaveAttribute('data-range', 'today');
  await expect(row).toBeVisible();

  await page.getByTestId('jobs-tab-team').click();
  const team = page.locator(`[data-testid="jobs-team-problem"][data-issue-id="${issueId}"]`);
  await expect(team).toHaveAttribute('data-unassigned', 'false', { timeout: 60_000 });
  await expect(team.getByTestId('issue-owner')).toHaveAttribute('data-mine', 'true', { timeout: 30_000 });
  await page.getByTestId('jobs-filter-unassigned').click();
  await expect(page.getByTestId('jobs-filter-unassigned')).toHaveAttribute('aria-pressed', 'true');
  await expect(team).toHaveCount(0);
  for (const p of await page.getByTestId('jobs-team-problem').all()) await expect(p).toHaveAttribute('data-unassigned', 'true');
  // The week grid has my row (problem owners are listed even without a trade), with the problem today.
  await page.getByTestId('jobs-filter-unassigned').click(); // filter off again
  const overflowJobs = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflowJobs).toBeLessThanOrEqual(1);
  // Who works when is on the Team page (Cowork staff plan, 2027-01-01).
  await page.goto(`/${LOCALE}/staff/team`);
  const myRow = page.getByTestId('team-week-section').getByTestId('jobs-week').locator(`[data-testid="jobs-week-row"][data-profile-id="${me.profile_id}"]`);
  await expect(myRow).toBeVisible({ timeout: 60_000 });
  const todayCell = myRow.locator(`[data-testid="jobs-week-cell"][data-date="${new Date(nowMs).toISOString().slice(0, 10)}"]`);
  if (await todayCell.count()) await expect(todayCell).not.toHaveAttribute('data-count', '0');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Operations: my problem is a row on Today; a van-stopping problem with nobody on it tells the managers', async ({ page }) => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only');
  // Mine, planned now on the company clock (a demo company's frozen date), whatever the page sent.
  expect((await setOwner(me.profile_id, new Date(nowMs))).ok).toBe(true);
  await page.goto(`/${LOCALE}/staff/operations`);
  const today = page.getByTestId('ops-today');
  await expect(today).toBeVisible({ timeout: 60_000 });
  const fix = today.locator('[data-testid="ops-today-fix"]', { hasText: TITLE });
  await expect(fix).toBeVisible({ timeout: 30_000 });
  await expect(fix.getByTestId('ops-today-go')).toHaveAttribute('href', `/${LOCALE}/staff/vehicles/${vehicleId}#issues`);

  // Nobody on it and it stops the van: the managers' "need you" line counts it. (The blocking flag
  // alone, set directly, does not re-run the readiness trigger, so the van's status is untouched.)
  expect((await setOwner(null)).ok).toBe(true);
  const up = await db.from('vehicle_issues').update({ blocking: true }).eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
  expect(up.error, JSON.stringify(up.error)).toBeNull();
  await page.reload();
  const need = page.getByTestId('ops-today-need-you');
  await expect(need).toBeVisible({ timeout: 60_000 });
  expect(Number(await need.getAttribute('data-problems'))).toBeGreaterThanOrEqual(1);
  await expect(need).toHaveAttribute('href', `/${LOCALE}/staff/problems`);
  // Problems page (Cowork staff plan, 2027-01-01): it is listed under "Nobody on it yet", marked as stopping the van.
  await page.goto(`/${LOCALE}/staff/problems`);
  const prow = page.locator(`[data-testid="problems-row"][data-issue-id="${issueId}"]`);
  await expect(prow).toBeVisible({ timeout: 60_000 });
  await expect(prow).toHaveAttribute('data-blocking', 'true');
  await expect(page.getByTestId('problems-group-nobody').locator(`[data-testid="problems-row"][data-issue-id="${issueId}"]`)).toHaveCount(1);
  await expect(prow.getByTestId('problems-van')).toHaveAttribute('href', `/${LOCALE}/staff/vehicles/${vehicleId}#issues`);
  const overflowP = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflowP).toBeLessThanOrEqual(1);
  await db.from('vehicle_issues').update({ blocking: false }).eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
});

test('My jobs: "Fixed" resolves my problem and keeps who fixed it', async ({ page }) => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only');
  // Mine, planned now on the company clock (a demo company's frozen date), whatever the page sent.
  expect((await setOwner(me.profile_id, new Date(nowMs))).ok).toBe(true);
  await page.goto(`/${LOCALE}/staff/availability?tab=mine`);
  const row = page.locator(`[data-testid="jobs-problem-row"][data-issue-id="${issueId}"]`);
  await expect(row).toBeVisible({ timeout: 60_000 });
  // 249: Fixed asks what was done first; the note is optional and kept on the problem.
  await row.getByTestId('jobs-problem-fixed').click();
  await row.getByTestId('fix-problem-note').fill('e2e: changed the fuse');
  await row.getByTestId('fix-problem-confirm').click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await owner()).resolved, { timeout: 15_000 }).toBe(true);
  const after = await owner();
  expect(after.assigned_profile_id).toBe(me.profile_id);
  // A fixed problem can't be taken or given again.
  expect((await setOwner(me.profile_id)).error).toBe('resolved');
});

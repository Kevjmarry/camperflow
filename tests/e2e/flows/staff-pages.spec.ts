import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';

// Cowork staff plan (Kevin 2027-01-01, migration 246):
// - one question per page: Problems, Time off and My pay have their own pages;
// - "Can do handovers" (staff_profiles.can_handover): staff without it see no handover or return rows
//   on Operations and no Next up tile; only a manager may change it (tick on the team member form);
// - one stored name: first/last and name stay in step (a trigger), so the Team list and the profile agree.
// Demo companies only; every change is put back.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } };

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let manager = false;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: p } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  manager = p?.role === 'admin' || p?.can_manage === true;
});

test.beforeEach(async ({ page }) => { await page.addInitScript(NO_INSTALL_BANNER); });

const noSideways = async (page: import('@playwright/test').Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

test('Problems, Time off and My pay each have their own page', async ({ page }) => {
  // Speed (2027-01-01): the rows reuse the page's one load; none asks for its own problem again.
  const perRow: string[] = [];
  page.on('request', (r) => { const u = r.url(); if (u.includes('/rest/v1/vehicle_issues') && /[?&]id=eq\./.test(u)) perRow.push(u); });
  await page.goto(`/${LOCALE}/staff/problems`);
  await expect(page.getByTestId('problems-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Problems');
  const { count } = await db.from('vehicle_issues').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID).eq('resolved', false);
  if (count === 0) await expect(page.getByTestId('problems-empty')).toBeVisible();
  else {
    await expect(page.getByTestId('problems-row').first()).toBeVisible();
    await expect(page.getByTestId('problems-row').first().getByTestId('issue-owner')).toHaveAttribute('data-loaded', 'true');
    expect(perRow, 'a problem row loaded its own data').toHaveLength(0);
  }
  await noSideways(page);

  await page.goto(`/${LOCALE}/staff/time-off`);
  await expect(page.getByTestId('time-off-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Time off');
  await expect(page.locator('[data-testid="avail-form"], [data-testid="avail-not-needed"]').first()).toBeVisible();
  await expect(page.getByTestId('jobs-board')).toHaveCount(0);
  await noSideways(page);

  await page.goto(`/${LOCALE}/staff/pay`);
  await expect(page.getByTestId('pay-page')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My pay');
  await expect(page.locator('[data-testid="my-earnings"], [data-testid="my-earnings-none"]').first()).toBeVisible({ timeout: 30_000 });
  await noSideways(page);

  // My jobs links to both.
  await page.goto(`/${LOCALE}/staff/availability?tab=mine`);
  await expect(page.getByTestId('jobs-link-pay')).toHaveAttribute('href', `/${LOCALE}/staff/pay`, { timeout: 60_000 });
});

test('van page: problems come first, before the folded specs and the documents', async ({ page }) => {
  const { data: v } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1).single();
  await page.goto(`/${LOCALE}/staff/vehicles/${v!.id}`);
  const issues = page.locator('#issues');
  await expect(issues).toBeVisible({ timeout: 60_000 });
  const y = async (sel: string) => (await page.locator(sel).first().boundingBox())?.y ?? Infinity;
  expect(await y('#issues')).toBeLessThan(await y('[data-testid="vehicle-specs"]'));
  expect(await y('#issues')).toBeLessThan(await y('#compliance'));
});

test('one stored name: changing the first name changes the name shown in lists, and back', async () => {
  test.skip(!manager, 'managers only');
  const { data: people } = await db.from('staff_profiles').select('profile_id, name, first_name, last_name, role, can_manage')
    .eq('company_id', DEMO_COMPANY_ID).eq('active', true).eq('role', 'staff').limit(20);
  // split_person_name takes the last word as the last name: pick someone with a one-word last name.
  const p = (people ?? []).find((x) => !x.can_manage && x.first_name && x.last_name && !/\s/.test(x.last_name.trim()));
  test.skip(!p, 'no staff member with a first and last name in the demo company');
  try {
    const up = await db.from('staff_profiles').update({ first_name: 'E2E Sync' }).eq('profile_id', p!.profile_id).eq('company_id', DEMO_COMPANY_ID)
      .select('name, first_name, last_name').single();
    expect(up.error, JSON.stringify(up.error)).toBeNull();
    expect(up.data!.name).toBe(`E2E Sync ${p!.last_name}`);
    // Only the name changed: first and last follow (last word = last name).
    const up2 = await db.from('staff_profiles').update({ name: `Ann E2E ${p!.last_name}` }).eq('profile_id', p!.profile_id).eq('company_id', DEMO_COMPANY_ID)
      .select('first_name, last_name').single();
    expect(up2.data).toMatchObject({ first_name: 'Ann E2E', last_name: p!.last_name });
  } finally {
    await db.from('staff_profiles').update({ first_name: p!.first_name, last_name: p!.last_name }).eq('profile_id', p!.profile_id).eq('company_id', DEMO_COMPANY_ID);
  }
  const { data: back } = await db.from('staff_profiles').select('name').eq('profile_id', p!.profile_id).single();
  expect(back!.name).toBe(`${p!.first_name} ${p!.last_name}`);
});

test('"Can do handovers": managers tick it on the team member form; staff cannot change it themselves', async ({ page }) => {
  test.skip(!manager, 'managers only');
  const { data: people } = await db.from('staff_profiles').select('profile_id, can_handover, role, can_manage')
    .eq('company_id', DEMO_COMPANY_ID).eq('active', true).eq('role', 'staff').limit(20);
  const p = (people ?? []).find((x) => !x.can_manage);
  test.skip(!p, 'no staff member in the demo company');
  const was = p!.can_handover !== false;
  try {
    await page.goto(`/${LOCALE}/staff/team/${p!.profile_id}?edit=email`); // opens the form in edit mode
    const tick = page.getByTestId('staff-can-handover');
    await expect(tick).toBeVisible({ timeout: 60_000 });
    await expect(tick).toBeChecked({ checked: was });
  } finally {
    await db.from('staff_profiles').update({ can_handover: was }).eq('profile_id', p!.profile_id).eq('company_id', DEMO_COMPANY_ID);
  }

  // The non-manager login can't tick it for itself (lock guard, 246).
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth } = await staff.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  const { data: mine } = await staff.from('staff_profiles').select('profile_id, company_id, can_handover').eq('auth_user_id', auth.user!.id).single();
  test.skip(mine!.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const res = await staff.from('staff_profiles').update({ can_handover: !mine!.can_handover }).eq('profile_id', mine!.profile_id);
  expect(res.error?.code).toBe('42501');
});

test('staff without "Can do handovers" see no handover or return rows and no Next up tile', async ({ browser, baseURL, page: own }) => {
  test.skip(!manager, 'the manager login turns the tick off and on');
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth } = await staff.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  const { data: mine } = await staff.from('staff_profiles').select('profile_id, company_id, can_handover').eq('auth_user_id', auth.user!.id).single();
  test.skip(mine!.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  const was = mine!.can_handover !== false;
  const { ctx, page } = await nonManagerPage(browser, baseURL!, own.viewportSize());
  try {
    const off = await db.from('staff_profiles').update({ can_handover: false }).eq('profile_id', mine!.profile_id).eq('company_id', DEMO_COMPANY_ID);
    expect(off.error, JSON.stringify(off.error)).toBeNull();
    await page.goto(`/${LOCALE}/staff/operations`);
    const today = page.getByTestId('ops-today');
    await expect(today).toBeVisible({ timeout: 60_000 });
    await expect(today.locator('[data-testid="ops-today-handover"], [data-testid="ops-today-return"]')).toHaveCount(0);
    await expect(today.getByTestId('ops-today-tomorrow')).toHaveCount(0);
    await expect(page.locator('#ops-section-next-up')).toHaveCount(0);

    await db.from('staff_profiles').update({ can_handover: true }).eq('profile_id', mine!.profile_id).eq('company_id', DEMO_COMPANY_ID);
    await page.reload();
    await expect(page.getByTestId('ops-today').getByTestId('ops-today-tomorrow')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('#ops-section-next-up')).toHaveCount(1);
  } finally {
    await db.from('staff_profiles').update({ can_handover: was }).eq('profile_id', mine!.profile_id).eq('company_id', DEMO_COMPANY_ID);
    await ctx.close();
  }
});

test('Operations: a manager who also cleans or fixes vans gets a "Mine" line with their own work', async ({ page }) => {
  test.skip(!manager, 'managers only');
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('profile_id, can_clean, can_mechanical, is_trainee')
    .eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  const trade = !!(me!.can_clean || me!.can_mechanical || me!.is_trainee);
  await page.goto(`/${LOCALE}/staff/operations`);
  const today = page.getByTestId('ops-today');
  await expect(today).toBeVisible({ timeout: 60_000 });
  const mine = today.getByTestId('ops-today-mine');
  if (!trade) { await expect(mine).toHaveCount(0); return; }
  await expect(mine).toBeVisible();
  const { count: problems } = await db.from('vehicle_issues').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('resolved', false).eq('assigned_profile_id', me!.profile_id);
  await expect(mine).toHaveAttribute('data-problems', String(problems ?? 0));
  await expect(mine.getByTestId('ops-today-mine-jobs')).toHaveAttribute('href', `/${LOCALE}/staff/availability?tab=mine`);
  await expect(mine.getByTestId('ops-today-mine-time-off')).toHaveAttribute('href', `/${LOCALE}/staff/time-off`);
  await expect(mine.getByTestId('ops-today-mine-pay')).toHaveAttribute('href', `/${LOCALE}/staff/pay`);
  await noSideways(page);
});

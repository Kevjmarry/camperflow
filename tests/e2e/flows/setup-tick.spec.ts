import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';

// Migration 251 (Kevin 2027-01-02): "Can edit set-up and prices" tick. Admins always have set-up
// rights; a manager needs the tick. Without it a manager keeps the daily pages (bookings, team,
// reports) but the set-up pages are off the menus and show a plain note, and the database refuses
// giving oneself the tick or the admin role.
// Demo companies only. The manager-without-tick part borrows the non-manager login (Alpine Demo B,
// the WebKit run) and puts it back exactly as it was.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
let db: SupabaseClient;
let me: { profile_id: string; role: string; can_manage: boolean; can_setup: boolean };
let borrowed: { profile_id: string; can_manage: boolean; can_setup: boolean } | null = null;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
  const { data, error } = await db.from('staff_profiles').select('profile_id, role, can_manage, can_setup')
    .eq('auth_user_id', staff.userId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  me = data;

  // Self-heal: a run that was stopped mid-test may have left the borrowed non-manager login as a
  // manager without the tick. Put it back before any spec relies on it being plain staff.
  if (hasNonManager() && (me.role === 'admin' || me.can_manage)) {
    const own = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth } = await own.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
    const { data: p } = auth?.user ? await own.from('staff_profiles').select('profile_id, company_id, role, can_manage, can_setup').eq('auth_user_id', auth.user.id).maybeSingle() : { data: null };
    if (p && p.company_id === DEMO_COMPANY_ID && p.role === 'staff' && (p.can_manage === true || p.can_setup === false)) {
      await db.from('staff_profiles').update({ can_manage: false, can_setup: true }).eq('profile_id', p.profile_id).eq('company_id', DEMO_COMPANY_ID);
    }
  }
});

test.afterAll(async () => {
  if (db && borrowed) {
    await db.from('staff_profiles').update({ can_manage: borrowed.can_manage, can_setup: borrowed.can_setup })
      .eq('profile_id', borrowed.profile_id).eq('company_id', DEMO_COMPANY_ID);
  }
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('someone with set-up rights opens the set-up pages, and the Team page offers the tick for managers', async ({ page }) => {
  test.skip(!(me.role === 'admin' || (me.can_manage && me.can_setup)), 'the e2e login has no set-up rights');
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('setup-gate')).toHaveCount(0);

  // Own profile (an admin): the tick shows as always on and cannot be taken away.
  await page.goto(`/${LOCALE}/staff/team/${me.profile_id}?edit=email`); // opens the form in edit mode
  const tick = page.getByTestId('staff-can-setup');
  await expect(tick).toBeVisible({ timeout: 60_000 });
  if (me.role === 'admin') { await expect(tick).toBeChecked(); await expect(tick).toBeDisabled(); }
});

test('a manager without the tick keeps the daily pages, loses the set-up pages, and cannot give themselves the tick', async ({ browser, baseURL }, testInfo) => {
  test.skip(!hasNonManager(), 'no non-manager e2e login (Alpine Demo B run only)');
  test.skip(!(me.role === 'admin' || (me.can_manage && me.can_setup)), 'the e2e login has no set-up rights');
  const email = process.env.E2E_NONMANAGER_EMAIL!;
  const password = process.env.E2E_NONMANAGER_PASSWORD!;
  const own = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: signInError } = await own.auth.signInWithPassword({ email, password });
  expect(signInError).toBeNull();
  const { data: p } = await own.from('staff_profiles').select('profile_id, company_id, role, can_manage, can_setup').eq('auth_user_id', auth.user!.id).single();
  test.skip(p!.company_id !== DEMO_COMPANY_ID, 'the non-manager login is in the other demo company');
  expect(p!.role, 'the borrowed login is plain staff').toBe('staff');

  // Signed in while still a non-manager (the fixture checks that), then made a manager without the tick.
  const viewport = testInfo.project.use.viewport ?? null;
  const { ctx, page } = await nonManagerPage(browser, baseURL!, viewport);
  try {
    borrowed = { profile_id: p!.profile_id, can_manage: p!.can_manage === true, can_setup: p!.can_setup !== false };
    const made = await db.from('staff_profiles').update({ can_manage: true, can_setup: false })
      .eq('profile_id', p!.profile_id).eq('company_id', DEMO_COMPANY_ID).select('can_manage, can_setup');
    expect(made.error).toBeNull();
    expect(made.data?.[0]).toEqual({ can_manage: true, can_setup: false });

    // The database: no tick for oneself, no admin role for oneself; the rule function agrees.
    const selfTick = await own.from('staff_profiles').update({ can_setup: true }).eq('profile_id', p!.profile_id).select('profile_id');
    expect(selfTick.error?.code ?? 'no error', 'giving oneself the tick').toBe('42501');
    const selfAdmin = await own.from('staff_profiles').update({ role: 'admin' }).eq('profile_id', p!.profile_id).select('profile_id');
    expect(selfAdmin.error?.code ?? 'no error', 'making oneself an admin').toBe('42501');
    expect((await own.rpc('current_staff_can_setup')).data).toBe(false);
    expect((await own.rpc('current_staff_can_manage')).data).toBe(true);
    expect((await db.rpc('current_staff_can_setup')).data).toBe(true);

    // A set-up page shows the note instead of the page.
    await page.goto(`/${LOCALE}/staff/pricing`);
    await expect(page.getByTestId('setup-gate')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('setup-gate')).toContainText('Can edit set-up and prices');

    // The menus: Team stays, the set-up pages are gone.
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await page.getByTestId('nav-more').click();
      await expect(page.getByTestId('more-link-team')).toBeVisible({ timeout: 30_000 });
      for (const key of ['pricing', 'setupGuide', 'company', 'billing', 'addons', 'guestContent', 'guestMessages', 'terms']) {
        await expect(page.getByTestId(`more-link-${key}`)).toHaveCount(0);
      }
    } else {
      const nav = page.locator('nav.staff-top-nav');
      await nav.getByTestId('nav-account').click();
      await expect(nav.getByTestId('nav-account-menu').getByTestId('nav-link-team')).toBeVisible({ timeout: 30_000 });
      for (const key of ['company', 'billing', 'addons']) await expect(nav.getByTestId(`nav-link-${key}`)).toHaveCount(0);
    }

    // Daily manager pages still open.
    await expect(page.getByTestId('setup-gate-back')).toHaveAttribute('href', `/${LOCALE}/staff/operations`);
    await page.goto(`/${LOCALE}/staff/team`);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('setup-gate')).toHaveCount(0);
  } finally {
    const back = await db.from('staff_profiles').update({ can_manage: borrowed!.can_manage, can_setup: borrowed!.can_setup })
      .eq('profile_id', borrowed!.profile_id).eq('company_id', DEMO_COMPANY_ID).select('can_manage, can_setup');
    expect(back.error).toBeNull();
    if (back.data?.[0]?.can_manage === borrowed!.can_manage) borrowed = null;
    await ctx.close();
  }
});

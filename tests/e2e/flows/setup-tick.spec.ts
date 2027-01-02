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
  // Three roles (253): Manager is the one the tick is for; an admin always has it.
  const role = page.getByTestId('staff-role');
  await expect(role.locator('option')).toHaveText(['Staff', 'Manager', 'Admin']);
  if (me.role === 'admin') await expect(role).toHaveValue('admin');
  await page.goto(`/${LOCALE}/staff/team/new`);
  await expect(page.getByTestId('new-staff-role').locator('option')).toHaveText(['Staff', 'Manager', 'Admin'], { timeout: 60_000 });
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

    // Migration 253: the database refuses the set-up writes too. Until 253 is applied a manager
    // without the tick can still update the company row, so that is the probe.
    const company = await db.from('companies').select('name').eq('id', DEMO_COMPANY_ID).single();
    const companyWrite = await own.from('companies').update({ name: company.data!.name }).eq('id', DEMO_COMPANY_ID).select('id');
    expect(companyWrite.error).toBeNull();
    if ((companyWrite.data ?? []).length > 0) {
      testInfo.annotations.push({ type: 'note', description: 'migration 253 is not applied: database refusals not checked' });
    } else {
      const before = await db.from('company_settings').select('staff_time_off_approval, driver_min_age').eq('id', DEMO_COMPANY_ID).single();
      expect(before.error).toBeNull();
      try {
        // A daily switch (Team page) still saves.
        const daily = await own.from('company_settings').update({ staff_time_off_approval: !before.data!.staff_time_off_approval }).eq('id', DEMO_COMPANY_ID).select('id');
        expect(daily.error, 'a daily switch').toBeNull();
        expect(daily.data ?? []).toHaveLength(1);
        // A set-up value does not.
        const setup = await own.from('company_settings').update({ driver_min_age: before.data!.driver_min_age === 25 ? 26 : 25 }).eq('id', DEMO_COMPANY_ID).select('id');
        expect(setup.error?.code ?? 'no error', 'a set-up value in company settings').toBe('42501');
      } finally {
        await db.from('company_settings').update({ staff_time_off_approval: before.data!.staff_time_off_approval, driver_min_age: before.data!.driver_min_age }).eq('id', DEMO_COMPANY_ID);
      }
      // Prices and extras: refused.
      const extra = await own.from('extras').insert({ company_id: DEMO_COMPANY_ID, name: 'e2e 253 must be refused' }).select('id');
      expect(extra.error?.code ?? 'no error', 'adding an extra').toBe('42501');
      if (extra.data?.[0]) await db.from('extras').delete().eq('id', extra.data[0].id).eq('company_id', DEMO_COMPANY_ID);
      // Team: no new admin, and no touching the e-mail of someone with set-up rights.
      const admin = await own.from('staff_profiles').insert({ company_id: DEMO_COMPANY_ID, name: 'E2E 253', first_name: 'E2E', last_name: '253', role: 'admin', can_manage: true, active: false }).select('profile_id');
      expect(admin.error?.code ?? 'no error', 'adding an admin').toBe('42501');
      if (admin.data?.[0]) await db.from('staff_profiles').delete().eq('profile_id', admin.data[0].profile_id).eq('company_id', DEMO_COMPANY_ID);
      const mine = await db.from('staff_profiles').select('email').eq('profile_id', me.profile_id).single();
      const mail = await own.from('staff_profiles').update({ email: 'e2e-253-refused@example.invalid' }).eq('profile_id', me.profile_id).select('profile_id');
      if (!mail.error) await db.from('staff_profiles').update({ email: mine.data!.email }).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
      // Refused by the 253 guard (42501), or not reachable at all for this login (0 rows).
      expect(['42501', 'no rows']).toContain(mail.error?.code ?? ((mail.data ?? []).length ? 'changed' : 'no rows'));
    }

    // Migration 254: the set-up functions refuse too. Each call is made so that it changes nothing
    // even where 254 is not applied yet (then a manager gets "not found" / "invalid input" instead).
    const retire = await own.rpc('retire_legal_version', { p_id: '00000000-0000-4000-8000-000000000254' });
    if (retire.error?.code === 'P0002') {
      testInfo.annotations.push({ type: 'note', description: 'migration 254 is not applied: function refusals not checked' });
    } else {
      expect(retire.error?.code ?? 'no error', 'stopping a legal version').toBe('42501');
      const template = await own.rpc('publish_contract_template', { p_variant: 'e2e-invalid', p_locale: 'en', p_title: 'x', p_body: 'x' });
      expect(template.error?.code ?? 'no error', 'publishing a contract template').toBe('42501');
      const connect = await own.rpc('set_company_connect', { p_account_id: null, p_status: 'e2e-invalid' });
      expect(connect.error?.code ?? 'no error', 'the card-payment account').toBe('42501');
      const link = await own.rpc('create_webmaster_link');
      expect(link.error?.code ?? 'no error', 'making a website-setup link').toBe('42501');
      const addons = await own.rpc('demo_set_addons', { p_online_booking: null, p_digital_contracts: null });
      expect(addons.error?.code ?? 'no error', 'the demo plan switch').toBe('42501');
    }

    // Migration 255: the company logo (and the other set-up files) cannot be uploaded either.
    const logoPath = `${DEMO_COMPANY_ID}/e2e-255-must-be-refused.png`;
    const onePixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const logo = await own.storage.from('company-logos').upload(logoPath, onePixel, { contentType: 'image/png', upsert: false });
    if (!logo.error) {
      await db.storage.from('company-logos').remove([logoPath]);
      testInfo.annotations.push({ type: 'note', description: 'migration 255 is not applied: storage refusal not checked' });
    } else {
      expect(logo.error.message, 'uploading a company logo').toMatch(/row-level security|not authorized|denied/i);
    }

    // The Team form has three roles, and only someone with set-up rights can pick Admin.
    await page.goto(`/${LOCALE}/staff/team/new`);
    await expect(page.getByTestId('new-staff-role')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('new-staff-role').locator('option')).toHaveText(['Staff', 'Manager']);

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

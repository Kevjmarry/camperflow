import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Support access (migration 232): "Let CamperFlow set up my account".
// - Nobody outside the CamperFlow support list can list, open or leave companies.
// - Signed-in staff can't create support staff rows or mark themselves as support.
// - The company's admin turns setup help on for 7 days, extends it and turns it off; each step is
//   logged. The switch is always left off.
// - The Support page and banner are for support people only.
// Runs in the demo company only (demo-guard). Opening a company needs a support login, which CI
// doesn't have: those steps are covered by the database checks inside support_open.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
let db: SupabaseClient;
let userId = '';
let isAdmin = false;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
  userId = staff.userId;
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', userId).eq('company_id', DEMO_COMPANY_ID).single();
  isAdmin = me?.role === 'admin';
});

test.afterAll(async () => {
  if (isAdmin) await db.rpc('set_support_access', { p_days: 0 });
});

test('support functions: refused to anyone not on the CamperFlow support list', async () => {
  const st = await db.rpc('support_status');
  expect(st.error).toBeNull();
  expect((st.data as { is_agent: boolean }).is_agent).toBe(false);

  const list = await db.rpc('support_list_companies');
  expect(list.error?.message ?? '').toContain('not_support_agent');

  const open = await db.rpc('support_open', { p_company_id: DEMO_COMPANY_ID });
  expect(open.error?.message ?? '').toContain('not_support_agent');

  const leave = await db.rpc('support_leave');
  expect(leave.error?.message ?? '').toContain('not_support_agent');

  // The nightly job and the internal switch are not callable by staff at all.
  expect((await db.rpc('expire_support_access')).error).not.toBeNull();
  expect((await db.rpc('support_send_home', { p_uid: userId, p_action: 'leave' })).error).not.toBeNull();
});

test('support rows: staff cannot create one or mark themselves as support', async () => {
  const ins = await db.from('staff_profiles').insert({
    company_id: DEMO_COMPANY_ID, name: 'E2E fake support', email: 'e2e-fake-support@example.com',
    role: 'admin', is_support: true,
  }).select('profile_id');
  expect(ins.error).not.toBeNull();

  const upd = await db.from('staff_profiles').update({ is_support: true }).eq('auth_user_id', userId).eq('company_id', DEMO_COMPANY_ID).select('is_support');
  const changed = (upd.data as { is_support: boolean }[] | null)?.some((r) => r.is_support) ?? false;
  expect(changed).toBe(false);
  expect(upd.error?.message ?? '').toContain('support_rows_locked');

  // The support list itself is closed to staff.
  const agents = await db.from('support_agents').select('auth_user_id');
  expect(agents.data ?? []).toHaveLength(0);
});

test('setup help switch: admin turns it on, extends it and turns it off; each step logged', async ({ page }) => {
  if (!isAdmin) {
    const r = await db.rpc('set_support_access', { p_days: 7 });
    expect(r.error?.message ?? '').toContain('forbidden');
    return;
  }
  // Odd values are refused.
  expect((await db.rpc('set_support_access', { p_days: 30 })).error?.message ?? '').toContain('invalid_days');
  await db.rpc('set_support_access', { p_days: 0 }); // start from off

  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#support-access`);
  const section = page.getByTestId('support-access');
  await expect(section).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('support-access-state')).toHaveAttribute('data-on', 'false');

  await page.getByTestId('support-access-on').click();
  await expect(page.getByTestId('support-access-state')).toHaveAttribute('data-on', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('support-access-off')).toBeVisible();
  const { data: acc } = await db.from('company_support_access').select('until').eq('company_id', DEMO_COMPANY_ID).single();
  const days = (new Date(acc!.until as string).getTime() - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(6.9);
  expect(days).toBeLessThanOrEqual(7.01);

  await page.getByTestId('support-access-on').click(); // extend
  await expect(page.getByTestId('support-access-log')).toContainText(/extended/i, { timeout: 30_000 });

  await page.getByTestId('support-access-off').click();
  await expect(page.getByTestId('support-access-state')).toHaveAttribute('data-on', 'false', { timeout: 30_000 });
  await expect(page.getByTestId('support-access-log')).toContainText(/turned off/i);
  const { data: gone } = await db.from('company_support_access').select('company_id').eq('company_id', DEMO_COMPANY_ID);
  expect(gone ?? []).toHaveLength(0);

  const { data: log } = await db.from('support_access_log').select('action').eq('company_id', DEMO_COMPANY_ID)
    .order('created_at', { ascending: false }).limit(3);
  expect((log ?? []).map((r) => r.action)).toEqual(['revoke', 'extend', 'grant']);
});

test('Support page and banner: for CamperFlow support only', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/support`);
  await expect(page.getByTestId('support-not-agent')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('support-open')).toHaveCount(0);
  await expect(page.getByTestId('support-banner')).toHaveCount(0);
});

test('sign-up: the setup-help tick is off by default and goes with the sign-up', async ({ page }) => {
  await page.goto(`/${LOCALE}/signup`);
  await expect(page.locator('form')).toBeVisible({ timeout: 60_000 });
  const box = page.getByTestId('signup-setup-help-box');
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId('signup-setup-help')).toContainText('Let CamperFlow set up my account');
  // No real account: the sign-up call is answered here and only its body is checked.
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/signup', async (route) => {
    sent = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'E2E stop' }) });
  });
  await page.locator('#name').fill('E2E Person');
  await page.locator('#companyName').fill('E2E Company');
  await page.locator('#email').fill('e2e-setup-help@example.com');
  await page.locator('#password').fill('e2e-password-123');
  await box.check();
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => sent?.setup_help ?? null, { timeout: 30_000 }).toBe(true);
});

test('first sign-in after ticking it: the admin turns setup help on, once', async ({ page }) => {
  test.skip(!isAdmin, 'only an admin can grant access');
  await db.rpc('set_support_access', { p_days: 0 });
  // As if this login had ticked the box when signing up.
  expect((await db.auth.updateUser({ data: { setup_help: true } })).error).toBeNull();
  try {
    await page.goto(`/${LOCALE}/staff/operations`);
    await expect.poll(async () => {
      const { data } = await db.from('company_support_access').select('until').eq('company_id', DEMO_COMPANY_ID);
      return (data ?? []).length;
    }, { timeout: 60_000 }).toBe(1);
    await expect.poll(async () => (await db.auth.getUser()).data.user?.user_metadata?.setup_help ?? null, { timeout: 30_000 }).toBeNull();
  } finally {
    await db.auth.updateUser({ data: { setup_help: null } });
    await db.rpc('set_support_access', { p_days: 0 });
  }
});

import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 111: staff read their company's add-ons through current_staff_company_id() (not the
// old staff_profiles.user_id match), trials end by themselves, and new companies get default
// add-ons from a trigger whose function nobody can call directly. Read-only spec.

const LOCALE = 'en';

let db: SupabaseClient;
let anon: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('staff see only their own company add-ons, with the trial column', async () => {
  const { data, error } = await db.from('company_addons').select('company_id, addon_key, enabled, trial_ends_at');
  expect(error).toBeNull();
  expect(data!.length).toBeGreaterThan(0);
  // Other companies have add-on rows too; none may be visible.
  expect(data!.every((r) => r.company_id === DEMO_COMPANY_ID)).toBe(true);
  const keys = data!.filter((r) => r.enabled).map((r) => r.addon_key);
  expect(keys).toEqual(expect.arrayContaining(['online_booking', 'digital_contracts']));
});

test('company_has_addon answers for the own company only, never for anon', async () => {
  expect((await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'digital_contracts' })).data).toBe(true);
  expect((await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'e2e_no_such_addon' })).data).toBe(false);
  expect((await db.rpc('company_has_addon', { p_company_id: '00000000-0000-4000-8000-000000000000', p_addon_key: 'online_booking' })).data).toBe(false);
  expect((await anon.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'online_booking' })).error).not.toBeNull();
});

test('anon cannot read add-ons, and nobody can call the sign-up seeding function', async () => {
  const anonRead = await anon.from('company_addons').select('addon_key');
  expect(anonRead.error !== null || (anonRead.data ?? []).length === 0).toBe(true);
  expect((await db.rpc('seed_new_company_addons')).error).not.toBeNull();
  expect((await anon.rpc('seed_new_company_addons')).error).not.toBeNull();
});

test('staff cannot start or extend a trial themselves', async () => {
  const update = await db.from('company_addons')
    .update({ trial_ends_at: new Date(Date.now() + 365 * 86_400_000).toISOString() })
    .eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(update.data ?? []).toHaveLength(0);
});

test('the Add-ons page shows Online booking as enabled, not as a trial', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/addons`);
  const card = page.getByTestId('addon-online-booking');
  await expect(card).toHaveAttribute('data-enabled', 'true', { timeout: 15_000 });
  await expect(card).toHaveAttribute('data-trial', 'false');
});

import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 101: the "Online booking" add-on. Existing companies (the Alpine demo included) got
// it grandfathered. Staff can see but never switch add-ons; the database enforces the add-on in
// the public booking functions. Read-only spec: it changes no data.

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

test('the demo company has the Online booking add-on', async () => {
  const { data, error } = await db.from('company_addons').select('enabled').eq('company_id', DEMO_COMPANY_ID).eq('addon_key', 'online_booking').single();
  expect(error).toBeNull();
  expect(data!.enabled).toBe(true);

  const mine = await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'online_booking' });
  expect(mine.data).toBe(true);
  const other = await db.rpc('company_has_addon', { p_company_id: '00000000-0000-4000-8000-000000000000', p_addon_key: 'online_booking' });
  expect(other.data).toBe(false);
});

test('staff cannot switch add-ons themselves', async () => {
  const insert = await db.from('company_addons').insert({ company_id: DEMO_COMPANY_ID, addon_key: 'e2e_fake_addon', enabled: true });
  expect(insert.error).not.toBeNull();

  const update = await db.from('company_addons').update({ enabled: false })
    .eq('company_id', DEMO_COMPANY_ID).eq('addon_key', 'online_booking').select('id');
  expect(update.data ?? []).toHaveLength(0);
  const { data } = await db.from('company_addons').select('enabled').eq('company_id', DEMO_COMPANY_ID).eq('addon_key', 'online_booking').single();
  expect(data!.enabled).toBe(true);
});

test('anonymous visitors cannot call the add-on check', async () => {
  const res = await anon.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'online_booking' });
  expect(res.error).not.toBeNull();
});

test('the Add-ons page shows Online booking as enabled, and Pricing shows no "not active" notice', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/addons`);
  const card = page.getByTestId('addon-online-booking');
  await expect(card).toHaveAttribute('data-enabled', 'true', { timeout: 15_000 });

  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('extras-catalog-link')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('pricing-addon-off')).toHaveCount(0);
});

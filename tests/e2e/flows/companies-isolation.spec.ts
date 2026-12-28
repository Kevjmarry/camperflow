import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 085: public.companies tenant isolation.
// Every write attempt targets the demo company only and writes back its current value,
// so even if a guard were missing no data would change.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let demoName: string;
let demoExtraVehicles: number | null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from('companies')
    .select('name, purchased_extra_vehicles')
    .eq('id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  demoName = data.name;
  demoExtraVehicles = data.purchased_extra_vehicles;
});

test('anon can read the company name, but no longer its phones (231: guest pages use get_guest_company_contacts with the token)', async () => {
  const { error } = await anon.from('companies').select('name').eq('id', DEMO_COMPANY_ID).maybeSingle();
  expect(error).toBeNull();
  const phones = await anon.from('companies').select('emergency_accident_phone_primary, emergency_breakdown_phone_primary').eq('id', DEMO_COMPANY_ID).maybeSingle();
  expect(phones.error, 'anon SELECT of the emergency phones should be refused (231)').not.toBeNull();
});

test('anon cannot read billing columns', async () => {
  const { data, error } = await anon.from('companies').select('stripe_customer_id').eq('id', DEMO_COMPANY_ID);
  expect(error, 'anon SELECT of stripe_customer_id should be refused').not.toBeNull();
  expect(data ?? []).toHaveLength(0);
});

test('anon cannot change or delete a company', async () => {
  const upd = await anon.from('companies').update({ name: demoName }).eq('id', DEMO_COMPANY_ID).select('id');
  expect(upd.error ?? (upd.data ?? []).length === 0, 'anon UPDATE must not touch any row').toBeTruthy();
  const del = await anon.from('companies').delete().eq('id', DEMO_COMPANY_ID).select('id');
  expect(del.error ?? (del.data ?? []).length === 0, 'anon DELETE must not touch any row').toBeTruthy();

  const { data } = await db.from('companies').select('id, name').eq('id', DEMO_COMPANY_ID).single();
  expect(data?.name).toBe(demoName);
});

test('demo staff sees only their own company', async () => {
  // Deliberately NOT filtered: RLS alone must scope it.
  const { data, error } = await db.from('companies').select('id').limit(1000);
  expect(error).toBeNull();
  expect((data ?? []).map((r) => r.id)).toEqual([DEMO_COMPANY_ID]);
});

test('demo staff can edit branding but not billing fields', async () => {
  const ok = await db.from('companies').update({ name: demoName }).eq('id', DEMO_COMPANY_ID).select('id');
  expect(ok.error).toBeNull();
  expect(ok.data ?? []).toHaveLength(1);

  const billing = await db
    .from('companies')
    .update({ purchased_extra_vehicles: demoExtraVehicles })
    .eq('id', DEMO_COMPANY_ID);
  expect(billing.error, 'staff UPDATE of a billing column should be refused').not.toBeNull();
});

test('Company settings page still loads', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  await expect(page.locator('h1, h2').first()).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/staff\/company/);
});

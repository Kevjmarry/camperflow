import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 091: anon reads only the guest-facing company_settings columns; logged-in staff
// see only their own company's settings. Read-only; Alpine demo company only.

let anon: SupabaseClient;
let db: SupabaseClient;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test('anon can read the guest columns of the demo company', async () => {
  const { data, error } = await anon
    .from('company_settings')
    .select('id, pickup_info, contact_phone, faq_items, guest_content_i18n, company_timezone')
    .eq('id', DEMO_COMPANY_ID)
    .maybeSingle();
  expect(error).toBeNull();
  expect(data?.id).toBe(DEMO_COMPANY_ID);
});

test('anon cannot read private settings columns', async () => {
  for (const col of ['widget_request_email', 'extras_catalog', 'pre_arrival_whatsapp_template']) {
    const { error } = await anon.from('company_settings').select(col).eq('id', DEMO_COMPANY_ID);
    expect(error, col).not.toBeNull();
    expect(`${error?.code} ${error?.message}`).toMatch(/42501|permission denied/i);
  }
});

test('anon cannot write settings', async () => {
  const { error } = await anon
    .from('company_settings')
    .update({ contact_phone: '+000' })
    .eq('id', DEMO_COMPANY_ID)
    .select('id');
  expect(error).not.toBeNull();
});

test('demo staff see their own settings and no other company', async () => {
  const own = await db.from('company_settings').select('id, extras_catalog').eq('id', DEMO_COMPANY_ID).maybeSingle();
  expect(own.error).toBeNull();
  expect(own.data?.id).toBe(DEMO_COMPANY_ID);

  const others = await db.from('company_settings').select('id').neq('id', DEMO_COMPANY_ID);
  expect(others.error).toBeNull();
  expect(others.data ?? []).toHaveLength(0);
});

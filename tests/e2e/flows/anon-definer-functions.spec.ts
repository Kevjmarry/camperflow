import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migrations 089 + 090: anonymous visitors and logged-in staff cannot call internal
// SECURITY DEFINER functions; staff keep the few that database triggers rely on. All ids are random or Alpine demo, so nothing real is touched
// (and anon calls are refused before the function body runs).

const RANDOM_ID = '22222222-2222-4222-8222-222222222222';

let anon: SupabaseClient;
let db: SupabaseClient;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

const refused = (error: { code?: string; message?: string } | null) => {
  expect(error).not.toBeNull();
  expect(`${error?.code} ${error?.message}`).toMatch(/42501|permission denied/i);
};

test('anon cannot call internal functions that change data', async () => {
  refused((await anon.rpc('resolve_vehicle_issue', { p_issue_id: RANDOM_ID })).error);
  refused((await anon.rpc('reopen_vehicle_issue', { p_issue_id: RANDOM_ID })).error);
  refused((await anon.rpc('refresh_demo_company', { p_company_id: RANDOM_ID })).error);
  refused((await anon.rpc('provision_default_checklist_templates', { p_company_id: RANDOM_ID })).error);
  refused(
    (
      await anon.rpc('create_vehicle_issue_from_checklist_flag', {
        p_company_id: RANDOM_ID,
        p_vehicle_id: RANDOM_ID,
        p_booking_id: RANDOM_ID,
        p_checklist_instance_id: RANDOM_ID,
        p_title: 'e2e',
        p_description: 'e2e',
        p_severity: 'low',
        p_blocking: false,
      })
    ).error,
  );
  refused((await anon.rpc('vehicle_is_ready', { p_vehicle_id: RANDOM_ID })).error);
});

test('logged-in staff cannot call them either (migration 090)', async () => {
  refused((await db.rpc('resolve_vehicle_issue', { p_issue_id: RANDOM_ID })).error);
  refused((await db.rpc('reopen_vehicle_issue', { p_issue_id: RANDOM_ID })).error);
  refused((await db.rpc('refresh_demo_company', { p_company_id: RANDOM_ID })).error);
  refused((await db.rpc('provision_default_checklist_templates', { p_company_id: RANDOM_ID })).error);
  refused((await db.rpc('vehicle_is_ready', { p_vehicle_id: RANDOM_ID })).error);
});

test('logged-in demo staff can still call the functions triggers rely on', async () => {
  const { data: vehicle, error: vErr } = await db
    .from('vehicles')
    .select('id')
    .eq('company_id', DEMO_COMPANY_ID)
    .limit(1)
    .single();
  if (vErr) throw vErr;
  const { error } = await db.rpc('fn_calculate_vehicle_status', { p_vehicle_id: vehicle.id });
  expect(error).toBeNull();
});

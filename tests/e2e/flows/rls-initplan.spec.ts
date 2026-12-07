import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 140 rewrote the policies that called auth.uid() / auth.jwt() / auth.role() per row
// to call them once per query, (SELECT auth.uid()) (Performance Advisor). Access must be exactly
// as before: staff still see their own company's rows and their own profile, and anonymous
// visitors see none of it. Read-only, demo company only.

const TABLES = ['bookings', 'vehicles', 'checklist_templates', 'checklist_instances'] as const;

test('staff still read their own company and their own profile', async () => {
  const { client: db, userId } = await demoStaffClient(); // aborts unless the user is in the demo company

  for (const table of TABLES) {
    const { data, error } = await db.from(table).select('id, company_id').limit(50);
    expect(error, table).toBeNull();
    expect(data!.length, `${table}: own rows`).toBeGreaterThan(0);
    // System templates may have no company; anything with a company must be ours.
    expect(data!.every((r) => r.company_id === null || r.company_id === DEMO_COMPANY_ID), `${table}: only own company`).toBe(true);
  }

  const { data: me, error } = await db.from('staff_profiles').select('auth_user_id, company_id').eq('auth_user_id', userId).single();
  expect(error).toBeNull();
  expect(me!.company_id).toBe(DEMO_COMPANY_ID);

  const issues = await db.from('vehicle_issues').select('id').limit(1);
  expect(issues.error).toBeNull();
});

test('anonymous visitors still read none of it', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // checklist_templates left out: anon may read guest templates (accepted, CLAUDE.md roadmap 3).
  for (const table of ['bookings', 'vehicles', 'checklist_instances', 'staff_profiles', 'vehicle_issues', 'checklist_events', 'issue_flags'] as const) {
    const { data } = await anon.from(table).select('id').limit(1);
    expect(data ?? [], `${table}: anon`).toHaveLength(0);
  }
});

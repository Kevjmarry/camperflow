import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 092: nobody can add checklist items without the staff (own company) rule;
// new bookings still get their checklist items. Throwaway Alpine demo booking.

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db);
});

test('a new booking still gets its checklist items', async () => {
  for (const instanceId of [tb.handoverId, tb.returnId]) {
    const { count, error } = await db
      .from('checklist_instance_items')
      .select('id', { count: 'exact', head: true })
      .eq('instance_id', instanceId);
    expect(error).toBeNull();
    expect(count ?? 0).toBeGreaterThan(0);
  }
});

test('anon cannot add checklist items', async () => {
  const { error } = await anon
    .from('checklist_instance_items')
    .insert({ instance_id: tb.handoverId, checked: false })
    .select('id');
  expect(error).not.toBeNull();
  expect(`${error?.code} ${error?.message}`).toMatch(/42501|permission denied|row-level security/i);
});

test('anon cannot change checklist templates', async () => {
  const { error } = await anon
    .from('checklist_templates')
    .update({ name: 'e2e anon update' })
    .eq('id', '22222222-2222-4222-8222-222222222222')
    .select('id');
  expect(error).not.toBeNull();
});

import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 138 pins search_path on the trigger/helper functions the Supabase Advisor listed.
// This runs the booking lifecycle that fires most of them (checklist provisioning, template items
// copied into instances, updated_at, vehicle status sync, clean-up on un-confirm) and checks they
// still work. Demo companies only; the test booking is deleted afterwards.

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('booking triggers still run after search_path was pinned', async () => {
  tb = await createTestBooking(db); // confirmed → checklists are provisioned by triggers

  const { data: instances, error } = await db.from('checklist_instances')
    .select('id, checklist_type').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(error, error?.message).toBeNull();
  expect((instances ?? []).length, 'checklists provisioned for a confirmed booking').toBeGreaterThan(0);

  const items = await db.from('checklist_instance_items').select('id', { count: 'exact', head: true })
    .in('instance_id', instances!.map((i) => i.id));
  expect(items.error, items.error?.message).toBeNull();
  expect(items.count ?? 0, 'template items copied into the checklists').toBeGreaterThan(0);

  const before = await db.from('bookings').select('updated_at').eq('id', tb.bookingId).single();
  await new Promise((r) => setTimeout(r, 1100));
  const upd = await db.from('bookings').update({ notes: `E2E search_path ${Date.now()}` })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).select('updated_at').single();
  expect(upd.error, upd.error?.message).toBeNull();
  expect(Date.parse(upd.data!.updated_at as string)).toBeGreaterThan(Date.parse(before.data!.updated_at as string));

  // Cancelling fires the status sync / clean-up triggers.
  const cancel = await db.from('bookings').update({ status: 'cancelled' })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).select('status').single();
  expect(cancel.error, cancel.error?.message).toBeNull();
  expect(cancel.data!.status).toBe('cancelled');
});

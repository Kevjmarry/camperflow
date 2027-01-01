import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 238 + app (Kevin 2026-12-31, Fable audit group D): checklists follow the booking.
// A handover can't be completed on a cancelled booking, the Vehicle condition page doesn't list a
// cancelled booking's checklists, and a completed checklist keeps its van when the booking's van
// changes. Demo companies only; bookings are dated in 2096 and deleted afterwards.

const LOCALE = 'en';
const DAY = 86_400_000;
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * DAY;
const at = (offset: number, hour = 12) => new Date(BASE + offset * DAY + hour * 3_600_000);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
const made: TestBooking[] = [];

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
});

test.afterAll(async () => {
  for (const tb of made) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
});

async function booking(offset: number): Promise<TestBooking> {
  const tb = await createTestBooking(db, { pickupAt: at(offset, 15), returnAt: at(offset + 4, 10) });
  made.push(tb);
  return tb;
}
async function startChecklist(id: string) {
  const r = await db.from('checklist_instances').update({ status: 'in_progress', started_at: new Date().toISOString() })
    .eq('id', id).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(r.error).toBeNull();
  expect(r.data?.length).toBe(1);
}
async function cancel(bookingId: string) {
  const r = await db.from('bookings').update({ status: 'cancelled' }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(r.error).toBeNull();
}

test('D1: a handover cannot be completed on a cancelled booking (booking_not_active)', async () => {
  const tb = await booking(0);
  await startChecklist(tb.handoverId);
  await cancel(tb.bookingId);
  const { data: still } = await db.from('checklist_instances').select('id, status').eq('id', tb.handoverId).maybeSingle();
  expect(still, 'a started checklist stays after the cancel').not.toBeNull();
  const done = await db.from('checklist_instances')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('id', tb.handoverId).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(done.error?.message ?? '').toContain('booking_not_active');
  const { data: after } = await db.from('checklist_instances').select('status').eq('id', tb.handoverId).single();
  expect(after?.status).not.toBe('completed');
});

test('D2: Vehicle condition does not list a cancelled booking\'s checklist (a live one is listed)', async ({ page }) => {
  const live = await booking(10);
  const gone = await booking(20);
  // Started checklists count as "due now" whatever their date, so both would be listed before 238.
  await startChecklist(live.handoverId);
  await startChecklist(gone.handoverId);
  await cancel(gone.bookingId);
  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByTestId('condition-summary')).toBeVisible({ timeout: 60_000 });
  // A started checklist is listed under "To do now"; the per-van list below is folded when that has rows.
  await expect(page.getByTestId(`condition-now-check-${live.handoverId}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(`condition-now-check-${gone.handoverId}`)).toHaveCount(0);
  await expect(page.getByTestId(`condition-check-${live.handoverId}`)).toHaveCount(1);
  await expect(page.getByTestId(`condition-check-${gone.handoverId}`)).toHaveCount(0);
});

test('D3: a completed checklist keeps its van when the booking moves to another van', async () => {
  const tb = await booking(30);
  const { data: b } = await db.from('bookings').select('vehicle_id, pickup_at, return_at').eq('id', tb.bookingId).single();
  test.skip(!b?.vehicle_id, 'no free demo van for these dates');
  // The live DB provisions booking checklists without a van (023's copy trigger isn't live, found
  // 2027-01-01), so give the handover the booking's van first: the rule under test is that a
  // completed checklist keeps whatever van it was done on.
  const setVan = await db.from('checklist_instances').update({ vehicle_id: b!.vehicle_id })
    .eq('id', tb.handoverId).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(setVan.error).toBeNull();
  const done = await db.from('checklist_instances')
    .update({ status: 'completed', started_at: new Date().toISOString(), completed_at: new Date().toISOString() })
    .eq('id', tb.handoverId).eq('company_id', DEMO_COMPANY_ID).select('id, vehicle_id');
  expect(done.error).toBeNull();
  const vanBefore = (done.data?.[0] as { vehicle_id: string | null } | undefined)?.vehicle_id ?? b!.vehicle_id;

  // Another active demo van that is free at these times.
  const { data: vans } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active');
  const { data: busy } = await db.from('bookings').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID)
    .not('status', 'in', '(draft,cancelled)').lt('pickup_at', b!.return_at as string).gt('return_at', b!.pickup_at as string);
  const taken = new Set((busy ?? []).map((x) => x.vehicle_id as string | null));
  const other = (vans ?? []).map((v) => v.id as string).find((id) => id !== b!.vehicle_id && !taken.has(id));
  test.skip(!other, 'the demo company needs a second free van');

  const moved = await db.from('bookings').update({ vehicle_id: other }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(moved.error).toBeNull();
  const { data: handover } = await db.from('checklist_instances').select('vehicle_id').eq('id', tb.handoverId).single();
  expect(handover?.vehicle_id).toBe(vanBefore);
});

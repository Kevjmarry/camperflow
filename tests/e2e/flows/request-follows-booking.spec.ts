import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Migration 236 (Kevin 2026-12-31): an approved request follows its booking. Deleting or
// cancelling the booking cancels the request, so the widget stops showing its dates as booked
// and a new request for the same dates is accepted (Epic: Fiat Ducato 6-13 Mar 2027).
// Demo companies only; requests are dated in 2098 with Resend test inboxes (no real e-mail).

const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Follow-${RUN}`;
const BASE = Date.UTC(2098, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
const bookingIds: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: settings!.widget_public_enabled, booking_requests_enabled: settings!.booking_requests_enabled };
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: vehicles } = await q;
  expect(vehicles?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  termsId = await demoTermsId(db);
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `${GUEST}%`);
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function submit(pickup: string, ret: string, tag: string) {
  return anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: pickup, p_return_date: ret,
    p_guest_name: GUEST, p_guest_email: inbox(tag), p_locale: 'en', p_estimated_total: 200,
    p_terms_document_id: termsId,
  });
}
async function approved(pickup: string, ret: string, tag: string) {
  const { data, error } = await submit(pickup, ret, tag);
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  const requestId = (data as { id: string }).id;
  const res = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 100, p_note: null });
  expect(res.error).toBeNull();
  expect(res.data).toMatchObject({ ok: true });
  const bookingId = (res.data as { booking_id: string }).booking_id;
  bookingIds.push(bookingId);
  return { requestId, bookingId };
}
const status = async (id: string) => (await db.from('booking_requests').select('status').eq('id', id).single()).data?.status;
const held = async () => {
  const { data, error } = await anon.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  return ((data as { held?: { vehicle_id: string; pickup_date: string }[] } | null)?.held ?? [])
    .filter((h) => h.vehicle_id === vehicleId).map((h) => h.pickup_date);
};

test('deleting an approved booking cancels its request: the dates are free again', async () => {
  const { requestId, bookingId } = await approved(d(0), d(4), 'del');
  const del = await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(del.error).toBeNull();
  expect(await status(requestId)).toBe('cancelled');
  expect(await held()).not.toContain(d(0));
  // A guest can ask for the same dates again (the open-request rule no longer blocks them).
  const again = await submit(d(0), d(4), 'again');
  expect(again.error).toBeNull();
  expect(again.data).toMatchObject({ ok: true });
});

test('cancelling an approved booking cancels its request', async () => {
  const { requestId, bookingId } = await approved(d(20), d(24), 'cancel');
  const upd = await db.from('bookings').update({ status: 'cancelled' }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).toBeNull();
  expect(await status(requestId)).toBe('cancelled');
  expect(await held()).not.toContain(d(20));
});

test('a booking that stays live keeps its request and its dates held', async () => {
  const { requestId, bookingId } = await approved(d(40), d(44), 'keep');
  const upd = await db.from('bookings').update({ notes: `E2E ${RUN}` }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).toBeNull();
  expect(await status(requestId)).toBe('confirmed');
  // 237: the live booking holds the dates (not the approved request): asking for them is refused.
  const again = await submit(d(40), d(44), 'keep-again');
  expect(again.data).toMatchObject({ ok: false, error: 'dates_taken' });
});

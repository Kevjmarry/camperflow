import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openBookingActions } from '../fixtures/booking-page';
import { diffLines, type SavedLine, type BookingExtraLine } from '../../../lib/booking/bookingExtras';
import { blockEndToDay } from '../../../lib/widget/availability';

// Migration 237 + app (Kevin 2026-12-31): bookings and what was made from them stay in step.
// Found by the "undo" audit after the Ducato case (236). Demo companies only; requests are dated in
// 2097 with Resend test inboxes (no real e-mail); payments use the demo IBAN, no money moves.

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Step-${RUN}`;
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * DAY;
const d = (offset: number) => new Date(BASE + offset * DAY).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;
const SETTINGS = 'widget_public_enabled, booking_requests_enabled, payments_enabled, payment_iban';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
const bookingIds: string[] = [];
const blockIds: string[] = [];
const testBookings: TestBooking[] = [];
let original: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings, error } = await db.from('company_settings').select(`${SETTINGS}, widget_vehicle_ids`).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const { widget_vehicle_ids: listed, ...keep } = settings as Record<string, unknown>;
  original = keep;
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (Array.isArray(listed) && listed.length) q = q.in('id', listed as string[]);
  const { data: vehicles } = await q;
  expect(vehicles?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  termsId = await demoTermsId(db);
  const on = await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, payments_enabled: true,
    payment_iban: (settings as { payment_iban?: string | null }).payment_iban || 'SK3112000000198742637541',
  }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `${GUEST}%`);
  for (const id of blockIds) await db.from('vehicle_blocks').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  for (const id of [...bookingIds, ...testBookings.map((t) => t.bookingId)]) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
});

async function submit(pickup: string, ret: string, tag: string) {
  return anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: pickup, p_return_date: ret,
    p_guest_name: GUEST, p_guest_email: inbox(tag), p_locale: 'en', p_estimated_total: 200, p_terms_document_id: termsId,
  });
}
async function pending(pickup: string, ret: string, tag: string): Promise<string> {
  const { data, error } = await submit(pickup, ret, tag);
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  return (data as { id: string }).id;
}
async function approved(pickup: string, ret: string, tag: string) {
  const requestId = await pending(pickup, ret, tag);
  const res = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
  expect(res.error).toBeNull();
  expect(res.data).toMatchObject({ ok: true });
  const bookingId = (res.data as { booking_id: string }).booking_id;
  bookingIds.push(bookingId);
  return { requestId, bookingId };
}
const reqStatus = async (id: string) => (await db.from('booking_requests').select('status').eq('id', id).single()).data?.status;
const held = async () => {
  const { data, error } = await anon.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  return ((data as { held?: { vehicle_id: string; pickup_date: string }[] } | null)?.held ?? [])
    .filter((h) => h.vehicle_id === vehicleId).map((h) => h.pickup_date);
};
const payment = async (bookingId: string, kind: string, amount: number) => {
  const { data, error } = await db.rpc('create_payment_request', { p_booking_id: bookingId, p_kind: kind, p_amount: amount, p_due_date: null, p_method: 'transfer', p_note: null });
  expect(error).toBeNull();
  return (data as { id: string }).id;
};
const payStatus = async (id: string) => (await db.from('booking_payments').select('status').eq('id', id).single()).data?.status;

// ── C. Dates ────────────────────────────────────────────────────────────────
test('C1: a moved approved booking frees its old dates (the booking holds the new ones)', async () => {
  const { requestId, bookingId } = await approved(d(0), d(4), 'move');
  expect(await held()).not.toContain(d(0)); // approved: the booking holds the dates, not the request
  const { data: b } = await db.from('bookings').select('pickup_at, return_at').eq('id', bookingId).single();
  const shift = (iso: string) => new Date(Date.parse(iso) + 10 * DAY).toISOString();
  const upd = await db.from('bookings').update({ pickup_at: shift(b!.pickup_at as string), return_at: shift(b!.return_at as string) })
    .eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).toBeNull();
  expect(await reqStatus(requestId)).toBe('confirmed');
  const again = await submit(d(0), d(4), 'old-dates');
  expect(again.error).toBeNull();
  expect(again.data).toMatchObject({ ok: true }); // the old dates can be asked for again
  const clash = await submit(d(10), d(14), 'new-dates');
  expect(clash.data).toMatchObject({ ok: false, error: 'dates_taken' }); // the new dates are taken
});

test('C2: approving over a booking that returns late on the pickup day says "dates taken", not an error', async () => {
  const requestId = await pending(d(30), d(34), 'late');
  // A staff booking on the same van that returns at about 21:00 on the request's pickup day.
  const ins = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `E2E-${RUN}-late`, status: 'confirmed', vehicle_id: vehicleId,
    pickup_at: `${d(27)}T08:00:00Z`, return_at: `${d(30)}T20:00:00Z`, customer_name: 'E2E Test Customer', customer_phone: '+000000000',
  }).select('id').single();
  expect(ins.error).toBeNull();
  bookingIds.push(ins.data!.id as string);
  const res = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
  expect(res.error).toBeNull();
  expect(res.data).toMatchObject({ ok: false, error: 'dates_taken' });
  expect(await reqStatus(requestId)).toBe('pending');
});

test('C3: approving over blocked dates (closed, iCal) says "dates taken"', async () => {
  const requestId = await pending(d(50), d(54), 'block');
  const ins = await db.from('vehicle_blocks').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, source_type: 'manual', source_booking_id: `manual_e2e_${RUN}`,
    label: 'E2E Closed', block_type: 'unavailable', start_at: `${d(51)}T00:00:00Z`, end_at: `${d(52)}T00:00:00Z`,
  }).select('id').single();
  expect(ins.error).toBeNull();
  blockIds.push(ins.data!.id as string);
  const res = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
  expect(res.data).toMatchObject({ ok: false, error: 'dates_taken' });
});

// ── E. Un-cancel ────────────────────────────────────────────────────────────
test('E: un-cancelling a booking puts its request back to approved', async () => {
  const { requestId, bookingId } = await approved(d(70), d(74), 'uncancel');
  expect((await db.from('bookings').update({ status: 'cancelled' }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await reqStatus(requestId)).toBe('cancelled');
  expect((await db.from('bookings').update({ status: 'confirmed' }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await reqStatus(requestId)).toBe('confirmed');
});

// ── A. Money ────────────────────────────────────────────────────────────────
test('A1: making a booking a special arrangement cancels its unpaid normal-price requests', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const bal = await payment(tb.bookingId, 'balance', 400);
  const dep = await payment(tb.bookingId, 'deposit', 300);
  expect((await db.from('bookings').update({ free_stay: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await payStatus(bal)).toBe('cancelled');
  expect(await payStatus(dep)).toBe('cancelled'); // no deposit asked for on this arrangement
});

test('A2: a cancelled booking asks the guest for nothing, even with a part-paid request', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const first = await payment(tb.bookingId, 'first', 300);
  expect((await db.rpc('update_payment', { p_payment_id: first, p_action: 'received', p_amount: 100, p_due_date: null, p_method: null, p_path: null })).error).toBeNull();
  expect(await payStatus(first)).toBe('partly_paid');
  expect((await db.from('bookings').update({ status: 'cancelled' }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const { data: b } = await db.from('bookings').select('booking_number, guest_access_token').eq('id', tb.bookingId).single();
  const { data, error } = await anon.rpc('get_guest_payments', { p_code: b!.booking_number, p_token: b!.guest_access_token });
  expect(error).toBeNull();
  expect(data).toMatchObject({ booking_cancelled: true, bank: null, card: null });
});

test('A3: a booking with money received cannot be deleted; staff are told to cancel it', async ({ page }) => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const first = await payment(tb.bookingId, 'first', 200);
  expect((await db.rpc('update_payment', { p_payment_id: first, p_action: 'received', p_amount: 200, p_due_date: null, p_method: null, p_path: null })).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await openBookingActions(page); // Usability PR 4: Delete is at the bottom of the More menu
  await page.getByTestId('booking-delete').click();
  await expect(page.getByTestId('booking-detail-error')).toContainText('This booking has payments received or guest reports', { timeout: 30_000 });
  expect((await db.from('bookings').select('id').eq('id', tb.bookingId)).data?.length).toBe(1);
});

// ── B. Prices after a change ────────────────────────────────────────────────
test('B2: moving an approved booking stops its old request price setting the total, and says so', async ({ page }) => {
  const { bookingId } = await approved(d(90), d(94), 'price');
  await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
  await page.getByTestId('booking-action-edit').click();
  const ret = page.locator('#return_at');
  await expect(ret).toBeVisible({ timeout: 30_000 });
  const current = await ret.inputValue();
  const later = new Date(Date.parse(`${current.slice(0, 10)}T00:00:00Z`) + 2 * DAY).toISOString().slice(0, 10);
  await ret.fill(`${later}${current.slice(10)}`);
  // The edit form needs a phone; a test request may have come without one.
  const phone = page.locator('#customer_phone');
  if (await phone.count() && !(await phone.inputValue())) await phone.fill('+421900123456');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('booking-after-change').filter({ hasText: 'approved request price' })).toBeVisible({ timeout: 30_000 });
  const { data } = await db.from('bookings').select('staff_metadata').eq('id', bookingId).single();
  const br = (data!.staff_metadata as { booking_request?: Record<string, unknown> }).booking_request!;
  expect(br.final_price).toBeNull();
  expect(Number(br.final_price_before_change)).toBe(500);
});

// ── D. Messages ─────────────────────────────────────────────────────────────
test('D3: moving the pickup to another day lets the pickup reminder go again', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const { data: b } = await db.from('bookings').select('pickup_at').eq('id', tb.bookingId).single();
  expect((await db.from('bookings').update({ pickup_reminder_sent_at: new Date().toISOString() }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const later = new Date(Date.parse(b!.pickup_at as string) + DAY).toISOString();
  expect((await db.from('bookings').update({ pickup_at: later }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const { data: after } = await db.from('bookings').select('pickup_reminder_sent_at').eq('id', tb.bookingId).single();
  expect(after!.pickup_reminder_sent_at).toBeNull();
});

// ── B1 / C4 rules (pure) ────────────────────────────────────────────────────
test('B1: a longer stay re-prices a saved line; the same stay keeps its saved price', () => {
  const line: BookingExtraLine = { kind: 'extra', charge_id: 'c1', catalog_extra_id: 'x1', name_i18n: null, quantity: 1, included_quantity: 0,
    extra_units: null, persons: null, calc: 'per_unit', unit_amount: 10, vat_rate: null, calculated_amount: 30, sort_order: 0, stay_units: 3 };
  const saved: SavedLine = { ...line, id: 'l1', override_amount: null, override_reason: null, override_at: null, amount: 30 };
  expect(diffLines([saved], [{ ...line, calculated_amount: 60, stay_units: 6 }]).update).toEqual([
    expect.objectContaining({ id: 'l1', patch: expect.objectContaining({ calculated_amount: 60, stay_units: 6 }) })]);
  expect(diffLines([saved], [{ ...line, calculated_amount: 35 }]).update).toEqual([]); // price list changed, same stay: kept
  expect(diffLines([{ ...saved, stay_units: null }], [{ ...line, calculated_amount: 60, stay_units: 6 }]).update).toEqual([]); // saved before 237
});

test('C4: a block takes every day it touches, as the request check counts it', () => {
  expect(blockEndToDay('2027-03-10T11:00:00Z', 'Europe/Bratislava')).toBe('2027-03-10T23:00:00.000Z'); // until 12:00 -> whole day
  expect(blockEndToDay('2027-03-10T23:00:00Z', 'Europe/Bratislava')).toBe('2027-03-10T23:00:00.000Z'); // at midnight: as it is
  expect(blockEndToDay('2027-03-28T12:00:00Z', 'Europe/Bratislava')).toBe('2027-03-28T22:00:00.000Z'); // clock-change day
});

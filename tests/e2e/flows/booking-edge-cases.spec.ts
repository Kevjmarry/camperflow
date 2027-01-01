import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openBookingActions } from '../fixtures/booking-page';
import { bookingTotal } from '../../../lib/finance/bookingTotal';

// Migration 238 + app (Kevin 2026-12-31): booking edge cases from the Fable audit (groups A-E).
// Demo companies only. Requests are dated in 2094 with Resend test inboxes (no real e-mail);
// payments use the demo IBAN and no money moves; a van marked sold is set back at once.

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Edge-${RUN}`;
const BASE = Date.UTC(2094, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * DAY;
const d = (offset: number) => new Date(BASE + offset * DAY).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;
const SETTINGS = 'widget_public_enabled, booking_requests_enabled, payments_enabled, payment_iban, vouchers_enabled, voucher_min_amount, voucher_validity_months, voucher_vat_mode, payment_own_invoice';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
let extraId = '';
let chargeId = '';
const bookingIds: string[] = [];
const testBookings: TestBooking[] = [];
let original: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings, error } = await db.from('company_settings').select(`${SETTINGS}, widget_vehicle_ids`).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const { widget_vehicle_ids: listed, ...keep } = settings as Record<string, unknown>;
  original = keep;
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (Array.isArray(listed) && listed.length) q = q.in('id', listed as string[]);
  const { data: vehicles } = await q;
  expect(vehicles?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  termsId = await demoTermsId(db);
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, payments_enabled: true,
    payment_iban: (settings as { payment_iban?: string | null }).payment_iban || 'SK3112000000198742637541',
    vouchers_enabled: true, voucher_min_amount: 100, voucher_validity_months: 12, voucher_vat_mode: 'multi', payment_own_invoice: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `${GUEST}%`);
  for (const id of [...bookingIds, ...testBookings.map((t) => t.bookingId)]) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  const { data: mine } = await db.from('vouchers').select('id').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', GUEST);
  for (const v of mine ?? []) {
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'cancel' });
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'delete' });
  }
  if (chargeId) await db.from('booking_charges').delete().eq('id', chargeId).eq('company_id', DEMO_COMPANY_ID);
  if (extraId) await db.from('extras').delete().eq('id', extraId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
});

async function draftBooking(start: string, end: string, tag: string, vehicle: string | null = null) {
  const ins = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `E2E-${RUN}-${tag}`, status: 'draft', vehicle_id: vehicle,
    pickup_at: start, return_at: end, customer_name: 'E2E Test Customer', customer_phone: '+000000000',
  }).select('id').single();
  expect(ins.error).toBeNull();
  bookingIds.push(ins.data!.id as string);
  return ins.data!.id as string;
}
const payment = async (bookingId: string, kind: string, amount: number) => {
  const { data, error } = await db.rpc('create_payment_request', { p_booking_id: bookingId, p_kind: kind, p_amount: amount, p_due_date: null, p_method: 'transfer', p_note: null });
  expect(error).toBeNull();
  return (data as { id: string }).id;
};
const payRow = async (id: string) => (await db.from('booking_payments').select('status, refund_status').eq('id', id).single()).data;
const setStatus = (id: string, status: string) => db.from('bookings').update({ status }).eq('id', id).eq('company_id', DEMO_COMPANY_ID);

// ── A. Serious ──────────────────────────────────────────────────────────────
test('A2: moving a booking onto dates where a counted extra is used up drops its hold', async () => {
  const x = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, item_type: 'counted', stock_quantity: 1, name_i18n: { en: `E2E-Edge-X-${RUN}` } }).select('id').single();
  expect(x.error).toBeNull();
  extraId = x.data!.id as string;
  const c = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: extraId, name_i18n: { en: `E2E-Edge-charge-${RUN}` }, calc: 'per_booking', amount: 10, max_quantity: 5, active: true,
  }).select('id').single();
  expect(c.error).toBeNull();
  chargeId = c.data!.id as string;
  const a = await draftBooking(`${d(0)}T15:00:00Z`, `${d(4)}T08:00:00Z`, 'stock-a');
  const b = await draftBooking(`${d(10)}T15:00:00Z`, `${d(14)}T08:00:00Z`, 'stock-b');
  for (const id of [a, b]) {
    const r = await db.rpc('reserve_booking_equipment', { p_booking_id: id, p_extras: { [extraId]: 1 }, p_package_id: null, p_package_skip: [], p_adults: 1, p_children: 0, p_override_reason: null });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ ok: true });
  }
  const moved = await db.from('bookings').update({ pickup_at: `${d(1)}T15:00:00Z`, return_at: `${d(5)}T08:00:00Z` }).eq('id', b).eq('company_id', DEMO_COMPANY_ID);
  expect(moved.error).toBeNull();
  const holds = async (id: string) => (await db.from('equipment_holds').select('id').eq('company_id', DEMO_COMPANY_ID).eq('booking_id', id)).data ?? [];
  expect(await holds(a)).toHaveLength(1); // the first booking keeps the only one
  expect(await holds(b)).toHaveLength(0); // the moved one is no longer reserved
});

test('A4: a cancelled booking cannot be set back to active on a van marked sold', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const { data: bk } = await db.from('bookings').select('vehicle_id').eq('id', tb.bookingId).single();
  const van = bk!.vehicle_id as string;
  expect((await setStatus(tb.bookingId, 'cancelled')).error).toBeNull();
  expect((await db.from('vehicles').update({ lifecycle_status: 'sold' }).eq('id', van).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  try {
    const back = await setStatus(tb.bookingId, 'confirmed');
    expect(back.error?.message ?? '').toContain('vehicle_inactive');
  } finally {
    expect((await db.from('vehicles').update({ lifecycle_status: 'active' }).eq('id', van).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  }
});

test('A5: the request discount stays in the total when the booking has saved lines', () => {
  // Rental 500, saved extras 50, the request's 10% code (-50): 500, as before the move.
  expect(bookingTotal({ rental: 500, savedLinesTotal: 50, requestDiscount: 50 })).toMatchObject({ amount: 500, source: 'lines' });
  // Never more than the rental.
  expect(bookingTotal({ rental: 100, savedLinesTotal: 20, requestDiscount: 500 })).toMatchObject({ amount: 20, source: 'lines' });
  expect(bookingTotal({ rental: 500, savedLinesTotal: 50 })).toMatchObject({ amount: 550, source: 'lines' });
});

test('A6: moving a booking with an agreed price says the price did not change by itself', async ({ page }) => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  expect((await db.from('bookings').update({ agreed_price: 777 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await page.getByTestId('booking-action-edit').click();
  const ret = page.locator('#return_at');
  await expect(ret).toBeVisible({ timeout: 30_000 });
  const current = await ret.inputValue();
  const later = new Date(Date.parse(`${current.slice(0, 10)}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  await ret.fill(`${later}${current.slice(10)}`);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('booking-after-change').filter({ hasText: 'agreed price (777)' })).toBeVisible({ timeout: 30_000 });
});

// ── B. Money ────────────────────────────────────────────────────────────────
test('B1: cancelling a booking gives its voucher back', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  expect((await db.from('bookings').update({ agreed_price: 1000 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const created = await db.rpc('create_voucher', { p_amount: 200, p_buyer_name: GUEST, p_buyer_email: inbox('voucher'), p_delivery: 'post', p_postal_address: 'Test 1, Bratislava' });
  expect(created.error).toBeNull();
  expect((await db.rpc('update_voucher', { p_voucher_id: created.data.id, p_action: 'paid', p_method: 'cash' })).error).toBeNull();
  expect((await db.rpc('redeem_voucher', { p_booking_id: tb.bookingId, p_code: created.data.code, p_amount: 50 })).error).toBeNull();
  const { data: used } = await db.from('booking_payments').select('id, status').eq('booking_id', tb.bookingId).eq('kind', 'voucher').single();
  expect(used!.status).not.toBe('cancelled');
  expect((await setStatus(tb.bookingId, 'cancelled')).error).toBeNull();
  expect((await payRow(used!.id as string))?.status).toBe('cancelled');
});

test('B2: paid rental money of a cancelled booking can be marked for refund and refunded', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const first = await payment(tb.bookingId, 'first', 200);
  expect((await db.rpc('update_payment', { p_payment_id: first, p_action: 'received', p_amount: 200, p_due_date: null, p_method: null, p_path: null })).error).toBeNull();
  // Not while the booking is live.
  const early = await db.rpc('update_payment', { p_payment_id: first, p_action: 'refund_due', p_amount: null, p_due_date: null, p_method: null, p_path: null });
  expect(early.error?.message ?? '').toContain('not_a_paid_deposit');
  expect((await setStatus(tb.bookingId, 'cancelled')).error).toBeNull();
  expect((await db.rpc('update_payment', { p_payment_id: first, p_action: 'refund_due', p_amount: null, p_due_date: null, p_method: null, p_path: null })).error).toBeNull();
  expect((await payRow(first))?.refund_status).toBe('to_refund');
  expect((await db.rpc('update_payment', { p_payment_id: first, p_action: 'refunded', p_amount: 150, p_due_date: null, p_method: null, p_path: null })).error).toBeNull();
  expect((await payRow(first))?.refund_status).toBe('refunded');
});

test('B5: the guest page does not get the old price kept after a date change', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const patch = await db.rpc('patch_booking_staff_meta_keys', {
    p_booking_id: tb.bookingId, p_patch: { booking_request: { final_price: null, final_price_before_change: 900 } },
  });
  expect(patch.error).toBeNull();
  const { data: b } = await db.from('bookings').select('booking_number, guest_access_token').eq('id', tb.bookingId).single();
  const { data, error } = await anon.rpc('get_guest_booking', { p_code: b!.booking_number, p_token: b!.guest_access_token });
  expect(error).toBeNull();
  const row = (Array.isArray(data) ? data[0] : data) as { staff_metadata?: { booking_request?: Record<string, unknown> } };
  expect(row.staff_metadata?.booking_request ?? {}).not.toHaveProperty('final_price_before_change');
});

// ── C. Reminders ────────────────────────────────────────────────────────────
test('C2: moving the pickup or return to another day resets the WhatsApp "sent" ticks', async () => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const { data: b } = await db.from('bookings').select('pickup_at, return_at').eq('id', tb.bookingId).single();
  expect((await db.from('bookings').update({ prearrival_whatsapp_sent: true, return_whatsapp_sent: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const later = (iso: string) => new Date(Date.parse(iso) + DAY).toISOString();
  expect((await db.from('bookings').update({ return_at: later(b!.return_at as string) }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  let { data: after } = await db.from('bookings').select('prearrival_whatsapp_sent, return_whatsapp_sent').eq('id', tb.bookingId).single();
  expect(after).toMatchObject({ prearrival_whatsapp_sent: true, return_whatsapp_sent: null });
  expect((await db.from('bookings').update({ pickup_at: later(b!.pickup_at as string) }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  ({ data: after } = await db.from('bookings').select('prearrival_whatsapp_sent, return_whatsapp_sent').eq('id', tb.bookingId).single());
  expect(after!.prearrival_whatsapp_sent).toBeNull();
});

// ── D. Operations ───────────────────────────────────────────────────────────
test('D: a booking with a started checklist cannot be deleted', async ({ page }) => {
  const tb = await createTestBooking(db);
  testBookings.push(tb);
  const { data: ci } = await db.from('checklist_instances').select('id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).limit(1);
  expect(ci?.length, 'the test booking has checklists').toBe(1);
  expect((await db.from('checklist_instances').update({ status: 'in_progress' }).eq('id', ci![0].id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await openBookingActions(page); // Usability PR 4: Delete is at the bottom of the More menu
  await page.getByTestId('booking-delete').click();
  await expect(page.getByTestId('booking-detail-error')).toContainText('started or completed checklist', { timeout: 30_000 });
  expect((await db.from('bookings').select('id').eq('id', tb.bookingId)).data?.length).toBe(1);
});

test('D: choosing Cancelled on an on-rent booking says to revert the handover first', async ({ page }) => {
  const tb = await createTestBooking(db, undefined, 'on_rent');
  testBookings.push(tb);
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await page.getByTestId('booking-action-edit').click();
  const status = page.locator('#status');
  await expect(status).toBeVisible({ timeout: 30_000 });
  await status.selectOption('cancelled');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Revert the handover first')).toBeVisible({ timeout: 30_000 });
  expect((await db.from('bookings').select('status').eq('id', tb.bookingId).single()).data?.status).toBe('on_rent');
});

// ── E. Dates and guest pages ────────────────────────────────────────────────
test('E1: a request for a pickup day when the van comes back late is refused at once', async () => {
  const late = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `E2E-${RUN}-late`, status: 'confirmed', vehicle_id: vehicleId,
    pickup_at: `${d(27)}T08:00:00Z`, return_at: `${d(30)}T21:00:00Z`, customer_name: 'E2E Test Customer', customer_phone: '+000000000',
  }).select('id').single();
  expect(late.error).toBeNull();
  bookingIds.push(late.data!.id as string);
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(30), p_return_date: d(34),
    p_guest_name: GUEST, p_guest_email: inbox('late'), p_locale: 'en', p_estimated_total: 200, p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: false, error: 'dates_taken' });
});

test('E2: a draft booking takes no return-time choice from the guest page', async () => {
  const id = await draftBooking(`${d(60)}T15:00:00Z`, `${d(64)}T08:00:00Z`, 'draft-guest', vehicleId);
  const { data: b } = await db.from('bookings').select('booking_number, guest_access_token').eq('id', id).single();
  const { data, error } = await anon.rpc('get_guest_slots', { p_code: b!.booking_number, p_token: b!.guest_access_token });
  expect(error).toBeNull();
  const slots = data as { enabled?: boolean; return?: { locked?: boolean } };
  if (slots.enabled) expect(slots.return?.locked).toBe(true);
  const choose = await anon.rpc('guest_choose_slot', { p_code: b!.booking_number, p_token: b!.guest_access_token, p_kind: 'return', p_time: '09:00' });
  const answer = choose.data as { ok?: boolean } | null;
  expect(choose.error !== null || answer?.ok === false).toBe(true);
});

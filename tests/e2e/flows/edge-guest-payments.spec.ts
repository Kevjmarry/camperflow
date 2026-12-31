import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Migration 238 + app (Kevin 2026-12-31): booking edge cases from the Fable audit, guest and money
// side. Demo companies only; requests and bookings are dated in 2095 (or inside the booking window
// for the minimum-stay check, which is refused before anything is stored) and deleted afterwards;
// e-mails go to Resend's test inbox; settings and the van are put back exactly as they were.

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Edge-${RUN}`;
const BASE = Date.UTC(2095, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * DAY;
const d = (offset: number) => new Date(BASE + offset * DAY).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;
const SETTINGS = 'widget_public_enabled, booking_requests_enabled, widget_show_prices, payments_enabled, payment_iban, booking_currency';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
const testBookings: TestBooking[] = [];
let original: Record<string, unknown> | null = null;
let vanLifecycle: string | null = null;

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
  let q = db.from('vehicles').select('id, lifecycle_status').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (Array.isArray(listed) && listed.length) q = q.in('id', listed as string[]);
  const { data: vehicles } = await q;
  expect(vehicles?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = vehicles![0].id as string;
  vanLifecycle = vehicles![0].lifecycle_status as string;
  termsId = await demoTermsId(db);
  const on = await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_show_prices: true, payments_enabled: true,
    payment_iban: (settings as { payment_iban?: string | null }).payment_iban || 'SK3112000000198742637541',
  }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (vanLifecycle) await db.from('vehicles').update({ lifecycle_status: vanLifecycle }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `${GUEST}%`);
  for (const t of testBookings) await db.from('bookings').delete().eq('id', t.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
});

async function booking(offset: number, nights = 4): Promise<TestBooking> {
  const tb = await createTestBooking(db, { pickupAt: new Date(BASE + offset * DAY + 15 * 3_600_000), returnAt: new Date(BASE + (offset + nights) * DAY + 10 * 3_600_000) });
  testBookings.push(tb);
  return tb;
}

// ── Guest pages ─────────────────────────────────────────────────────────────
test('a cancelled booking: the guest pickup, return and pack pages show the cancelled notice', async ({ page }) => {
  const tb = await booking(0);
  const { data: b, error } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const token = b!.guest_access_token as string;
  expect((await db.from('bookings').update({ status: 'cancelled' }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const qs = `code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`;
  for (const path of ['pickup', 'return']) {
    await page.goto(`/${LOCALE}/guest/${path}?${qs}`);
    await expect(page.getByTestId('guest-cancelled-banner'), path).toBeVisible();
    await expect(page.getByTestId('guest-cancelled-back')).toHaveAttribute('href', new RegExp(`/${LOCALE}/guest\\?code=`));
  }
  // The pack page is "not found" when the company wrote nothing for it; otherwise it says cancelled.
  await page.goto(`/${LOCALE}/guest/pack?${qs}`);
  await expect(page.getByTestId('guest-cancelled-banner').or(page.getByTestId('guest-not-found'))).toBeVisible();
});

// ── Widget request: the minimum stay is checked on the server under every rule ─
test('the request API refuses a stay below the minimum (whatever the minimum-stay rule)', async ({ request }) => {
  const sitesOn = (await anon.rpc('get_widget_locations', { p_company_id: DEMO_COMPANY_ID })).data != null;
  test.skip(sitesOn, 'the demo company has pickup sites: the site check answers first');
  const { data: raw } = await db.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
  const pricing = raw as PricingData | null;
  expect(pricing, 'the demo widget shows prices').toBeTruthy();
  const { data: now } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  const today = Date.parse(String(now).slice(0, 10) + 'T00:00:00Z');
  const ahead = (n: number) => new Date(today + n * DAY).toISOString().slice(0, 10);
  let short: { pickupDate: string; returnDate: string } | null = null;
  for (let n = 30; n < 330 && !short; n += 2) {
    const q = quote(pricing!, { vehicleId, pickupDate: ahead(n), returnDate: ahead(n + 1) });
    if (!q.ok && q.reason === 'min_stay') short = { pickupDate: ahead(n), returnDate: ahead(n + 1) };
  }
  test.skip(!short, 'no date with a minimum stay above one night for this van');
  const res = await request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, ...short!, firstName: GUEST, lastName: 'Tester', email: inbox('short'),
      phone: '+421900123456', message: '', locale: LOCALE, extras: {}, packageId: null, adults: 2, children: 0,
      packageSkip: [], website: '', startedAt: Date.now() - 10_000, termsDocumentId: termsId,
      discountCode: null, voucherCode: null, attribution: null,
    },
  });
  expect(res.status(), await res.text()).toBe(400);
  expect(((await res.json()) as { error?: string }).error).toBe('min_stay');
  const { count } = await db.from('booking_requests').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('guest_email', inbox('short'));
  expect(count ?? 0).toBe(0);
});

// ── Sold van ────────────────────────────────────────────────────────────────
test('approving a request for a van sold meanwhile answers "vehicle_inactive" and makes no booking', async () => {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(20), p_return_date: d(25),
    p_guest_name: GUEST, p_guest_email: inbox('sold'), p_locale: 'en', p_estimated_total: 200, p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  const requestId = (data as { id: string }).id;
  try {
    expect((await db.from('vehicles').update({ lifecycle_status: 'sold' }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
    const res = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ ok: false, error: 'vehicle_inactive' });
    const { data: r } = await db.from('booking_requests').select('status, booking_id').eq('id', requestId).single();
    expect(r).toMatchObject({ status: 'pending', booking_id: null });
  } finally {
    await db.from('vehicles').update({ lifecycle_status: vanLifecycle ?? 'active' }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
  }
});

// ── Currency ────────────────────────────────────────────────────────────────
test('the booking currency cannot change while a payment request is open', async () => {
  const tb = await booking(40);
  const { data: pay, error } = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'custom', p_amount: 50, p_due_date: null, p_method: 'transfer', p_note: null });
  expect(error).toBeNull();
  expect(pay).toBeTruthy();
  const current = String((original as { booking_currency?: string | null } | null)?.booking_currency ?? 'EUR');
  const other = current === 'CZK' ? 'EUR' : 'CZK';
  const res = await db.from('company_settings').update({ booking_currency: other }).eq('id', DEMO_COMPANY_ID);
  expect(res.error?.message ?? '').toContain('currency_locked');
  const { data: s } = await db.from('company_settings').select('booking_currency').eq('id', DEMO_COMPANY_ID).single();
  expect(s?.booking_currency ?? 'EUR').toBe(current);
});

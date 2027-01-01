import { readFileSync } from 'fs';
import { join } from 'path';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Booking system PR 6 — migration 099: the staff Requests page (confirm / decline).
// Alpine demo company only. Requests are created through the public function with guest
// names starting "E2E-" and Resend test-inbox addresses (no real email goes out), dated in
// 2099. Confirmed bookings are renamed "E2E-…" so the demo reset removes them; everything else
// is deleted afterwards and the demo settings are put back as they were.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Staff-${RUN}`;
const BASE = Date.UTC(2099, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
let timezone = 'UTC';
const bookingIds: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: settings, error } = await db
    .from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids, company_timezone')
    .eq('id', DEMO_COMPANY_ID)
    .single();
  expect(error).toBeNull();
  original = { widget_public_enabled: settings!.widget_public_enabled, booking_requests_enabled: settings!.booking_requests_enabled };
  timezone = settings!.company_timezone || 'UTC';

  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  termsId = await demoTermsId(db); // the demo company has published T&C (migration 105)

  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-%');
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-%');
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  // Client records created for this run's requests (migration 156).
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function submit(pickup: string, ret: string, tag: string): Promise<string> {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: pickup, p_return_date: ret,
    p_guest_name: GUEST, p_guest_email: inbox(tag), p_locale: 'de', p_estimated_total: 200,
    p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  return (data as { id: string }).id;
}

// Like a staff member who dismissed it: the app install banner must not cover the buttons.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("camperflow:install-dismissed", "1"));
});

let confirmId: string;

test('a waiting request shows on the Requests page', async ({ page }) => {
  confirmId = await submit(d(0), d(4), 'a');
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${confirmId}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveAttribute('data-status', 'pending');
  await expect(card).toContainText(GUEST);
});

test('confirming creates exactly one booking with the final price', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${confirmId}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByTestId('request-change').click(); // Usability PR 4: price and note open under "Change"
  await card.getByTestId('confirm-price').fill('345.67');
  await card.getByTestId('confirm-note').fill('See you soon');
  await card.getByTestId('confirm-request').click();
  await expect(page.getByTestId('requests-flash')).toContainText('Confirmed', { timeout: 15_000 });

  const { data: req } = await db.from('booking_requests').select('status, final_price, staff_note, booking_id').eq('id', confirmId).single();
  expect(req!.status).toBe('confirmed');
  expect(Number(req!.final_price)).toBe(345.67);
  expect(req!.staff_note).toBe('See you soon');
  expect(req!.booking_id).toBeTruthy();
  bookingIds.push(req!.booking_id);

  const { data: booking } = await db
    .from('bookings')
    .select('id, status, vehicle_id, customer_name, customer_email, pickup_at, return_at, staff_metadata, booking_number, customer_id')
    .eq('id', req!.booking_id)
    .single();
  expect(booking).toMatchObject({ status: 'confirmed', vehicle_id: vehicleId, customer_name: GUEST, customer_email: inbox('a') });
  const localDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: timezone });
  expect([localDate(booking!.pickup_at), localDate(booking!.return_at)]).toEqual([d(0), d(4)]);
  expect(booking!.staff_metadata?.booking_request).toMatchObject({ request_id: confirmId, final_price: 345.67 });
  expect(booking!.booking_number).toMatch(/^BK-\d{8}-[0-9A-F]{4}$/);

  // Migration 156: the booking is linked to the guest's client record (created from the request).
  expect(booking!.customer_id).toBeTruthy();
  const { data: client } = await db.from('customers').select('company_id, full_name, email').eq('id', booking!.customer_id).single();
  expect(client).toMatchObject({ company_id: DEMO_COMPANY_ID, full_name: GUEST, email: inbox('a') });

  // Hand the booking to the demo reset, which removes E2E-… bookings.
  await db.from('bookings').update({ booking_number: `${E2E_BOOKING_PREFIX}REQ-${RUN}` }).eq('id', booking!.id);

  // A second confirm (double click, second tab) creates nothing.
  const again = await db.rpc('confirm_booking_request', { p_request_id: confirmId, p_price: 1 });
  expect(again.data).toEqual({ ok: false, error: 'not_pending' });
  const { count } = await db.from('bookings').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID).eq('customer_name', GUEST);
  expect(count).toBe(1);
});

test('declining frees the dates', async ({ page, isMobile }) => {
  const id = await submit(d(20), d(24), 'b');
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${id}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByTestId('request-decline-open').click(); // Usability PR 4: Decline opens its reason first
  await card.getByTestId('decline-reason').fill('Vehicle in service');
  await card.getByTestId('decline-request').click();
  await page.getByTestId('confirm-dialog').getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(page.getByTestId('requests-flash')).toContainText('Declined', { timeout: 15_000 });
  if (!isMobile) { // the menu badge recounts right away, without a page change (Epic's check, 2026-12-17)
    const { count: waiting } = await db.from('booking_requests').select('id', { count: 'exact', head: true })
      .eq('company_id', DEMO_COMPANY_ID).eq('status', 'pending').gt('expires_at', new Date().toISOString());
    const badge = page.locator('nav.staff-top-nav').getByTestId('nav-requests-count');
    await expect.poll(async () => ((await badge.count()) ? Number(await badge.textContent()) : 0), { timeout: 15_000 }).toBe(waiting ?? 0);
  }

  const { data: req } = await db.from('booking_requests').select('status, staff_note, booking_id').eq('id', id).single();
  expect(req).toMatchObject({ status: 'declined', staff_note: 'Vehicle in service', booking_id: null });

  await submit(d(21), d(23), 'c'); // same dates are free again
});

test('an expired request cannot be confirmed', async () => {
  const id = await submit(d(40), d(43), 'd');
  await db.from('booking_requests').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', id);
  const res = await db.rpc('confirm_booking_request', { p_request_id: id, p_price: 100 });
  expect(res.data).toEqual({ ok: false, error: 'expired' });
  const { data: req } = await db.from('booking_requests').select('status').eq('id', id).single();
  expect(req!.status).toBe('expired');
});

test('anonymous visitors cannot confirm requests', async () => {
  const id = await submit(d(60), d(63), 'e');
  const res = await anon.rpc('confirm_booking_request', { p_request_id: id, p_price: 1 });
  expect(res.error).not.toBeNull();
  const { data: req } = await db.from('booking_requests').select('status').eq('id', id).single();
  expect(req!.status).toBe('pending');
});

test('the extras catalogue lives on Pricing only (no old pointer on the Company page)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('extras-pricing-link')).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('extras-catalog')).toBeVisible({ timeout: 15_000 });
});

test('the decline e-mail has its own subject, in every language (not the "request received" one)', () => {
  // Epic's test 2026-12-17: a decline looked like the confirmation of receipt in the inbox.
  for (const lang of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${lang}.json`), 'utf8')).bookingRequestEmail;
    expect(m.declinedSubject, lang).toContain('{company}');
    expect(m.declinedSubject, lang).not.toBe(m.subject);
    expect(m.declinedSubject, lang).not.toBe(m.confirmedSubject);
  }
});

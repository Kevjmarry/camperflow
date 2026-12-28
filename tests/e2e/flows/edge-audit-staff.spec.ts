import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Full-app audit 2026-12-27, staff side.
//  - Company separation: staff of one demo company read, change and create nothing of the other demo
//    company (both directions: the Pixel run is Alpine, the iPhone run Alpine Demo B); signed-out
//    visitors read no private rows.
//  - Staff API routes and pages answer an unknown, foreign or malformed id with a 4xx / not-found
//    screen, never a server error or a crash.
//  - New booking: return before (or at) pickup and a clash with a confirmed booking are refused with
//    a clear message and nothing is saved; a double tap on Create makes one booking.
//  - The main staff pages load in Slovak, Czech, Polish and German with no script or server error
//    (English is swept in full-app-sweep.spec.ts).
// Demo companies only. Everything made here is "E2E-…" and deleted afterwards.

test.describe.configure({ mode: 'serial' });

const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const MARK = `E2E-AUDIT-S-${RUN}`;
const EMAIL = `e2e-audit-staff-${RUN}@example.com`;
const OTHER = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const RANDOM = '7e2e0000-0000-4000-8000-00000000a0d1';
const DAY = 86_400_000;
const ERROR_SCREEN = /Application error|Unhandled Runtime Error|Something went wrong|Internal Server Error/i;
const BROWSER_NOISE = /due to access control checks|_rsc=|Load failed|cancelled/i;
type Messages = { staff: { bookings: { new: { errors: Record<string, string> } } } };
const NEW_BOOKING = (JSON.parse(readFileSync('messages/en.json', 'utf8')) as Messages).staff.bookings.new;

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).ilike('customer_email', EMAIL);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

function watch(page: Page, origin: string) {
  const problems: string[] = [];
  page.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) problems.push(`js: ${e.message}`); });
  page.on('response', (r) => {
    if (r.status() >= 500 && (r.url().startsWith(origin) || /supabase\.co\//.test(r.url()))) problems.push(`${r.status()} ${r.url()}`);
  });
  return problems;
}

const TABLES = [
  'bookings', 'vehicles', 'customers', 'booking_requests', 'booking_payments', 'booking_renters', 'booking_extras',
  'vehicle_rates', 'rate_seasons', 'booking_charges', 'discounts', 'vouchers', 'stay_offers', 'legal_documents',
  'checklist_instances', 'staff_profiles', 'company_locations', 'vehicle_blocks', 'vehicle_issues', 'contracts',
];

test('staff see none of the other demo company\'s rows, in any table', async () => {
  // Control: the same query works for the own company (vans and the login's own profile always exist).
  for (const t of ['vehicles', 'staff_profiles']) {
    const own = await db.from(t).select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
    expect(own.error, t).toBeNull();
    expect(own.data, t).toHaveLength(1);
  }
  const leaks: string[] = [];
  for (const t of TABLES) {
    const other = await db.from(t).select('id').eq('company_id', OTHER).limit(5);
    if ((other.data ?? []).length) leaks.push(`${t}: ${other.data!.length} row(s)`);
    const all = await db.from(t).select('company_id').neq('company_id', DEMO_COMPANY_ID).limit(5);
    if ((all.data ?? []).length) leaks.push(`${t}: rows of company ${(all.data![0] as { company_id: string }).company_id}`);
  }
  expect(leaks, leaks.join('\n')).toEqual([]);
});

test('staff change and create nothing in the other demo company', async () => {
  const now = new Date().toISOString();
  for (const t of ['vehicles', 'bookings', 'booking_requests']) {
    const upd = await db.from(t).update({ updated_at: now }).eq('company_id', OTHER).select('id');
    expect(upd.data ?? [], `update ${t}`).toHaveLength(0);
  }
  const settings = await db.from('company_settings').update({ contact_phone: '+000' }).eq('id', OTHER).select('id');
  expect(settings.data ?? []).toHaveLength(0);

  // A van id of the other company, as any visitor of its widget can see it: still not reachable.
  const otherVan = ((await anon.from('vehicles').select('id').eq('company_id', OTHER).limit(1)).data?.[0]?.id as string | undefined) ?? null;
  if (otherVan) {
    expect((await db.from('vehicles').select('id').eq('id', otherVan)).data ?? []).toHaveLength(0);
    expect((await db.from('vehicles').update({ updated_at: now }).eq('id', otherVan).select('id')).data ?? []).toHaveLength(0);
  }

  const pickup = Date.UTC(2096, 0, 1) + (Date.now() % 300) * DAY;
  const inserts: [string, Record<string, unknown>][] = [
    ['bookings', { company_id: OTHER, booking_number: `${E2E_BOOKING_PREFIX}X-${RUN}`, status: 'draft', pickup_at: new Date(pickup).toISOString(),
      return_at: new Date(pickup + 3 * DAY).toISOString(), customer_name: MARK, customer_phone: '+000000000' }],
    ['customers', { company_id: OTHER, full_name: MARK }],
    ['vehicles', { company_id: OTHER, name: MARK }],
    ['rate_seasons', { company_id: OTHER, name: MARK, start_date: '2096-01-01', end_date: '2096-01-31' }],
    ['discounts', { company_id: OTHER, name: MARK, kind: 'long_stay', value_type: 'percent', value: 5, min_nights: 3 }],
  ];
  for (const [t, row] of inserts) {
    const ins = await db.from(t).insert(row).select('id');
    expect(ins.error, `insert into ${t} for the other company`).not.toBeNull();
  }
});

test('signed-out visitors read no private rows', async () => {
  for (const t of ['bookings', 'customers', 'booking_requests', 'booking_payments', 'booking_renters', 'vouchers', 'contracts', 'staff_profiles', 'stay_offers']) {
    const r = await anon.from(t).select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
    expect(r.data ?? [], t).toHaveLength(0);
  }
});

test('staff API routes answer an unknown or malformed id with a 4xx, never a server error', async ({ page }) => {
  await page.goto('/en/staff/operations', { timeout: 60_000 }); // the staff session cookies are in place
  const calls: [string, string][] = [];
  for (const id of [RANDOM, 'not-a-uuid', `${RANDOM}'--`]) {
    const e = encodeURIComponent(id);
    calls.push(
      ['GET', `/api/staff/bookings/${e}/contract`], ['GET', `/api/staff/bookings/${e}/price`], ['GET', `/api/staff/bookings/${e}/extras`],
      ['GET', `/api/staff/bookings/${e}/evidence-pdf`], ['POST', `/api/staff/bookings/${e}/revert`], ['POST', `/api/staff/bookings/${e}/checkin-link`],
      ['POST', `/api/staff/requests/${e}/confirm`], ['POST', `/api/staff/requests/${e}/decline`], ['POST', `/api/staff/payments/${e}`],
      ['POST', `/api/staff/contracts/${e}/email`], ['PATCH', `/api/staff/vehicle-blocks/${e}`], ['DELETE', `/api/staff/vehicle-blocks/${e}`],
    );
  }
  const wrong: string[] = [];
  for (const [method, url] of calls) {
    const res = await page.request.fetch(url, { method, data: method === 'GET' ? undefined : {}, failOnStatusCode: false });
    if (res.status() < 400 || res.status() >= 500) wrong.push(`${method} ${url}: ${res.status()} ${(await res.text()).slice(0, 120)}`);
  }
  expect(wrong, wrong.join('\n')).toEqual([]);
});

test('staff pages for an unknown or malformed id show no crash and no server error', async ({ page, baseURL }) => {
  test.setTimeout(5 * 60_000);
  const problems = watch(page, baseURL ?? '');
  for (const path of [`bookings/${RANDOM}`, 'bookings/not-a-uuid', `vehicles/${RANDOM}`, `vehicles/${RANDOM}/edit`, `customers/${RANDOM}`, `checklists/${RANDOM}`, `team/${RANDOM}`]) {
    const before = problems.length;
    const res = await page.goto(`/en/staff/${path}`, { waitUntil: 'load', timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    expect(res?.status() ?? 0, path).toBeLessThan(500);
    await expect(page.locator('body'), path).not.toContainText(ERROR_SCREEN);
    if (problems.length > before) problems.splice(before, 0, `on ${path}:`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

async function openNewBooking(page: Page) {
  await page.goto('/en/staff/bookings/new', { timeout: 60_000 });
  await expect(page.locator('select[name="vehicle_id"]')).toBeVisible({ timeout: 60_000 });
}
async function fillGuest(page: Page) {
  await page.locator('input[name="customer_name"]').fill('E2E Audit');
  await page.locator('input[name="customer_last_name"]').fill(RUN);
  await page.locator('input[name="customer_phone"]').fill('+421 900 555 777');
  await page.locator('input[name="customer_email"]').fill(EMAIL);
}
const local = (ms: number, time: string) => `${new Date(ms).toISOString().slice(0, 10)}T${time}`;
const savedCount = async () =>
  (await db.from('bookings').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID).ilike('customer_email', EMAIL)).count ?? 0;

test('New booking: a return at or before pickup is refused with a clear message; nothing is saved', async ({ page }) => {
  await openNewBooking(page);
  await fillGuest(page);
  const pickup = Date.UTC(2096, 5, 1) + (Date.now() % 100) * DAY;
  for (const ret of [local(pickup, '10:00'), local(pickup - 2 * DAY, '17:00')]) {
    await page.locator('input[name="pickup_at"]').fill(local(pickup, '10:00'));
    await page.locator('input[name="return_at"]').fill(ret);
    await page.getByTestId('booking-new-submit').click();
    await expect(page.getByText(NEW_BOOKING.errors.returnAfterPickup)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/staff\/bookings\/new/);
  }
  expect(await savedCount()).toBe(0);
  // The check comes before the client record is made, so no client either.
  expect((await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL)).data ?? []).toHaveLength(0);
});

test('New booking: dates that clash with a confirmed booking on the van are flagged and cannot be saved', async ({ page }) => {
  tb = await createTestBooking(db); // far future, confirmed, on a free van when there is one
  const { data: b } = await db.from('bookings').select('vehicle_id, pickup_at').eq('id', tb.bookingId).single();
  test.skip(!b?.vehicle_id, 'no demo van was free for the test booking');
  const start = Date.parse(b!.pickup_at as string);
  await openNewBooking(page);
  const vehicle = page.locator('select[name="vehicle_id"]');
  await expect(vehicle.locator(`option[value="${b!.vehicle_id}"]`)).toHaveCount(1, { timeout: 30_000 });
  await vehicle.selectOption(b!.vehicle_id as string);
  await page.locator('input[name="pickup_at"]').fill(local(start + 2 * DAY, '10:00'));
  await page.locator('input[name="return_at"]').fill(local(start + 4 * DAY, '17:00'));
  await fillGuest(page);
  await expect(page.getByText(tb.bookingNumber).first()).toBeVisible({ timeout: 30_000 }); // "already booked (Booking E2E-…)"
  await expect(page.getByTestId('booking-new-submit')).toBeDisabled();
  expect(await savedCount()).toBe(0);
});

test('New booking: a double tap on Create makes exactly one booking', async ({ page }) => {
  await openNewBooking(page);
  const pickup = Date.UTC(2096, 8, 1) + (Date.now() % 100) * DAY;
  await page.locator('input[name="pickup_at"]').fill(local(pickup, '10:00'));
  await page.locator('input[name="return_at"]').fill(local(pickup + 3 * DAY, '17:00'));
  await fillGuest(page); // no van: nothing to clash with
  if (await page.getByTestId('block-overlap-accept').count()) await page.getByTestId('block-overlap-accept').check();
  await page.getByTestId('booking-new-submit').dblclick();
  await expect(page).toHaveURL(/\/en\/staff\/bookings$/, { timeout: 30_000 });
  await expect.poll(savedCount, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(2_000); // a second insert, if any, lands within this time
  expect(await savedCount()).toBe(1);
});

const STAFF_PAGES = [
  '', 'operations', 'bookings', 'bookings/new', 'requests', 'vehicles', 'customers', 'pricing', 'reports', 'company',
  'guest-content', 'team', 'checklists', 'availability', 'setup', 'addons', 'settings/terms', 'settings/notifications',
  'settings/messages', 'settings/billing',
];

test('the main staff pages load in Slovak, Czech, Polish and German with no script or server error', async ({ page, baseURL }) => {
  test.setTimeout(8 * 60_000);
  const problems = watch(page, baseURL ?? '');
  const locales = ['sk', 'cs', 'pl', 'de'];
  for (const [i, p] of STAFF_PAGES.entries()) {
    const locale = locales[i % locales.length];
    const url = `/${locale}/staff${p ? `/${p}` : ''}`;
    const before = problems.length;
    const res = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    expect(res?.status() ?? 0, url).toBeLessThan(400);
    await expect(page).not.toHaveURL(/\/staff\/login/); // still signed in
    await expect(page.locator('body'), url).not.toContainText(ERROR_SCREEN);
    if (problems.length > before) problems.splice(before, 0, `on ${url}:`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

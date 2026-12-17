import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Booking system PR 7 — migration 100: iCal export per vehicle.
// Alpine demo company only. Adds two "E2E-…" draft bookings (one as if imported from an iCal
// feed) 1–2 years ahead, deleted afterwards (the demo reset also removes E2E- bookings).
// The vehicle's export link is put back exactly as it was.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const SECRET_GUEST = `E2E-Secret-Guest-${RUN}`;
const DAY = 86_400_000;
const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
const base = today + (400 + (Math.floor(Date.now() / 1024) % 250)) * DAY;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const OWN = { pickup: iso(base), ret: iso(base + 3 * DAY) };
const IMPORTED = { pickup: iso(base + 10 * DAY), ret: iso(base + 12 * DAY) };
const ical = (d: string) => d.replace(/-/g, '');

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let originalToken: string | null = null;
const bookingIds: string[] = [];
let firstUrl = '';

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  expect(vehicles?.length, 'demo company needs a vehicle').toBe(1);
  vehicleId = vehicles![0].id;

  const { data: existing } = await db.from('vehicle_ical_exports').select('token').eq('vehicle_id', vehicleId).maybeSingle();
  originalToken = existing?.token ?? null;
  if (originalToken) await db.from('vehicle_ical_exports').delete().eq('vehicle_id', vehicleId).eq('company_id', DEMO_COMPANY_ID);

  // Midday UTC, so the dates are the same in any European company timezone.
  for (const [i, b] of [[0, OWN], [1, IMPORTED]] as const) {
    const ins = await db.from('bookings').insert({
      company_id: DEMO_COMPANY_ID,
      booking_number: `${E2E_BOOKING_PREFIX}ICAL-${i}-${RUN}`,
      status: 'draft',
      pickup_at: `${b.pickup}T12:00:00Z`,
      return_at: `${b.ret}T09:00:00Z`,
      vehicle_id: vehicleId,
      customer_name: SECRET_GUEST,
      customer_phone: '+000000000',
      ...(i === 1 ? { source_type: 'ical', source_booking_id: `e2e-${RUN}@example.com` } : {}),
    }).select('id').single();
    expect(ins.error).toBeNull();
    bookingIds.push(ins.data!.id);
  }
});

test.afterAll(async () => {
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('vehicle_ical_exports').delete().eq('vehicle_id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
  if (originalToken) await db.from('vehicle_ical_exports').insert({ vehicle_id: vehicleId, company_id: DEMO_COMPANY_ID, token: originalToken });
});

test.beforeEach(async ({ page }) => {
  // Like a staff member who dismissed it: the app install banner must not cover the buttons.
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('an admin creates the export link on the vehicle page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/${vehicleId}`);
  const box = page.getByTestId('ical-export');
  await expect(box).toBeVisible({ timeout: 15_000 });
  await box.getByTestId('ical-create').click();
  const url = box.getByTestId('ical-url');
  await expect(url).toHaveValue(/\/api\/ical\/[0-9a-f-]{36}\.ics$/);
  firstUrl = await url.inputValue();
});

test('the feed shows busy dates without guest details, and leaves out imported events', async ({ request }) => {
  const res = await request.get(new URL(firstUrl).pathname);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/calendar');
  const body = await res.text();
  expect(body).toContain('BEGIN:VCALENDAR');
  expect(body).toContain(`DTSTART;VALUE=DATE:${ical(OWN.pickup)}\r\nDTEND;VALUE=DATE:${ical(OWN.ret)}`);
  expect(body).not.toContain(`DTSTART;VALUE=DATE:${ical(IMPORTED.pickup)}`);
  expect(body).not.toContain(SECRET_GUEST);
});

test('an unknown code gets "not found"', async ({ request }) => {
  expect((await request.get('/api/ical/00000000-0000-4000-8000-000000000000.ics')).status()).toBe(404);
  expect((await request.get('/api/ical/not-a-code.ics')).status()).toBe(404);
});

test('a new link replaces the old one', async ({ page, request }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/${vehicleId}`);
  const box = page.getByTestId('ical-export');
  await expect(box.getByTestId('ical-url')).toHaveValue(firstUrl, { timeout: 15_000 });
  // Cancel and Esc in the app's dialog keep the current link.
  await box.getByTestId('ical-create').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await box.getByTestId('ical-create').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await expect(box.getByTestId('ical-url')).toHaveValue(firstUrl);
  expect((await request.get(new URL(firstUrl).pathname)).status()).toBe(200);
  // OK replaces it.
  await box.getByTestId('ical-create').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(box.getByTestId('ical-url')).not.toHaveValue(firstUrl);
  const secondUrl = await box.getByTestId('ical-url').inputValue();

  expect((await request.get(new URL(firstUrl).pathname)).status()).toBe(404);
  expect((await request.get(new URL(secondUrl).pathname)).status()).toBe(200);
});

test('anonymous visitors cannot read the export codes', async () => {
  const read = await anon.from('vehicle_ical_exports').select('token').limit(1);
  expect(read.error).not.toBeNull();
});

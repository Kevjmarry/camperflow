import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Booking system PR 5 — migration 098: the booking-request form in the widget.
// Alpine demo company only. For the run, the widget and booking requests are switched on and
// the demo notification address is set to Resend's test inbox, so no real email goes out
// (the guest address is a Resend test inbox too). Afterwards the settings are put back exactly
// as they were, and every "E2E-" request and any extra price this spec added are deleted.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Widget-${RUN} Tester`; // first name + surname (216)
const TEST_INBOX = 'delivered@resend.dev';
// Per-run dates in 2098, so leftovers of a crashed run never collide with this one.
const BASE = Date.UTC(2098, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * 86_400_000;
const PICKUP = new Date(BASE).toISOString().slice(0, 10);
const RETURN = new Date(BASE + 4 * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let extraId: string | null = null;
let createdChargeId: string | null = null;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean; widget_request_email: string | null } | null = null;

async function cleanupRequests() {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-%');
}

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: settings, error } = await db
    .from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_vehicle_ids, extras_catalog')
    .eq('id', DEMO_COMPANY_ID)
    .single();
  expect(error).toBeNull();
  original = {
    widget_public_enabled: settings!.widget_public_enabled,
    booking_requests_enabled: settings!.booking_requests_enabled,
    widget_request_email: settings!.widget_request_email,
  };

  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  await demoTermsId(db); // the demo company has published T&C (migration 105): the form shows the checkbox

  // An extra the guest can pick: price a demo catalog extra that has no price yet, or use an
  // existing one that this vehicle hasn't switched off.
  const catalog = ((settings!.extras_catalog ?? []) as { id: string; active?: boolean }[]).filter((x) => x.active !== false);
  const { data: priced } = await db.from('booking_charges').select('id, catalog_extra_id, active').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'extra');
  const free = catalog.find((x) => !(priced ?? []).some((p) => p.catalog_extra_id === x.id));
  if (free) {
    const ins = await db
      .from('booking_charges')
      .insert({ company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: free.id, calc: 'per_booking', amount: 10, max_quantity: 3 })
      .select('id')
      .single();
    expect(ins.error).toBeNull();
    createdChargeId = ins.data!.id;
    extraId = free.id;
  } else {
    const { data: offs } = await db.from('booking_charge_overrides').select('charge_id').eq('vehicle_id', vehicleId).eq('disabled', true);
    const usable = (priced ?? []).find((p) => p.active && catalog.some((c) => c.id === p.catalog_extra_id) && !(offs ?? []).some((o) => o.charge_id === p.id));
    extraId = usable?.catalog_extra_id ?? null;
  }

  await cleanupRequests();
  const on = await db
    .from('company_settings')
    .update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: TEST_INBOX })
    .eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  await cleanupRequests();
  if (createdChargeId) await db.from('booking_charges').delete().eq('id', createdChargeId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function options() {
  const { data, error } = await anon.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  return data as { extras: { catalog_extra_id: string }[]; packages: unknown[]; held: { vehicle_id: string; pickup_date: string; return_date: string }[] } | null;
}

async function openRequestForm(page: Page) {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible();
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(PICKUP);
  await page.locator('#wf-return').fill(RETURN);
  await page.getByTestId('request-adults').fill('2'); // required since migration 112
}

async function fillGuest(page: Page, email: string) {
  await page.locator('#wf-name').fill(GUEST.split(' ')[0]);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(email);
  await page.locator('#wf-phone').fill('+421 900 123 456');
  // 218: the address is required (typed in; the search list is tested in guest-address.spec.ts).
  await page.getByTestId('wf-address-street').fill('Hlavná 1');
  await page.getByTestId('wf-address-city').fill('Bratislava');
  await page.getByTestId('terms-accept').check();
  // The API ignores forms sent within 3 seconds of opening (bot check).
  await page.waitForTimeout(3500);
}

test("the date pickers start at the visitor's local date, not the UTC date", async ({ browser, baseURL }) => {
  // UTC+14: for most of the day the local date there is already "tomorrow" in UTC terms.
  const timezoneId = 'Pacific/Kiritimati';
  const ctx = await browser.newContext({ timezoneId, baseURL });
  try {
    const page = await ctx.newPage();
    await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
    await page.getByRole('button', { name: 'Request booking' }).first().click();
    await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
    const localToday = new Date().toLocaleDateString('en-CA', { timeZone: timezoneId });
    await expect(page.locator('#wf-pickup')).toHaveAttribute('min', localToday);
  } finally {
    await ctx.close();
  }
});

test('anonymous visitors get the request options once requests are switched on', async () => {
  const o = await options();
  expect(o).not.toBeNull();
  if (extraId) expect(o!.extras.some((e) => e.catalog_extra_id === extraId)).toBe(true);
  expect(Array.isArray(o!.packages)).toBe(true);
  expect(o!.held.every((h) => 'vehicle_id' in h && Object.keys(h).length === 3)).toBe(true); // dates only, no guest data

  expect((await anon.rpc('get_widget_request_options', { p_company_id: '00000000-0000-4000-8000-000000000000' })).data).toBeNull();
});

test('a guest sends a booking request from the widget, with an extra', async ({ page }) => {
  await openRequestForm(page);
  // A quantity box, or a tick box when the demo's extra allows only one.
  let extraQty = 0;
  if (extraId) {
    const qty = page.getByTestId(`extra-qty-${extraId}`);
    if (await qty.getAttribute('type') === 'checkbox') { await qty.check(); extraQty = 1; }
    else { await qty.fill('2'); extraQty = 2; }
  }
  await fillGuest(page, TEST_INBOX);
  const sent = page.waitForResponse((r) => /\/api\/widget\/request$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-success')).toBeVisible({ timeout: 15_000 });
  // The reply carries the quoted total + currency for the request_sent analytics event (no guest data).
  const reply = await (await sent).json() as Record<string, unknown>;
  expect(Object.keys(reply).sort()).toEqual(['currency', 'estimatedTotal', 'holdHours', 'requestId', 'success']);

  const { data: rows, error } = await db
    .from('booking_requests')
    .select('status, vehicle_id, pickup_date, return_date, extras, locale, adults, children, estimated_total')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('guest_name', GUEST);
  expect(error).toBeNull();
  expect(rows).toHaveLength(1);
  expect(rows![0]).toMatchObject({ status: 'pending', vehicle_id: vehicleId, pickup_date: PICKUP, return_date: RETURN, locale: LOCALE, adults: 2, children: 0 });
  if (extraId) expect(rows![0].extras).toEqual({ [extraId]: extraQty });
  if (rows![0].estimated_total == null) expect(reply).toMatchObject({ estimatedTotal: null, currency: null });
  else {
    expect(Number(reply.estimatedTotal)).toBeCloseTo(Number(rows![0].estimated_total), 2);
    expect(reply.currency).toMatch(/^[A-Z]{3}$/);
  }

  // The dates now show as taken in the widget.
  const o = await options();
  expect(o!.held).toContainEqual({ vehicle_id: vehicleId, pickup_date: PICKUP, return_date: RETURN });
});

test('taken dates get a clear message', async ({ page }) => {
  await openRequestForm(page);
  await fillGuest(page, 'delivered+second@resend.dev');
  // The form knows these dates are now held (Epic's Cowork fix): it says so and won't send.
  await expect(page.getByTestId('wf-dates-taken')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('request-submit')).toBeDisabled();
});

test('with requests switched off the widget shows the enquiry form', async ({ page }) => {
  const off = await db.from('company_settings').update({ booking_requests_enabled: false }).eq('id', DEMO_COMPANY_ID);
  expect(off.error).toBeNull();
  try {
    expect(await options()).toBeNull();
    await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
    await expect(page.getByRole('button', { name: 'Request availability / Enquire' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request booking' })).toHaveCount(0);
  } finally {
    await db.from('company_settings').update({ booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  }
});

test('staff see the "Accept booking requests" switch in the widget settings', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/addons`);
  const toggle = page.getByTestId('booking-requests-enabled');
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  await expect(toggle).toBeChecked();
});

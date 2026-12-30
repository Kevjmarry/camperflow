import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Extras phase 4 — migration 116: stock and availability of equipment.
// - Tracked units can't be in two bookings at once; turnaround after return counts; blocked units
//   are never used; staff swap units; holds follow the booking's dates.
// - Counted stock; units kept for packages; staff override quota and counted stock with a reason.
// - Guests: booking windows, packages all-or-nothing, requests hold their equipment, and the widget
//   check returns yes/no answers only.
// - Other companies and anonymous visitors get nothing.
// Demo companies only. Everything created is named "E2E-EQ-…" and deleted afterwards; the request
// settings are put back as they were.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const OTHER_DEMO_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 2048) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number, time: string) => `${d(offset)}T${time}:00Z`;
const NO_UUID = '00000000-0000-4000-8000-000000000000';

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let originalSettings: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let extraT = '';   // tracked (units)
let extraC = '';   // counted (stock number)
let extraU = '';   // tracked, set up on the Pricing page
const charges: string[] = [];
let pkgT = '';     // package with one T
let pkgC = '';     // package with one C
let unit1 = '';
let unit2 = '';
const bookings: string[] = [];

interface Reserve { ok: boolean; error?: string; unavailable?: { extra_id: string; reason: string }[] }
interface Hold { id: string; unit_id: string | null; quantity: number; source: string; override_reason: string | null }

async function newBooking(start: string, end: string, withVehicle = false) {
  const ins = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}EQ-${bookings.length}-${RUN}`, status: 'draft',
    pickup_at: start, return_at: end, vehicle_id: withVehicle ? vehicleId : null, customer_name: 'E2E-EQ', customer_phone: '+000000000',
  }).select('id').single();
  expect(ins.error).toBeNull();
  bookings.push(ins.data!.id);
  return ins.data!.id as string;
}

async function reserve(bookingId: string, extras: Record<string, number>, packageId: string | null = null, reason: string | null = null) {
  const { data, error } = await db.rpc('reserve_booking_equipment', {
    p_booking_id: bookingId, p_extras: extras, p_package_id: packageId, p_package_skip: [],
    p_adults: 1, p_children: 0, p_override_reason: reason,
  });
  expect(error).toBeNull();
  return data as Reserve;
}

async function holds(bookingId: string) {
  const { data } = await db.from('equipment_holds').select('id, unit_id, quantity, source, override_reason')
    .eq('company_id', DEMO_COMPANY_ID).eq('booking_id', bookingId).order('created_at');
  return (data ?? []) as Hold[];
}

async function check(from: number, to: number, extras: Record<string, number> = {}, packageId: string | null = null, company = DEMO_COMPANY_ID) {
  const { data, error } = await anon.rpc('check_widget_equipment', {
    p_company_id: company, p_pickup_date: d(from), p_return_date: d(to), p_extras: extras,
    p_package_id: packageId, p_package_skip: [], p_adults: 1, p_children: 0,
  });
  expect(error).toBeNull();
  return data as { ok: boolean; error?: string; unavailable: string[]; extras_full: string[]; packages_unavailable: string[] };
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  originalSettings = { widget_public_enabled: settings!.widget_public_enabled, booking_requests_enabled: settings!.booking_requests_enabled };
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  for (const [key, type] of [['T', 'tracked'], ['C', 'counted'], ['U', 'tracked']] as const) {
    const x = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, item_type: type, name_i18n: { en: `E2E-EQ-${key}-${RUN}` } }).select('id').single();
    expect(x.error).toBeNull();
    if (key === 'T') extraT = x.data!.id; else if (key === 'C') extraC = x.data!.id; else extraU = x.data!.id;
  }
  for (const id of [extraT, extraC]) {
    const c = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: id, name_i18n: { en: `E2E-EQ-charge-${RUN}` }, calc: 'per_booking', amount: 10, max_quantity: 5, active: true,
    }).select('id').single();
    expect(c.error).toBeNull();
    charges.push(c.data!.id);
  }
  for (const id of [extraT, extraC]) {
    const p = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-EQ-pkg-${RUN}` }, calc: 'per_booking', amount: 100, active: false,
    }).select('id').single();
    expect(p.error).toBeNull();
    charges.push(p.data!.id);
    if (id === extraT) pkgT = p.data!.id; else pkgC = p.data!.id;
    const item = await db.from('booking_package_items').insert({ company_id: DEMO_COMPANY_ID, package_id: p.data!.id, catalog_extra_id: id, quantity: 1 });
    expect(item.error).toBeNull();
  }
});

test.afterAll(async () => {
  if (!db) return;
  for (const id of bookings) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-EQ-%');
  const extras = [extraT, extraC, extraU].filter(Boolean);
  if (extras.length) await db.from('extra_units').delete().eq('company_id', DEMO_COMPANY_ID).in('extra_id', extras);
  if (charges.length) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', charges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  }
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (originalSettings) await db.from('company_settings').update(originalSettings).eq('id', DEMO_COMPANY_ID);
});

test('tracked units: no double booking, turnaround, swaps, holds follow the dates, blocked units', async () => {
  const units = await db.from('extra_units').insert([
    { company_id: DEMO_COMPANY_ID, extra_id: extraT, label: '#1', sort_order: 0 },
    { company_id: DEMO_COMPANY_ID, extra_id: extraT, label: '#2', sort_order: 1 },
  ]).select('id, label, sort_order').order('sort_order');
  expect(units.error).toBeNull();
  unit1 = units.data!.find((u) => u.label === '#1')!.id;
  unit2 = units.data!.find((u) => u.label === '#2')!.id;
  expect((await db.from('extras').update({ turnaround_minutes: 120 }).eq('id', extraT).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  const b1 = await newBooking(at(0, '12:00'), at(3, '09:00'));
  expect(await reserve(b1, { [extraT]: 2 })).toMatchObject({ ok: true });
  expect((await holds(b1)).map((h) => h.unit_id).sort()).toEqual([unit1, unit2].sort());

  // Starts an hour after b1's return: both units are still in turnaround (2 hours).
  const b2 = await newBooking(at(3, '10:00'), at(5, '09:00'));
  expect(await reserve(b2, { [extraT]: 1 })).toEqual({ ok: false, unavailable: [{ extra_id: extraT, reason: 'no_stock' }] });
  expect(await holds(b2)).toHaveLength(0);
  expect((await db.from('bookings').update({ pickup_at: at(3, '11:30') }).eq('id', b2).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await reserve(b2, { [extraT]: 1 })).toMatchObject({ ok: true });
  const [h2] = await holds(b2);

  // b4 gets the other unit; it can't be swapped onto b2's unit, nor onto a unit that doesn't exist.
  const b4 = await newBooking(at(4, '12:00'), at(6, '09:00'));
  expect(await reserve(b4, { [extraT]: 1 })).toMatchObject({ ok: true });
  const [h4] = await holds(b4);
  expect(h4.unit_id).not.toBe(h2.unit_id);
  expect((await db.rpc('swap_equipment_unit', { p_hold_id: h4.id, p_unit_id: h2.unit_id })).data).toEqual({ ok: false, error: 'unit_taken' });
  expect((await db.rpc('swap_equipment_unit', { p_hold_id: h4.id, p_unit_id: NO_UUID })).data).toEqual({ ok: false, error: 'invalid_unit' });

  // Moved onto b1's dates: its unit is taken there, so the hold is released.
  expect((await db.from('bookings').update({ pickup_at: at(1, '12:00') }).eq('id', b4).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await holds(b4)).toHaveLength(0);
  // Moved to free dates: the hold moves along.
  expect((await db.from('bookings').update({ pickup_at: at(10, '12:00'), return_at: at(12, '09:00') }).eq('id', b2).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await holds(b2)).toHaveLength(1);

  // A blocked unit needs a reason and is never reserved.
  expect((await db.from('extra_units').update({ status: 'blocked' }).eq('id', unit2).eq('company_id', DEMO_COMPANY_ID).select('id')).error).not.toBeNull();
  expect((await db.from('extra_units').update({ status: 'blocked', block_reason: 'E2E broken' }).eq('id', unit2).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const b5 = await newBooking(at(20, '12:00'), at(22, '09:00'));
  expect(await reserve(b5, { [extraT]: 2 })).toMatchObject({ ok: false, unavailable: [{ extra_id: extraT, reason: 'no_stock' }] });
  expect(await reserve(b5, { [extraT]: 1 })).toMatchObject({ ok: true });
  expect((await holds(b5))[0].unit_id).toBe(unit1);

  // Holds are written only by the functions.
  const direct = await db.from('equipment_holds').insert({
    company_id: DEMO_COMPANY_ID, extra_id: extraT, booking_id: b5, unit_id: unit1, quantity: 1, source: 'standalone',
    period: `[${at(30, '12:00')},${at(31, '12:00')})`,
  });
  expect(direct.error).not.toBeNull();
  const del = await db.from('equipment_holds').delete().eq('booking_id', b5).select('id');
  expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
  expect(await holds(b5)).toHaveLength(1);
});

test('counted stock: units kept for packages, override with a reason', async () => {
  expect((await db.from('extras').update({ stock_quantity: 3, package_reserved: 2 }).eq('id', extraC).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const p1 = await newBooking(at(40, '12:00'), at(43, '09:00'));
  const s1 = await newBooking(at(40, '12:00'), at(43, '09:00'));
  const s2 = await newBooking(at(41, '12:00'), at(42, '09:00'));
  const p2 = await newBooking(at(41, '12:00'), at(44, '09:00'));

  expect(await reserve(p1, {}, pkgC)).toMatchObject({ ok: true });
  expect(await holds(p1)).toMatchObject([{ unit_id: null, quantity: 1, source: 'package' }]);
  // 3 in stock, 2 kept for packages: one may go on its own.
  expect(await reserve(s1, { [extraC]: 1 })).toMatchObject({ ok: true });
  expect(await reserve(s2, { [extraC]: 1 })).toEqual({ ok: false, unavailable: [{ extra_id: extraC, reason: 'reserved_for_packages' }] });
  expect(await reserve(p2, {}, pkgC)).toMatchObject({ ok: true });
  expect(await reserve(s2, { [extraC]: 1 })).toEqual({ ok: false, unavailable: [{ extra_id: extraC, reason: 'no_stock' }] });

  // Override: needs a reason (5+ characters); counted stock is then not limited.
  expect(await reserve(s2, { [extraC]: 1 }, null, 'abc')).toMatchObject({ ok: false, error: 'reason_required' });
  expect(await reserve(s2, { [extraC]: 1 }, null, 'E2E extra one from the shed')).toMatchObject({ ok: true });
  expect(await holds(s2)).toMatchObject([{ quantity: 1, source: 'standalone', override_reason: 'E2E extra one from the shed' }]);
});

test('guests: booking windows, packages all or nothing, requests hold equipment, yes/no answers only', async () => {
  // Standalone only within 14 days of pickup (these dates are far ahead); staff are not bound.
  expect((await db.from('extras').update({ standalone_window_days: 14 }).eq('id', extraT).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const r = await check(60, 62, { [extraT]: 1 });
  expect(Object.keys(r).sort()).toEqual(['extras_full', 'ok', 'packages_unavailable', 'unavailable']);
  expect(r.unavailable).toContain(extraT);
  expect(r.extras_full).toContain(extraT);
  expect(r.unavailable).not.toContain(extraC);

  // The package is free while its unit is; once staff take the only free unit, it isn't.
  expect((await db.from('booking_charges').update({ active: true }).eq('id', pkgT).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await check(60, 62)).packages_unavailable).not.toContain(pkgT);
  const staff = await newBooking(at(60, '12:00'), at(62, '09:00'));
  expect(await reserve(staff, { [extraT]: 1 })).toMatchObject({ ok: true });
  expect((await check(60, 62)).packages_unavailable).toContain(pkgT);
  expect((await check(80, 82)).packages_unavailable).not.toContain(pkgT);
  // Packages only within 30 days of pickup.
  expect((await db.from('extras').update({ package_window_days: 30 }).eq('id', extraT).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await check(80, 82)).packages_unavailable).toContain(pkgT);
  expect((await db.from('extras').update({ package_window_days: null }).eq('id', extraT).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  // A request holds its equipment; one that can't get it is not saved at all.
  const termsId = await demoTermsId(db);
  const submit = (from: number, to: number, who: string) => anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(from), p_return_date: d(to),
    p_guest_name: `E2E-EQ-${who}-${RUN}`, p_guest_email: `e2e+eq-${who}-${RUN}@example.com`, p_locale: 'en',
    p_terms_document_id: termsId, p_extras: { [extraC]: 1 }, p_adults: 1, p_children: 0,
  });
  const ok = await submit(100, 102, 'a');
  expect(ok.error).toBeNull();
  const okRes = ok.data as { ok: boolean; id?: string };
  expect(okRes, JSON.stringify(okRes)).toMatchObject({ ok: true });
  const { data: reqHolds } = await db.from('equipment_holds').select('quantity, source').eq('request_id', okRes.id!);
  expect(reqHolds).toEqual([{ quantity: 1, source: 'standalone' }]);

  const busy = await newBooking(at(110, '12:00'), at(112, '09:00'));
  expect(await reserve(busy, { [extraC]: 1 })).toMatchObject({ ok: true });
  const refused = await submit(110, 112, 'b');
  expect(refused.error).toBeNull();
  expect(refused.data).toEqual({ ok: false, error: 'equipment_unavailable', unavailable: [{ extra_id: extraC, reason: 'reserved_for_packages' }] });
  const { data: saved } = await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_name', `E2E-EQ-b-${RUN}`);
  expect(saved).toEqual([]);

  // Anonymous visitors read no stock, units or holds, and can't reserve.
  for (const table of ['extra_units', 'equipment_holds']) {
    const read = await anon.from(table).select('*').limit(5);
    expect(read.error !== null || (read.data ?? []).length === 0, table).toBe(true);
  }
  expect((await anon.rpc('reserve_booking_equipment', {
    p_booking_id: staff, p_extras: {}, p_package_id: null, p_package_skip: [], p_adults: 1, p_children: 0,
  })).error).not.toBeNull();
  expect((await anon.rpc('equipment_usage', { p_company: DEMO_COMPANY_ID, p_extra: extraT, p_start: at(0, '00:00'), p_end: at(1, '00:00') })).error).not.toBeNull();
});

test('other companies get nothing', async () => {
  const ins = await db.from('extra_units').insert({ company_id: OTHER_DEMO_ID, extra_id: extraT, label: 'E2E-EQ-x' });
  expect(ins.error).not.toBeNull();
  for (const table of ['extra_units', 'equipment_holds']) {
    const { data } = await db.from(table).select('id').eq('company_id', OTHER_DEMO_ID).limit(5);
    expect(data ?? [], table).toEqual([]);
  }
  expect(await reserve(NO_UUID, {})).toMatchObject({ ok: false, error: 'not_found' });
  // Our extra means nothing in another company's widget check.
  const other = await check(60, 62, { [extraT]: 1 }, null, OTHER_DEMO_ID);
  if (other.ok) expect(other.unavailable).not.toContain(extraT);
});

test('managers set up stock on the Pricing page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId(`catalog-extra-${extraU}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByTestId('catalog-extra-toggle').click();
  await card.getByTestId('catalog-advanced').locator('summary').first().click();
  const editor = card.getByTestId('stock-editor');
  await expect(editor).toHaveAttribute('data-loaded', 'true', { timeout: 15_000 });
  await expect(editor.getByTestId('stock-no-units')).toBeVisible();

  await editor.getByTestId('stock-add-count').fill('3');
  await editor.getByTestId('stock-add-units').click();
  await expect(editor.getByTestId('stock-unit')).toHaveCount(3, { timeout: 15_000 });
  await expect(editor.getByTestId('stock-unit-label').nth(2)).toHaveValue('#3');

  const first = editor.getByTestId('stock-unit').first();
  await first.getByTestId('stock-unit-block').click();
  await first.getByTestId('stock-unit-block-reason').fill('E2E in repair');
  await first.getByTestId('stock-unit-block-save').click();
  await expect(editor.getByTestId('stock-unit').first()).toHaveAttribute('data-status', 'blocked', { timeout: 15_000 });

  await editor.getByTestId('stock-turnaround').fill('2');
  await editor.getByTestId('stock-reserved').fill('1');
  await editor.getByTestId('stock-save').click();
  await expect(editor.getByTestId('stock-msg')).toBeVisible();
  await expect.poll(async () => (await db.from('extras').select('turnaround_minutes, package_reserved').eq('id', extraU).single()).data)
    .toEqual({ turnaround_minutes: 120, package_reserved: 1 });
  const { data: units } = await db.from('extra_units').select('status, block_reason').eq('extra_id', extraU).eq('status', 'blocked');
  expect(units).toEqual([{ status: 'blocked', block_reason: 'E2E in repair' }]);
});

test('the booking page shows reserved equipment; staff swap a unit and see shortages', async ({ page }) => {
  expect((await db.from('extra_units').update({ status: 'available', block_reason: null }).eq('id', unit2).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const b = await newBooking(at(130, '12:00'), at(133, '09:00'), true);
  await page.goto(`/${LOCALE}/staff/operations`); // sets up the session for page.request

  // Through the API: a shortage lists what's missing and saves nothing; counted stock can be overridden.
  const short = await page.request.post(`/api/staff/bookings/${b}/extras`, { data: { action: 'apply', adults: 1, children: 0, extras: { [extraC]: 4 } } });
  expect(short.status()).toBe(409);
  expect(await short.json()).toMatchObject({ error: 'equipment_unavailable', unavailable: [{ extra_id: extraC, reason: 'no_stock' }] });
  const over = await page.request.post(`/api/staff/bookings/${b}/extras`, {
    data: { action: 'apply', adults: 1, children: 0, extras: { [extraC]: 4, [extraT]: 1 }, overrideReason: 'E2E borrowed from partner' },
  });
  expect(over.status(), JSON.stringify(await over.json())).toBe(200);

  await page.goto(`/${LOCALE}/staff/bookings/${b}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('booking-extras');
  await expect(card).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await openExtras(page, card);
  const hold = card.locator(`[data-testid="bx-hold"][data-extra="${extraT}"]`);
  await expect(hold).toHaveCount(1);
  const before = await hold.getAttribute('data-unit');
  const other = before === unit1 ? unit2 : unit1;
  await hold.getByTestId('bx-hold-unit').selectOption(other);
  await expect(card.getByTestId('bx-msg')).toHaveAttribute('data-kind', 'ok');
  await expect(card.locator(`[data-testid="bx-hold"][data-extra="${extraT}"]`)).toHaveAttribute('data-unit', other);

  // Asking for more units than exist: the card lists the shortage.
  await card.getByTestId('bx-edit').locator('summary').click();
  // The editor lists only the booking's extras; others come from the picker.
  if (!(await card.getByTestId(`bx-extra-${extraT}`).isVisible())) await card.getByTestId('bx-add-extra').selectOption(extraT);
  await card.getByTestId(`bx-extra-${extraT}`).fill('3');
  await card.getByTestId('bx-save').click();
  await expect(card.locator(`[data-testid="bx-short-item"][data-extra="${extraT}"]`)).toHaveAttribute('data-reason', 'no_stock');
});

test('the widget marks equipment that is unavailable for the dates', async ({ page }) => {
  // extraT: standalone only within 14 days of pickup (test 3); its package only within 30 days.
  expect((await db.from('extras').update({ package_window_days: 30 }).eq('id', extraT).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible();
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(60));
  await page.locator('#wf-return').fill(d(62));
  await page.getByTestId('request-adults').fill('1');
  const row = page.getByTestId(`extra-row-${extraT}`);
  await expect(row).toHaveAttribute('data-full', 'true', { timeout: 15_000 });
  await expect(row.getByTestId('unavailable-note')).toBeVisible();
  await expect(page.getByTestId(`package-${pkgT}`)).toBeDisabled();
  // extraC is free on these dates.
  await expect(page.getByTestId(`extra-row-${extraC}`)).toHaveAttribute('data-full', 'false');
});

/** Extras & packages is closed while payments are still being taken (Kevin 2026-12-29): open it. */
async function openExtras(page: import('@playwright/test').Page, card: import('@playwright/test').Locator) {
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 }).catch(() => {});
  await expect(async () => {
    if (await card.getAttribute('data-open') !== 'true') await card.getByTestId('bx-toggle').click();
    await expect(card).toHaveAttribute('data-open', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

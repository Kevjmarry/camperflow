import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Extras phase 3 — migration 114: a booking's package / extras / fees saved as a price snapshot.
// - Confirming a request saves its extras on the booking, priced once.
// - A later price-list change does not change saved lines; the contract uses the saved lines.
// - Staff add, change and remove extras; a passenger change re-prices per-passenger lines only.
// - Price overrides need a reason; every change lands in an append-only change log.
// - Anonymous visitors and other companies get nothing.
// Demo companies only. Everything created is named "E2E-BX-…" and deleted afterwards; the request
// settings and the vehicle's seats are put back as they were.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const OTHER_DEMO_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 2048) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
// The same fixed template the contract specs publish (publishing it again changes nothing).
const CONTRACT_BODY = [
  '# E2E NÁJEMNÍ SMLOUVA',
  'Rezervace {{booking.number}}, nájemce {{renter.full_name}}.',
  'Zaplaceno: {{box:ask.paid}}  Počet nocí nad 10: {{ask.nights_over_10|0}}',
  '| Pronajímatel: {{signature:staff}} | Nájemce: {{signature:renter}} |',
].join('\n');

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let originalSeats: number | null = null;
let originalSettings: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let extraA = '';   // €10 per piece
let extraP = '';   // €5 per piece per passenger
let chargeA = '';
let chargeP = '';
let bookingId = '';

interface Line { id: string; kind: string; catalog_extra_id: string | null; quantity: number; persons: number | null; calculated_amount: number; override_amount: number | null; amount: number }
interface Payload { lines: Line[]; canOverride: boolean; adults: number | null; children: number | null; log: { action: string; reason: string | null }[] }

async function cleanup() {
  if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-BX-%');
  const charges = [chargeA, chargeP].filter(Boolean);
  if (charges.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  const extras = [extraA, extraP].filter(Boolean);
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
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
  let vQuery = db.from('vehicles').select('id, seats').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;
  originalSeats = vehicles![0].seats ?? null;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('vehicles').update({ seats: 4 }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  for (const [key, label] of [['A', 'Bike rack'], ['P', 'Towels']] as const) {
    const x = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, name_i18n: { en: `E2E-BX-${label}-${RUN}` } }).select('id').single();
    expect(x.error).toBeNull();
    if (key === 'A') extraA = x.data!.id; else extraP = x.data!.id;
  }
  const a = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: extraA, name_i18n: { en: `E2E-BX-A-${RUN}` }, calc: 'per_booking', amount: 10, max_quantity: 5, active: true,
  }).select('id').single();
  expect(a.error).toBeNull();
  chargeA = a.data!.id;
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: extraP, name_i18n: { en: `E2E-BX-P-${RUN}` }, calc: 'per_booking', amount: 5, max_quantity: 5, per_person: true, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  chargeP = p.data!.id;
});

test.afterAll(async () => {
  if (!db) return;
  await cleanup();
  await db.from('vehicles').update({ seats: originalSeats }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
  if (originalSettings) await db.from('company_settings').update(originalSettings).eq('id', DEMO_COMPANY_ID);
});

async function apply(page: Page, body: Record<string, unknown>) {
  const res = await page.request.post(`/api/staff/bookings/${bookingId}/extras`, { data: { action: 'apply', ...body } });
  return { status: res.status(), json: (await res.json()) as Payload & { error?: string } };
}
const line = (p: Payload, catalogId: string) => p.lines.find((l) => l.kind === 'extra' && l.catalog_extra_id === catalogId);

test('confirming a request saves its extras on the booking, priced once', async ({ page }) => {
  const termsId = await demoTermsId(db);
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(0), p_return_date: d(4),
    p_guest_name: `E2E-BX-${RUN}`, p_guest_email: `e2e+bx-${RUN}@example.com`, p_locale: 'en', p_terms_document_id: termsId,
    p_extras: { [extraA]: 2, [extraP]: 1 }, p_adults: 2, p_children: 0,
  });
  expect(error).toBeNull();
  const req = data as { ok: boolean; id?: string; error?: string };
  expect(req, JSON.stringify(req)).toMatchObject({ ok: true });

  await page.goto(`/${LOCALE}/staff/operations`); // sets up the session for page.request
  const res = await page.request.post(`/api/staff/requests/${req.id}/confirm`, { data: {} });
  const out = await res.json();
  expect(res.status(), JSON.stringify(out)).toBe(200);
  expect(out).toMatchObject({ ok: true, extrasSaved: true });
  bookingId = out.bookingId;
  await db.from('bookings').update({ booking_number: `${E2E_BOOKING_PREFIX}BX-${RUN}` }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);

  const { data: b } = await db.from('bookings').select('adults, children').eq('id', bookingId).single();
  expect(b).toEqual({ adults: 2, children: 0 });
  const got = await (await page.request.get(`/api/staff/bookings/${bookingId}/extras`)).json() as Payload;
  expect(line(got, extraA)).toMatchObject({ quantity: 2, amount: 20 });
  expect(line(got, extraP)).toMatchObject({ quantity: 1, persons: 2, amount: 10 });
  expect(got.log.filter((l) => l.action === 'add').length).toBeGreaterThanOrEqual(2);
});

test('a price-list change does not change saved lines; the contract uses them', async ({ page }) => {
  expect((await db.from('booking_charges').update({ amount: 50 }).eq('id', chargeA).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/operations`);

  // Same selection, one more passenger: the bike rack keeps its saved price, towels are re-priced.
  const r = await apply(page, { adults: 3, children: 0, extras: { [extraA]: 2, [extraP]: 1 } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(line(r.json, extraA)).toMatchObject({ quantity: 2, amount: 20 });
  expect(line(r.json, extraP)).toMatchObject({ persons: 3, amount: 15 });

  // The contract part publishes an E2E template: Demo B only, so the Alpine demo keeps its sample contract.
  if (DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID) return;
  const pub = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'individual', locale: 'cs', title: 'E2E smlouva (FO)', body: CONTRACT_BODY } });
  expect(pub.status()).toBe(200);
  const c = await page.request.post(`/api/staff/bookings/${bookingId}/contract`, { data: { locale: 'cs' } });
  expect(c.status()).toBe(200);
  const values = (await c.json()).values as Record<string, unknown>;
  // Saved: 20 + 15 = 35. The current price list would give 2 × 50 + 15 = 115.
  expect(String(values['price.extras'])).toMatch(/35[,.]00/);
  const table = Object.values(values).find((v) => typeof v === 'string' && v.includes(`E2E-BX-Bike rack-${RUN}`));
  expect(table, 'the contract lists the saved bike rack line').toBeTruthy();
});

test('staff change quantities and remove extras; changed lines get the current price', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const more = await apply(page, { adults: 3, children: 0, extras: { [extraA]: 3, [extraP]: 1 } });
  expect(more.status).toBe(200);
  expect(line(more.json, extraA)).toMatchObject({ quantity: 3, amount: 150 });

  const bad = await apply(page, { adults: 3, children: 2, extras: { [extraA]: 3 } });
  expect(bad).toMatchObject({ status: 400, json: { error: 'too_many_guests' } });
  const bad2 = await apply(page, { adults: 0, extras: {} });
  expect(bad2).toMatchObject({ status: 400, json: { error: 'invalid_input' } });

  const removed = await apply(page, { adults: 3, children: 0, extras: { [extraP]: 1 } });
  expect(removed.status).toBe(200);
  expect(line(removed.json, extraA)).toBeUndefined();
  expect(line(removed.json, extraP)).toMatchObject({ amount: 15 });
  const actions = removed.json.log.map((l) => l.action);
  expect(actions).toEqual(expect.arrayContaining(['add', 'change', 'remove']));
});

test('a price override needs a reason and is logged', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const before = await (await page.request.get(`/api/staff/bookings/${bookingId}/extras`)).json() as Payload;
  expect(before.canOverride, 'the demo staff user is a manager').toBe(true);
  const towels = line(before, extraP)!;

  const noReason = await page.request.post(`/api/staff/bookings/${bookingId}/extras`, { data: { action: 'override', lineId: towels.id, amount: 1, reason: '' } });
  expect(noReason.status()).toBe(400);
  expect((await noReason.json()).error).toBe('reason_required');
  // Directly in the database too: an override without a reason is refused.
  const direct = await db.from('booking_extras').update({ override_amount: 1 }).eq('id', towels.id).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(direct.error).not.toBeNull();

  const ok = await page.request.post(`/api/staff/bookings/${bookingId}/extras`, { data: { action: 'override', lineId: towels.id, amount: 9.5, reason: 'E2E loyal customer' } });
  expect(ok.status()).toBe(200);
  const after = (await ok.json()) as Payload;
  expect(line(after, extraP)).toMatchObject({ calculated_amount: 15, override_amount: 9.5, amount: 9.5 });
  expect(after.log.find((l) => l.action === 'override')).toMatchObject({ reason: 'E2E loyal customer' });
  const { data: row } = await db.from('booking_extras').select('override_by, override_at').eq('id', towels.id).single();
  expect(row!.override_by).toBeTruthy();
  expect(row!.override_at).toBeTruthy();
});

test('the change log cannot be edited, deleted or written directly', async () => {
  const { data: entries } = await db.from('booking_extras_log').select('id').eq('booking_id', bookingId);
  expect(entries!.length).toBeGreaterThan(0);
  const id = entries![0].id;
  const upd = await db.from('booking_extras_log').update({ reason: 'E2E tamper' }).eq('id', id).select('id');
  expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
  const del = await db.from('booking_extras_log').delete().eq('id', id).select('id');
  expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
  const ins = await db.from('booking_extras_log').insert({ company_id: DEMO_COMPANY_ID, booking_id: bookingId, action: 'add' });
  expect(ins.error).not.toBeNull();
  const { data: still } = await db.from('booking_extras_log').select('id, reason').eq('id', id).single();
  expect(still!.reason).not.toBe('E2E tamper');
});

test('anonymous visitors and other companies get nothing', async ({ playwright, baseURL }) => {
  for (const table of ['booking_extras', 'booking_extras_log']) {
    const read = await anon.from(table).select('*').limit(5);
    expect(read.data ?? [], table).toEqual([]);
  }
  const anonWrite = await anon.from('booking_extras').insert({ company_id: DEMO_COMPANY_ID, booking_id: bookingId, kind: 'extra', calculated_amount: 1 });
  expect(anonWrite.error).not.toBeNull();
  const cross = await db.from('booking_extras').insert({ company_id: OTHER_DEMO_ID, booking_id: bookingId, kind: 'extra', calculated_amount: 1 });
  expect(cross.error).not.toBeNull();
  const otherRows = await db.from('booking_extras').select('id').eq('company_id', OTHER_DEMO_ID);
  expect(otherRows.data ?? []).toEqual([]);

  // Signed out, but still past Vercel's preview protection (so the answer comes from our route).
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get(`/api/staff/bookings/${bookingId}/extras`)).status()).toBe(401);
  expect((await ctx.post(`/api/staff/bookings/${bookingId}/extras`, { data: { action: 'apply', extras: {} } })).status()).toBe(401);
  await ctx.dispose();
});

test('the booking page shows the saved lines and staff add an extra', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('booking-extras');
  await expect(card).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await openExtras(page, card);
  const towels = card.locator(`[data-testid="bx-line"][data-catalog="${extraP}"]`);
  await expect(towels).toHaveAttribute('data-overridden', 'true');
  await expect(towels.getByTestId('bx-line-amount')).toHaveAttribute('data-amount', '9.50');
  await expect(towels.getByTestId('bx-line-override-reason')).toContainText('E2E loyal customer');

  await card.getByTestId('bx-edit').locator('summary').click();
  await expect(card.getByTestId('bx-adults')).toHaveValue('3');
  // The editor lists only the booking's extras; others come from the picker.
  if (!(await card.getByTestId(`bx-extra-${extraA}`).isVisible())) await card.getByTestId('bx-add-extra').selectOption(extraA);
  await card.getByTestId(`bx-extra-${extraA}`).fill('1');
  await card.getByTestId('bx-save').click();
  await expect(card.getByTestId('bx-msg')).toHaveAttribute('data-kind', 'ok');
  const rack = card.locator(`[data-testid="bx-line"][data-catalog="${extraA}"]`);
  await expect(rack.getByTestId('bx-line-amount')).toHaveAttribute('data-amount', '50.00');
  // The overridden towels line was not touched.
  await expect(towels.getByTestId('bx-line-amount')).toHaveAttribute('data-amount', '9.50');
  await card.getByTestId('bx-log').locator('summary').click();
  await expect(card.getByTestId('bx-log-entry').first()).toBeVisible();
});

/** Extras & packages is closed while payments are still being taken (Kevin 2026-12-29): open it. */
async function openExtras(page: import('@playwright/test').Page, card: import('@playwright/test').Locator) {
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 }).catch(() => {});
  await expect(async () => {
    if (await card.getAttribute('data-open') !== 'true') await card.getByTestId('bx-toggle').click();
    await expect(card).toHaveAttribute('data-open', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

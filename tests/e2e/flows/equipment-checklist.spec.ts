import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID, E2E_BOOKING_PREFIX, STAFF_SESSION_FILE } from '../fixtures/demo-guard';
import { createTestBooking, prepareReturnForCompletion, type TestBooking } from '../fixtures/checklist-data';
import { checkTemplate } from '../../../lib/contracts/template';
import { CONTRACT_FIELDS, CONTRACT_BOXES } from '../../../lib/contracts/fields';

// Extras phase 5 — migration 117: the booking's equipment on the handover and return checklists.
// - The list comes from the booking's saved extras: units (label, serial), parts, quantities.
// - Handover ticks; return ok / damaged / missing with a note; damaged or missing units are
//   blocked automatically (and released again when corrected); the return can't be completed
//   until every item is marked; nothing changes after completion.
// - {{equipment.table}} in the contract. Anonymous visitors and other companies get nothing.
// Demo companies only. Everything created is named "E2E-EQC-…" and deleted afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const NO_UUID = '00000000-0000-4000-8000-000000000000';
const CONTRACT_BODY = [
  '# E2E NÁJEMNÍ SMLOUVA',
  'Rezervace {{booking.number}}, nájemce {{renter.full_name}}.',
  'Zaplaceno: {{box:ask.paid}}  Počet nocí nad 10: {{ask.nights_over_10|0}}',
  '| Pronajímatel: {{signature:staff}} | Nájemce: {{signature:renter}} |',
].join('\n');

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let extraT = '';   // tracked, with parts
let extraC = '';   // counted
const charges: string[] = [];
let unit1 = '';
let unit2 = '';
let holdKey = '';
const otherBookings: string[] = [];

interface Item { key: string; extra_id: string; quantity: number; unit_id: string | null; unit_label: string | null; serial: string | null; components: Record<string, string>[] | null }
interface Items { ok: boolean; error?: string; has_lines?: boolean; items?: Item[]; checks?: { stage: string; item_key: string; status: string }[] }

const items = async (bookingId = tb.bookingId) => (await db.rpc('booking_equipment_items', { p_booking_id: bookingId })).data as Items;
const record = async (stage: string, key: string, status: string | null, note: string | null = null, qty: number | null = null) =>
  (await db.rpc('record_equipment_check', {
    p_booking_id: tb.bookingId, p_stage: stage, p_item_key: key, p_status: status, p_missing_quantity: qty, p_note: note,
  })).data as { ok: boolean; error?: string; blocked?: boolean };
const unitRow = async (id: string) =>
  (await db.from('extra_units').select('status, block_reason').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single()).data as { status: string; block_reason: string | null };

async function openChecklist(page: Page, instanceId: string) {
  await page.goto(`/${LOCALE}/staff/checklists/${instanceId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await expect(page.getByTestId('eq-section')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

test.beforeAll(async ({ browser, baseURL }) => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const t = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'tracked', name_i18n: { en: `E2E-EQC-Starlink-${RUN}` },
    components: [{ en: 'Dish' }, { en: 'Router' }],
  }).select('id').single();
  expect(t.error).toBeNull();
  extraT = t.data!.id;
  const c = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-EQC-Chairs-${RUN}` } }).select('id').single();
  expect(c.error).toBeNull();
  extraC = c.data!.id;
  for (const id of [extraT, extraC]) {
    const ch = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: id, name_i18n: { en: `E2E-EQC-charge-${RUN}` }, calc: 'per_booking', amount: 10, max_quantity: 5, active: true,
    }).select('id').single();
    expect(ch.error).toBeNull();
    charges.push(ch.data!.id);
  }
  const units = await db.from('extra_units').insert([
    { company_id: DEMO_COMPANY_ID, extra_id: extraT, label: '#1', serial: `SN-${RUN}`, sort_order: 0 },
    { company_id: DEMO_COMPANY_ID, extra_id: extraT, label: '#2', sort_order: 1 },
  ]).select('id, label');
  expect(units.error).toBeNull();
  unit1 = units.data!.find((u) => u.label === '#1')!.id;
  unit2 = units.data!.find((u) => u.label === '#2')!.id;

  tb = await createTestBooking(db);
  // Save the extras on the booking through the staff screen's API (prices them and reserves units).
  const ctx = await browser.newContext({ baseURL, storageState: STAFF_SESSION_FILE });
  const page = await ctx.newPage();
  await page.goto(`/${LOCALE}/staff/operations`);
  const res = await page.request.post(`/api/staff/bookings/${tb.bookingId}/extras`, {
    data: { action: 'apply', adults: 1, children: 0, extras: { [extraT]: 1, [extraC]: 3 } },
  });
  expect(res.status(), await res.text()).toBe(200);
  await ctx.close();
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  for (const id of otherBookings) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('extra_units').delete().eq('company_id', DEMO_COMPANY_ID).in('extra_id', [extraT, extraC].filter(Boolean));
  if (charges.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  const extras = [extraT, extraC].filter(Boolean);
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
});

test('the equipment list comes from the saved extras: units, serials, parts, quantities', async () => {
  const r = await items();
  expect(r).toMatchObject({ ok: true, has_lines: true });
  const t = r.items!.filter((i) => i.extra_id === extraT);
  expect(t).toHaveLength(1);
  expect(t[0]).toMatchObject({ quantity: 1, unit_id: unit1, unit_label: '#1', serial: `SN-${RUN}` });
  expect(t[0].key).toMatch(/^hold:/);
  expect((t[0].components ?? []).map((x) => x.en)).toEqual(['Dish', 'Router']);
  holdKey = t[0].key;
  expect(r.items!.find((i) => i.extra_id === extraC)).toMatchObject({ key: `extra:${extraC}`, quantity: 3, unit_id: null });

  // Anonymous visitors and unknown bookings get nothing; checks are written only by the function.
  expect((await anon.rpc('booking_equipment_items', { p_booking_id: tb.bookingId })).error).not.toBeNull();
  expect((await anon.rpc('record_equipment_check', { p_booking_id: tb.bookingId, p_stage: 'return', p_item_key: holdKey, p_status: 'ok' })).error).not.toBeNull();
  expect(await items(NO_UUID)).toMatchObject({ ok: false, error: 'not_found' });
  const direct = await db.from('booking_equipment_checks').insert({
    company_id: DEMO_COMPANY_ID, booking_id: tb.bookingId, stage: 'return', item_key: holdKey, extra_id: extraT, status: 'ok',
  });
  expect(direct.error).not.toBeNull();

  // Bad input is refused.
  expect(await record('handover', holdKey, 'damaged', 'E2E nope')).toMatchObject({ ok: false, error: 'invalid_input' });
  expect(await record('return', holdKey, 'damaged')).toMatchObject({ ok: false, error: 'note_required' });
  expect(await record('return', 'extra:does-not-exist', 'ok')).toMatchObject({ ok: false, error: 'invalid_item' });
  expect(await record('return', `hold:${NO_UUID}`, 'ok')).toMatchObject({ ok: false, error: 'invalid_item' });
});

test('a unit back damaged is blocked, released when corrected, and not offered to the next booking', async () => {
  expect(await record('return', holdKey, 'damaged', 'E2E cracked dish')).toMatchObject({ ok: true, blocked: true });
  const blocked = await unitRow(unit1);
  expect(blocked.status).toBe('blocked');
  expect(blocked.block_reason).toContain(tb.bookingNumber);
  expect(blocked.block_reason).toContain('E2E cracked dish');

  expect(await record('return', holdKey, 'ok')).toMatchObject({ ok: true });
  expect(await unitRow(unit1)).toEqual({ status: 'available', block_reason: null });

  expect(await record('return', holdKey, 'missing', 'E2E not in the van')).toMatchObject({ ok: true, blocked: true });
  expect((await unitRow(unit1)).status).toBe('blocked');

  // A later booking is never given the blocked unit.
  const { data: b } = await db.from('bookings').select('pickup_at, return_at').eq('id', tb.bookingId).single();
  const other = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}EQC-${RUN}`, status: 'draft',
    pickup_at: new Date(Date.parse(b!.pickup_at) + 30 * 86_400_000).toISOString(),
    return_at: new Date(Date.parse(b!.return_at) + 30 * 86_400_000).toISOString(),
    customer_name: 'E2E-EQC', customer_phone: '+000000000',
  }).select('id').single();
  expect(other.error).toBeNull();
  otherBookings.push(other.data!.id);
  const res = await db.rpc('reserve_booking_equipment', {
    p_booking_id: other.data!.id, p_extras: { [extraT]: 1 }, p_package_id: null, p_package_skip: [], p_adults: 1, p_children: 0,
  });
  expect(res.data).toMatchObject({ ok: true });
  const { data: h } = await db.from('equipment_holds').select('unit_id').eq('booking_id', other.data!.id);
  expect(h).toEqual([{ unit_id: unit2 }]);
});

test('handover: staff tick each item on the checklist', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const section = page.getByTestId('eq-section');
  await expect(section).toHaveAttribute('data-stage', 'handover');
  await expect(section.getByTestId('eq-item')).toHaveCount(2);
  const starlink = section.locator(`[data-testid="eq-item"][data-key="${holdKey}"]`);
  await expect(starlink).toContainText('#1');
  await expect(starlink.getByTestId('eq-parts')).toContainText('Dish, Router');
  await starlink.getByTestId('eq-tick').check();
  await expect(starlink).toHaveAttribute('data-status', 'ok', { timeout: 15_000 });
  const r = await items();
  expect(r.checks!.some((c) => c.stage === 'handover' && c.item_key === holdKey && c.status === 'ok')).toBe(true);
});

test('return: every item must be marked before completing; nothing changes afterwards', async ({ page }) => {
  await prepareReturnForCompletion(db, tb);
  await openChecklist(page, tb.returnId);
  const section = page.getByTestId('eq-section');
  await expect(section).toHaveAttribute('data-stage', 'return');
  // The Starlink was marked missing (previous test): shown with its note and the block.
  const starlink = section.locator(`[data-testid="eq-item"][data-key="${holdKey}"]`);
  await expect(starlink).toHaveAttribute('data-status', 'missing');
  await expect(starlink.getByTestId('eq-blocked')).toBeVisible();

  // The chairs aren't marked yet: completing is refused.
  await page.getByTestId('return-complete-button').click();
  await expect(page.getByTestId('return-blocked-error')).toBeVisible({ timeout: 15_000 });

  // One chair is missing.
  const chairs = section.locator(`[data-testid="eq-item"][data-key="extra:${extraC}"]`);
  await chairs.getByTestId('eq-missing').click();
  await chairs.getByTestId('eq-note').fill('E2E one chair left at the campsite');
  await chairs.getByTestId('eq-missing-qty').fill('1');
  await chairs.getByTestId('eq-save').click();
  await expect(chairs).toHaveAttribute('data-status', 'missing', { timeout: 15_000 });
  await expect(section.getByTestId('eq-deposit-note')).toBeVisible();

  await page.getByTestId('return-complete-button').click();
  await expect.poll(async () => (await db.from('checklist_instances').select('status').eq('id', tb.returnId).single()).data?.status,
    { timeout: 30_000 }).toBe('completed');
  expect(await record('return', `extra:${extraC}`, 'ok')).toMatchObject({ ok: false, error: 'locked' });
  const { data: saved } = await db.from('booking_equipment_checks').select('status, missing_quantity, note')
    .eq('booking_id', tb.bookingId).eq('item_key', `extra:${extraC}`).eq('stage', 'return').single();
  expect(saved).toEqual({ status: 'missing', missing_quantity: 1, note: 'E2E one chair left at the campsite' });
});

test('the contract lists the equipment with units, serials and parts', async ({ page }) => {
  test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes an E2E contract template: Demo B only, so the Alpine demo keeps its sample contract');
  expect(checkTemplate(`${CONTRACT_BODY}\n{{equipment.table}}\n`.padEnd(120, ' '), { fields: CONTRACT_FIELDS, boxes: CONTRACT_BOXES })).toEqual([]);
  await page.goto(`/${LOCALE}/staff/operations`);
  const pub = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'individual', locale: 'cs', title: 'E2E smlouva (FO)', body: CONTRACT_BODY } });
  expect(pub.status()).toBe(200);
  const c = await page.request.post(`/api/staff/bookings/${tb.bookingId}/contract`, { data: { locale: 'cs' } });
  expect(c.status(), await c.text()).toBe(200);
  const table = String((await c.json()).values['equipment.table'] ?? '');
  expect(table).toContain(`E2E-EQC-Starlink-${RUN}`);
  expect(table).toContain(`#1 · SN-${RUN}`);
  expect(table).toContain('Dish, Router');
  expect(table).toContain(`E2E-EQC-Chairs-${RUN} × 3`);
});

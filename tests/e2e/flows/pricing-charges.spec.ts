import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Booking system PR 2 — migration 094: fees, priced extras, packages, per-vehicle overrides.
// Alpine demo company only. Fees/packages this spec creates are named "E2E-…"; extras are only
// priced for a demo catalog extra that has no price yet. Everything created is deleted afterwards
// (deleting a charge also deletes its package items and overrides).

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let freeExtraIds: string[] = [];   // active catalog extras without a price row
const created: string[] = [];      // booking_charges ids to delete afterwards

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  expect(vehicles?.length, 'demo company needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;

  const { data: settings } = await db.from('company_settings').select('extras_catalog').eq('id', DEMO_COMPANY_ID).single();
  const catalog = ((settings?.extras_catalog ?? []) as { id: string; active: boolean }[]).filter((x) => x.active);
  const { data: priced } = await db.from('booking_charges').select('catalog_extra_id').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'extra');
  const taken = new Set((priced ?? []).map((p) => p.catalog_extra_id));
  freeExtraIds = catalog.map((x) => x.id).filter((id) => !taken.has(id));
});

test.afterAll(async () => {
  if (created.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', created);
});

async function insertCharge(row: Record<string, unknown>) {
  const res = await db.from('booking_charges').insert({ company_id: DEMO_COMPANY_ID, ...row }).select('id').single();
  if (res.data?.id) created.push(res.data.id);
  return res;
}

test('fees: percent up to 100, no negative amounts, a name is required', async () => {
  const ok = await insertCharge({ kind: 'fee', name_i18n: { en: `E2E-Fee-${RUN}` }, calc: 'percent', amount: 5 });
  expect(ok.error).toBeNull();

  for (const bad of [
    { kind: 'fee', name_i18n: { en: `E2E-Bad1-${RUN}` }, calc: 'percent', amount: 150 },
    { kind: 'fee', name_i18n: { en: `E2E-Bad2-${RUN}` }, calc: 'per_booking', amount: -1 },
    { kind: 'fee', calc: 'per_booking', amount: 10 },                                        // no name
    { kind: 'package', name_i18n: { en: `E2E-Bad3-${RUN}` }, calc: 'percent', amount: 10 }, // % only for fees
  ]) {
    const res = await insertCharge(bad);
    expect(res.error?.code, JSON.stringify(bad)).toBe('23514');
  }
});

test('extras: one price per catalog extra, and only with a catalog extra', async () => {
  test.skip(freeExtraIds.length === 0, 'every demo extra already has a price');
  const extraId = freeExtraIds[0];

  const ok = await insertCharge({ kind: 'extra', catalog_extra_id: extraId, calc: 'per_unit', amount: 12, max_quantity: 3 });
  expect(ok.error).toBeNull();
  const dup = await insertCharge({ kind: 'extra', catalog_extra_id: extraId, calc: 'per_booking', amount: 1 });
  expect(dup.error?.code).toBe('23505');
  const noCatalog = await insertCharge({ kind: 'extra', calc: 'per_booking', amount: 1 });
  expect(noCatalog.error?.code).toBe('23514');

  // Remove it again so the UI test below can price a free extra.
  await db.from('booking_charges').delete().eq('id', ok.data!.id);
});

test('packages hold extras; items can only belong to a package', async () => {
  const pkg = await insertCharge({ kind: 'package', name_i18n: { en: `E2E-VIP-${RUN}` }, calc: 'per_booking', amount: 199 });
  expect(pkg.error).toBeNull();
  const item = await db.from('booking_package_items')
    .insert({ company_id: DEMO_COMPANY_ID, package_id: pkg.data!.id, catalog_extra_id: 'e2e-linen', quantity: 2 });
  expect(item.error).toBeNull();

  const fee = await insertCharge({ kind: 'fee', name_i18n: { en: `E2E-Fee2-${RUN}` }, calc: 'per_booking', amount: 20 });
  const wrong = await db.from('booking_package_items')
    .insert({ company_id: DEMO_COMPANY_ID, package_id: fee.data!.id, catalog_extra_id: 'e2e-linen', quantity: 1 });
  expect(wrong.error).not.toBeNull();
});

test('per-vehicle overrides: must change something, and only for own vehicles', async () => {
  const fee = await insertCharge({ kind: 'fee', name_i18n: { en: `E2E-Fee3-${RUN}` }, calc: 'per_booking', amount: 30 });
  const base = { company_id: DEMO_COMPANY_ID, charge_id: fee.data!.id };

  expect((await db.from('booking_charge_overrides').insert({ ...base, vehicle_id: vehicleId, disabled: true })).error).toBeNull();
  const noop = await db.from('booking_charge_overrides').update({ disabled: false, amount: null }).eq('charge_id', fee.data!.id).select('id');
  expect(noop.error?.code).toBe('23514');
  const foreign = await db.from('booking_charge_overrides').insert({ ...base, vehicle_id: crypto.randomUUID(), amount: 5 });
  expect(foreign.error).not.toBeNull();
});

test('anonymous visitors and other companies have no access', async () => {
  for (const table of ['booking_charges', 'booking_package_items', 'booking_charge_overrides']) {
    const read = await anon.from(table).select('id').limit(1);
    expect(`${read.error?.code} ${read.error?.message}`, `${table} anon read`).toMatch(/42501|permission denied/i);
  }
  const anonWrite = await anon.from('booking_charges')
    .insert({ company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: { en: 'E2E-anon' }, calc: 'per_booking', amount: 1 });
  expect(anonWrite.error).not.toBeNull();

  const otherCompany = await db.from('booking_charges')
    .insert({ company_id: crypto.randomUUID(), kind: 'fee', name_i18n: { en: `E2E-Other-${RUN}` }, calc: 'per_booking', amount: 1 });
  expect(otherCompany.error).not.toBeNull();
  const others = await db.from('booking_charges').select('id').neq('company_id', DEMO_COMPANY_ID);
  expect(others.data ?? []).toHaveLength(0);
});

test('pricing page: add a fee with a per-vehicle switch-off, and price an extra', async ({ page }) => {
  const name = `E2E-UIFee-${RUN}`;
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('add-fee')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  // New fee
  await page.getByTestId('add-fee').click();
  const newCard = page.getByTestId('charge-card-new-fee');
  await newCard.getByTestId('charge-name').fill(name);
  await newCard.getByTestId('charge-amount').fill('25');
  await newCard.getByTestId('charge-save').click();

  // After saving, the card is reloaded under its database id.
  let feeId = '';
  await expect.poll(async () => {
    const { data } = await db.from('booking_charges').select('id, name_i18n').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'fee');
    feeId = (data ?? []).find((r) => Object.values(r.name_i18n ?? {}).includes(name))?.id ?? '';
    return feeId;
  }, { timeout: 15_000 }).not.toBe('');
  created.push(feeId);
  const card = page.getByTestId(`charge-card-${feeId}`);
  await expect(card.getByTestId('charge-name')).toHaveValue(name);

  // Switch it off for one vehicle (under Advanced)
  await card.getByTestId('charge-more').locator('summary').first().click();
  await card.locator('summary').filter({ hasText: /^Per vehicle/ }).click();
  await card.getByTestId(`override-on-${vehicleId}`).uncheck();
  await card.getByTestId('charge-save').click();
  await expect(card.getByTestId('charge-msg')).toHaveText('Saved');
  const { data: ov } = await db.from('booking_charge_overrides').select('disabled').eq('charge_id', feeId).eq('vehicle_id', vehicleId).single();
  expect(ov?.disabled).toBe(true);

  // Price a demo extra that has no price yet
  test.skip(freeExtraIds.length === 0, 'every demo extra already has a price');
  const extraId = freeExtraIds[0];
  // One form: open the extra, type a price (that offers it online), one Save for name and price.
  const extraCard = page.locator(`[data-catalog-id="${extraId}"]`);
  await extraCard.getByTestId('catalog-extra-toggle').click();
  await extraCard.getByTestId('charge-amount').fill('7');
  await expect(extraCard.getByTestId('charge-offer')).toBeChecked();
  await extraCard.getByTestId('charge-maxqty').fill('3');
  await extraCard.getByTestId('catalog-save').click();

  let extra: { id: string; amount: number; max_quantity: number; active: boolean } | null = null;
  await expect.poll(async () => {
    extra = (await db.from('booking_charges').select('id, amount, max_quantity, active')
      .eq('company_id', DEMO_COMPANY_ID).eq('catalog_extra_id', extraId).maybeSingle()).data;
    return extra ? [Number(extra.amount), extra.max_quantity, extra.active] : null;
  }, { timeout: 15_000 }).toEqual([7, 3, true]);
  created.push(extra!.id);

  // Closed again after saving: its line shows the price.
  await page.reload();
  const again = page.locator(`[data-catalog-id="${extraId}"]`);
  await expect(again.getByTestId('extra-summary')).toContainText('7', { timeout: 60_000 });
  await again.getByTestId('catalog-extra-toggle').click();
  await expect(again.getByTestId('charge-amount')).toHaveValue('7');
});

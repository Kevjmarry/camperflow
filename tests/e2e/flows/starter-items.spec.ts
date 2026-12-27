import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { STARTER_ITEMS, alreadyHas, addStarterItems, loadExistingNames, starterExtraId, type StarterItem } from '../../../lib/pricing/starterItems';

// Starter list of fees, included items and extras (Kevin 2026-12-15): the usual items, in all 5
// languages, without prices; new companies get them at sign-up, existing ones pick them on Pricing.
// Adds at most one fee, one included item and one extra to the demo company and removes them after.

const LOCALE = 'en';
const LANGS = ['en', 'de', 'sk', 'cs', 'pl'] as const;

let db: SupabaseClient;
let admin = false;
const addedExtraIds: string[] = [];
const addedFeeIds: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', user!.id).single();
  admin = me!.role === 'admin';
});

test.afterAll(async () => {
  if (addedFeeIds.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', addedFeeIds);
  if (addedExtraIds.length) {
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('catalog_extra_id', addedExtraIds);
    await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', addedExtraIds);
  }
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the list: 2 fees, 10 included, 16 extras, every name in all 5 languages', () => {
  expect(STARTER_ITEMS).toHaveLength(28);
  expect(STARTER_ITEMS.filter((i) => i.group === 'fee')).toHaveLength(2);
  expect(STARTER_ITEMS.filter((i) => i.group === 'included')).toHaveLength(10);
  expect(STARTER_ITEMS.filter((i) => i.group === 'extra')).toHaveLength(16);
  expect(new Set(STARTER_ITEMS.map((i) => i.key)).size).toBe(28);
  for (const l of LANGS) {
    const names = STARTER_ITEMS.map((i) => i.name[l]?.trim());
    expect(names.every((s) => !!s && s.length <= 100), l).toBe(true);
    expect(new Set(names.map((s) => s!.toLowerCase())).size, `${l}: no two items with the same name`).toBe(28);
  }
});

test('an item the company has (same starter item, or the same name in any language) is not offered again', () => {
  const bike = STARTER_ITEMS.find((i) => i.key === 'bike_rack')!;
  const none = { extraIds: new Set<string>(), names: new Set<string>() };
  expect(alreadyHas(bike, none)).toBe(false);
  expect(alreadyHas(bike, { ...none, extraIds: new Set([starterExtraId('bike_rack')]) })).toBe(true);
  expect(alreadyHas(bike, { ...none, names: new Set(['nosič bicyklov']) })).toBe(true); // Slovak name, any case
});

test('Pricing → "Add the usual items" adds the ticked items; fees wait for a price, extras are not offered yet', async ({ page }) => {
  test.skip(!admin, 'the e2e login is not a company admin');
  const existing = await loadExistingNames(db, DEMO_COMPANY_ID);
  expect(existing).not.toBeNull();
  const missing = STARTER_ITEMS.filter((i) => !alreadyHas(i, existing!));
  const pick = (g: StarterItem['group']) => missing.find((i) => i.group === g);
  const fee = pick('fee'), inc = pick('included'), ex = pick('extra');
  test.skip(!fee || !inc || !ex, 'the demo company already has every item of a group');
  const chosen = [fee!, inc!, ex!];

  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  const box = page.getByTestId('starter-items');
  await expect(box).toHaveAttribute('data-count', String(missing.length), { timeout: 60_000 });
  await box.getByTestId('starter-open').click();
  // All ticked at first: untick everything but the three chosen.
  for (const i of missing) await expect(box.getByTestId(`starter-item-${i.key}`)).toBeChecked();
  // Retried: a late re-render of the page can tick the list again while unticking.
  await expect(async () => {
    for (const i of missing) {
      const cb = box.getByTestId(`starter-item-${i.key}`);
      if (!chosen.includes(i) && await cb.isChecked()) await cb.uncheck({ timeout: 5_000 });
    }
    await expect(box.getByTestId('starter-add')).toContainText('(3)', { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await box.getByTestId('starter-add').click();
  await expect(page.getByTestId('starter-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });

  // In the database: the extra rows with all 5 names, a free charge for the included one, the fee off at 0.
  addedExtraIds.push(starterExtraId(inc!.key), starterExtraId(ex!.key));
  const { data: extras } = await db.from('extras').select('id, name_i18n, active').eq('company_id', DEMO_COMPANY_ID).in('id', addedExtraIds);
  expect(extras).toHaveLength(2);
  for (const x of extras!) for (const l of LANGS) expect((x.name_i18n as Record<string, string>)[l]).toBeTruthy();
  const { data: incCharge } = await db.from('booking_charges').select('calc, active').eq('company_id', DEMO_COMPANY_ID).eq('catalog_extra_id', starterExtraId(inc!.key));
  expect(incCharge).toEqual([{ calc: 'free', active: true }]);
  const { count: exCharges } = await db.from('booking_charges').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID).eq('catalog_extra_id', starterExtraId(ex!.key));
  expect(exCharges).toBe(0);
  const { data: fees } = await db.from('booking_charges').select('id, amount, active, name_i18n').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'fee').eq('name_i18n->>en', fee!.name.en);
  expect(fees).toHaveLength(1);
  addedFeeIds.push(fees![0].id as string);
  expect(Number(fees![0].amount)).toBe(0);
  expect(fees![0].active).toBe(false);
  expect((fees![0].name_i18n as Record<string, string>).pl).toBe(fee!.name.pl);

  // Added once only: the three are gone from the list, and adding them again adds nothing.
  for (const i of chosen) await expect(page.getByTestId(`starter-item-${i.key}`)).toHaveCount(0);
  expect(await addStarterItems(db, DEMO_COMPANY_ID, chosen.map((i) => i.key))).toEqual({ added: 0, error: null });

  // The extra waits under "Needs a price"; the included item is in the Included box.
  await expect(page.getByTestId('extras-box-paid').getByTestId('catalog-group-unpriced')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('extras-box-free')).toContainText(inc!.name.en);

  // The fee says it has no price yet; typing a price switches it on, and Save keeps both.
  const card = page.getByTestId(`charge-card-${addedFeeIds[0]}`);
  await expect(card.getByTestId('charge-summary')).toHaveText('No price yet', { timeout: 30_000 });
  await card.getByTestId('charge-edit').click();
  const open = page.getByTestId(`charge-card-${addedFeeIds[0]}`);
  await expect(open.getByTestId('charge-amount')).toHaveValue('');
  await open.getByTestId('charge-amount').fill('49');
  await expect(open.getByTestId('charge-active')).toBeChecked();
  await open.getByTestId('charge-save').click();
  await expect.poll(async () => {
    const { data } = await db.from('booking_charges').select('amount, active').eq('id', addedFeeIds[0]).single();
    return data ? `${Number(data.amount)}-${data.active}` : '';
  }, { timeout: 15_000 }).toBe('49-true');
});

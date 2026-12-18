import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { quote, isSkippable, type PricingData, type PricingCharge, type PricingPackageItem } from '../../../lib/booking/pricing';

// Extras system phases 1+2 — migration 112: extras catalogue tables, package parts with included
// nights and extension prices, per-passenger and free charges, min/max, passengers on requests.
// Demo companies only. Everything this spec creates is named "E2E-…" and deleted afterwards; the
// vehicle's seats and the request settings are put back as they were.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const OTHER_DEMO_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 2048) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

// ── The calculator (no browser, no database) ─────────────────────────────────

const V = 'veh-1';
const VIP: PricingCharge = {
  id: 'vip', kind: 'package', catalog_extra_id: null, name_i18n: { en: 'VIP' }, description_i18n: null,
  calc: 'per_booking', amount: 199, max_quantity: 1,
};
const device = (id: string): PricingPackageItem =>
  ({ package_id: 'vip', catalog_extra_id: id, quantity: 1, included_units: 10, extension_amount: 5, optional: true });
function data(patch: Partial<PricingData> = {}): PricingData {
  return {
    unit: 'night', currency: 'EUR', seasons: [],
    rates: [{ vehicle_id: V, season_id: null, price: 0, min_nights: 1 }],
    charges: [VIP], overrides: [],
    package_items: [device('starlink'), device('projector'), device('switch'), { package_id: 'vip', catalog_extra_id: 'towels', quantity: 2, per_person: true }],
    ...patch,
  };
}
const nightsFrom = (n: number) => ({ vehicleId: V, pickupDate: '2027-05-01', returnDate: new Date(Date.UTC(2027, 4, 1 + n)).toISOString().slice(0, 10) });

test('VIP package: first 10 nights included, then €5 per night per device', () => {
  const expected: Record<number, number> = { 3: 199, 7: 199, 10: 199, 14: 259, 21: 364, 30: 499, 50: 799 };
  for (const [n, total] of Object.entries(expected)) {
    const q = quote(data(), { ...nightsFrom(Number(n)), packageId: 'vip' });
    expect(q.ok && q.total, `${n} nights`).toBe(total);
  }
});

test('VIP package: a device left out is not charged; parts are per passenger where set', () => {
  const q = quote(data(), { ...nightsFrom(14), packageId: 'vip', packageSkip: ['switch'], adults: 2, children: 1 });
  expect(q.ok && q.total).toBe(199 + 2 * 5 * 4);
  expect(q.ok && q.lines.filter((l) => l.kind === 'extension').map((l) => l.catalogExtraId).sort()).toEqual(['projector', 'starlink']);
  // Towels: 2 per passenger, 3 passengers = 6 included, so 6 ordered towels cost nothing.
  const towels: PricingCharge = { id: 'tw', kind: 'extra', catalog_extra_id: 'towels', name_i18n: null, description_i18n: null, calc: 'per_booking', amount: 3, max_quantity: 10 };
  const q2 = quote(data({ charges: [VIP, towels] }), { ...nightsFrom(5), packageId: 'vip', adults: 2, children: 1, extras: { towels: 7 } });
  expect(q2.ok && q2.lines.find((l) => l.kind === 'extra')).toMatchObject({ quantity: 1, included: 6, amount: 3 });
  // Parts that are neither optional nor time-limited can't be left out.
  expect(isSkippable({ optional: false, included_units: null }, 30)).toBe(false);
  expect(isSkippable({ optional: false, included_units: 10 }, 14)).toBe(true);
  expect(isSkippable({ optional: false, included_units: 10 }, 7)).toBe(false);
});

test('charges: free, per passenger and min/max limits', () => {
  const fee = (patch: Partial<PricingCharge>): PricingCharge =>
    ({ id: 'f', kind: 'fee', catalog_extra_id: null, name_i18n: { en: 'f' }, description_i18n: null, calc: 'per_booking', amount: 10, max_quantity: 1, ...patch });
  const total = (c: PricingCharge, n = 4, adults?: number) => {
    const q = quote(data({ charges: [c], package_items: [] }), { ...nightsFrom(n), adults, children: adults ? 0 : undefined });
    return q.ok ? q.total : NaN;
  };
  expect(total(fee({ calc: 'free' }))).toBe(0);
  expect(total(fee({ per_person: true }), 4, 3)).toBe(30);
  expect(total(fee({ per_person: true }))).toBe(10); // no passengers given: counts as 1
  expect(total(fee({ calc: 'per_unit', amount: 10, max_amount: 25 }), 4)).toBe(25);
  expect(total(fee({ calc: 'per_unit', amount: 10, min_amount: 50 }), 4)).toBe(50);
});

// ── Database: catalogue tables and the changed request functions ─────────────

test.describe('database', () => {
  test.describe.configure({ mode: 'serial' });

  let db: SupabaseClient;
  let anon: SupabaseClient;
  let vehicleId: string;
  let termsId: string;
  let originalSeats: number | null = null;
  let originalSettings: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
  const createdExtras: string[] = [];
  const createdCategories: string[] = [];
  const createdCharges: string[] = [];

  async function cleanup() {
    await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Extras-%');
    if (createdCharges.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', createdCharges);
    // Names may be saved in the company's default language, so match "E2E-" in any language.
    const isE2E = (r: { name_i18n: Record<string, string> | null }) => Object.values(r.name_i18n ?? {}).some((v) => v.startsWith('E2E-'));
    for (const table of ['extras', 'extra_categories'] as const) {
      const { data } = await db.from(table).select('id, name_i18n').eq('company_id', DEMO_COMPANY_ID);
      const own = table === 'extras' ? createdExtras : createdCategories;
      const ids = (data ?? []).filter((r) => isE2E(r) || own.includes(r.id)).map((r) => r.id);
      if (ids.length) await db.from(table).delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids);
    }
  }

  test.beforeAll(async () => {
    const staff = await demoStaffClient(); // aborts unless the user is in a demo company
    db = staff.client;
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
    termsId = await demoTermsId(db);
    await cleanup();
    expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    expect((await db.from('vehicles').update({ seats: 4 }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  });

  test.afterAll(async () => {
    await cleanup();
    await db.from('vehicles').update({ seats: originalSeats }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
    if (originalSettings) await db.from('company_settings').update(originalSettings).eq('id', DEMO_COMPANY_ID);
  });

  test('anonymous visitors cannot read or write the catalogue tables', async () => {
    for (const table of ['extras', 'extra_categories']) {
      const read = await anon.from(table).select('*').limit(5);
      expect(read.data ?? [], table).toEqual([]);
      const write = await anon.from(table).insert({ company_id: DEMO_COMPANY_ID, name_i18n: { en: `E2E-anon-${RUN}` } });
      expect(write.error, table).not.toBeNull();
    }
  });

  test('staff see only their own company, and cannot write to another company', async () => {
    const own = await db.from('extras').select('company_id');
    expect(own.error).toBeNull();
    expect((own.data ?? []).every((r) => r.company_id === DEMO_COMPANY_ID)).toBe(true);
    const cats = await db.from('extra_categories').select('company_id');
    expect((cats.data ?? []).every((r) => r.company_id === DEMO_COMPANY_ID)).toBe(true);

    for (const table of ['extras', 'extra_categories']) {
      const res = await db.from(table).insert({ company_id: OTHER_DEMO_ID, name_i18n: { en: `E2E-cross-${RUN}` } });
      expect(res.error, table).not.toBeNull();
    }
    const other = await db.from('extras').update({ active: false }).eq('company_id', OTHER_DEMO_ID).select('id');
    expect(other.data ?? []).toEqual([]);
  });

  test('a new extra is mirrored into the old JSON list; a category from another company is refused', async () => {
    const cat = await db.from('extra_categories').insert({ company_id: DEMO_COMPANY_ID, name_i18n: { en: `E2E-Cat-${RUN}` } }).select('id').single();
    expect(cat.error).toBeNull();
    createdCategories.push(cat.data!.id);

    const ins = await db.from('extras')
      .insert({ company_id: DEMO_COMPANY_ID, category_id: cat.data!.id, name_i18n: { en: `E2E-Extra-${RUN}` }, item_type: 'tracked', components: [{ en: 'Dish' }, { en: 'Router' }] })
      .select('id').single();
    expect(ins.error).toBeNull();
    createdExtras.push(ins.data!.id);

    const { data: s } = await db.from('company_settings').select('extras_catalog').eq('id', DEMO_COMPANY_ID).single();
    const mirrored = ((s!.extras_catalog ?? []) as { id: string; active: boolean; name_i18n: { en?: string } }[]).find((x) => x.id === ins.data!.id);
    expect(mirrored).toMatchObject({ active: true, name_i18n: { en: `E2E-Extra-${RUN}` } });

    const bad = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, item_type: 'nonsense', name_i18n: { en: `E2E-Bad-${RUN}` } });
    expect(bad.error).not.toBeNull();
  });

  test('charges and package parts accept the new fields and refuse bad values', async () => {
    const pkg = await db.from('booking_charges')
      .insert({ company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-VIP-${RUN}` }, calc: 'per_booking', amount: 199, vat_rate: 23, min_amount: 0, max_amount: 500, active: false })
      .select('id').single();
    expect(pkg.error).toBeNull();
    createdCharges.push(pkg.data!.id);

    const item = await db.from('booking_package_items')
      .insert({ company_id: DEMO_COMPANY_ID, package_id: pkg.data!.id, catalog_extra_id: createdExtras[0], quantity: 1, included_units: 10, extension_amount: 5, optional: true });
    expect(item.error).toBeNull();

    for (const bad of [
      { calc: 'per_booking', amount: 10, min_amount: 20, max_amount: 10 },
      { calc: 'per_booking', amount: 10, vat_rate: 120 },
      { calc: 'nonsense', amount: 10 },
    ]) {
      const res = await db.from('booking_charges').insert({ company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: { en: `E2E-Bad-${RUN}` }, ...bad }).select('id');
      if (res.data?.[0]?.id) createdCharges.push(res.data[0].id);
      expect(res.error?.code, JSON.stringify(bad)).toBe('23514');
    }
    const free = await db.from('booking_charges').insert({ company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: { en: `E2E-Free-${RUN}` }, calc: 'free', amount: 0, active: false }).select('id').single();
    expect(free.error).toBeNull();
    createdCharges.push(free.data!.id);
  });

  type SubmitResult = { ok: boolean; id?: string; error?: string };
  async function submit(extra: Record<string, unknown>, offset: number): Promise<SubmitResult> {
    const { data, error } = await anon.rpc('submit_booking_request', {
      p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(offset), p_return_date: d(offset + 3),
      p_guest_name: `E2E-Extras-${RUN}`, p_guest_email: `e2e+${RUN}-${offset}@example.com`, p_locale: 'en', p_terms_document_id: termsId,
      ...extra,
    });
    expect(error).toBeNull();
    return data as SubmitResult;
  }

  test('the widget options show the seats; passengers are stored and limited to the seats', async () => {
    const { data: o } = await anon.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
    expect((o as { seats: Record<string, number> }).seats[vehicleId]).toBe(4);

    expect(await submit({ p_adults: 3, p_children: 2 }, 0)).toEqual({ ok: false, error: 'too_many_guests' });
    const ok = await submit({ p_adults: 2, p_children: 2 }, 10);
    expect(ok).toMatchObject({ ok: true });
    const { data: row } = await db.from('booking_requests').select('adults, children, package_skip').eq('id', ok.id!).single();
    expect(row).toEqual({ adults: 2, children: 2, package_skip: [] });

    // Old callers without passengers still work.
    expect(await submit({}, 20)).toMatchObject({ ok: true });
  });

  test('bad passenger and package-choice input is refused', async () => {
    for (const bad of [
      { p_adults: 0 },
      { p_adults: 100 },
      { p_children: 1 },                              // children without adults
      { p_adults: 1, p_children: -1 },
      { p_adults: 1, p_package_skip: ['starlink'] },  // choices without a package
      { p_adults: 1, p_package_skip: { a: 1 } },
      { p_adults: 1, p_package_skip: [1] },
    ]) {
      expect(await submit(bad, 30), JSON.stringify(bad)).toEqual({ ok: false, error: 'invalid_input' });
    }
  });

  test('staff manage categories and extras on the Pricing page', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/pricing#extras`);
    const section = page.getByTestId('extras-catalog');
    await expect(section).toBeVisible({ timeout: 30_000 });

    // Categories are optional, folded away at the bottom of "Guests can add".
    await section.getByTestId('catalog-categories-box').locator('summary').click();
    await section.getByTestId('catalog-new-category').fill(`E2E-UICat-${RUN}`);
    await section.getByTestId('catalog-add-category').click();
    // Wait for the saved row (not the typing box, which has the same value) and the cleared box:
    // adding an extra before the save finishes would lose the new card when the list reloads.
    await expect(section.locator('[data-testid^="catalog-category-"] input[value^="E2E-UICat-"]')).toHaveCount(1, { timeout: 15_000 });
    await expect(section.getByTestId('catalog-new-category')).toHaveValue('');

    await section.getByTestId('catalog-add-extra').click();
    const card = section.getByTestId('catalog-extra-new');
    await card.getByTestId('catalog-name').fill(`E2E-UIExtra-${RUN}`);
    await card.getByTestId('catalog-advanced').locator('summary').first().click();
    await card.getByTestId('catalog-type').selectOption('tracked');
    await card.getByTestId('catalog-components').fill('Dish\nRouter');
    await card.getByTestId('catalog-save').click();

    await expect.poll(async () => {
      const { data } = await db.from('extras').select('id, name_i18n, item_type, components').eq('company_id', DEMO_COMPANY_ID);
      return (data ?? []).filter((x) => Object.values(x.name_i18n ?? {}).includes(`E2E-UIExtra-${RUN}`)).length;
    }, { timeout: 15_000 }).toBe(1);
    const { data: rows } = await db.from('extras').select('id, name_i18n, item_type, components').eq('company_id', DEMO_COMPANY_ID);
    const saved = rows!.find((x) => Object.values(x.name_i18n ?? {}).includes(`E2E-UIExtra-${RUN}`))!;
    createdExtras.push(saved.id);
    expect(saved.item_type).toBe('tracked');
    // jsonb sorts keys (cs before en), and other languages are auto-translated: find the typed text in any language.
    const parts = saved.components as Record<string, string>[];
    expect(parts).toHaveLength(2);
    expect(Object.values(parts[0])).toContain('Dish');
    expect(Object.values(parts[1])).toContain('Router');

    // It shows up in the Extras price section below, ready to be priced.
    await expect(page.locator(`[data-catalog-id="${saved.id}"]`)).toBeVisible({ timeout: 15_000 });

    // Delete it again from the screen.
    const savedCard = section.getByTestId(`catalog-extra-${saved.id}`);
    await savedCard.getByTestId('catalog-extra-toggle').click();
    await savedCard.getByTestId('catalog-delete').click();
    await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
    await expect(section.getByTestId(`catalog-extra-${saved.id}`)).toHaveCount(0, { timeout: 15_000 });
  });
});

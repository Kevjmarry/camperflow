import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { extractText, getDocumentProxy } from 'unpdf';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { buildContractValues, sampleContractSource } from '../../../lib/contracts/fields';
import { firstOpenPickup, openVanOn, sampleAmount, sampleItems, sampleRental, vehicleFromRow } from '../../../lib/contracts/sampleSource';
import { loadPricingData } from '../../../lib/booking/loadPricing';
import type { PricingData } from '../../../lib/booking/pricing';

// Contract "Preview PDF": with no coded charges the sample books the company's OWN first fee,
// extra and package (real prices, names in the preview language) instead of the generic items,
// and the pickup is the first day, two weeks out or later, that a van is open for the whole
// 12-night stay. The generic fallback items are named in the preview language. Read-only.

const pdfText = async (body: Buffer) => {
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(body)), { mergePages: true });
  return (Array.isArray(text) ? text.join('\n') : text).replace(/\s+/g, ' ');
};

test('generic sample items are named in the preview language', () => {
  const names = (l: string) => sampleContractSource(l, 'UTC').lines.filter((x) => x.kind !== 'rental').map((x) => x.name);
  expect(names('sk')).toEqual(expect.arrayContaining(['Poplatok za prípravu vozidla', 'Nosič bicyklov', 'VIP balík']));
  expect(names('en')).toEqual(expect.arrayContaining(['Preparation fee', 'Bike rack', 'VIP package']));
  expect(names('fr')).toContain('Bike rack'); // not listed: English
  // Three sample drivers, so driver3 and the drivers table can be checked in the preview.
  const v = buildContractValues(sampleContractSource('sk', 'UTC'));
  expect(v['driver3.name']).toBe('Mária Vzorová');
  expect(v['driver4.name']).toBe('—');
  expect(String(v['drivers.all']).split('\n')).toHaveLength(3);
});

test('own items replace the generic ones: first fee, extra and package; percent items left out', () => {
  expect(sampleAmount('per_unit', 5)).toBe(60);
  expect(sampleAmount('per_week', 10)).toBe(20);
  expect(sampleAmount('free', 30)).toBe(0);
  expect(sampleAmount('per_booking', 45)).toBe(45);
  const items = sampleItems([
    { kind: 'fee', name_i18n: { en: 'Discount fee', sk: 'Zľava' }, catalog_extra_id: null, calc: 'percent', amount: 10 },
    { kind: 'fee', name_i18n: { en: 'Preparation', sk: 'Príprava' }, catalog_extra_id: null, calc: 'per_booking', amount: 45 },
    { kind: 'extra', name_i18n: {}, catalog_extra_id: 'x1', calc: 'per_unit', amount: '5' },
    { kind: 'package', name_i18n: { en: 'EPIC VIP' }, catalog_extra_id: null, calc: 'per_booking', amount: 199 },
  ], new Map([['x1', { en: 'Chairs', sk: 'Stoličky' }]]), 'sk');
  expect(items).toEqual([
    { kind: 'fee', name: 'Príprava', amount: 45 },
    { kind: 'extra', name: 'Stoličky', amount: 60 },
    { kind: 'package', name: 'EPIC VIP', amount: 199 },
  ]);
  // A switched-off catalog extra is skipped (the next extra is taken), as in the widget.
  const skipOld = sampleItems([
    { kind: 'extra', name_i18n: { en: 'Old VIP' }, catalog_extra_id: 'old', calc: 'per_booking', amount: 199 },
    { kind: 'extra', name_i18n: { en: 'Chairs' }, catalog_extra_id: 'x1', calc: 'per_booking', amount: 10 },
  ], new Map(), 'en', new Set(['old']));
  expect(skipOld).toEqual([{ kind: 'extra', name: 'Chairs', amount: 10 }]);
  const src = sampleContractSource('sk', 'UTC', { items });
  expect(src.lines.map((l) => l.name)).toEqual(['Rental', 'Príprava', 'Stoličky', 'EPIC VIP']);
  expect(src.equipment).toEqual([]);
  expect(src.total).toBeNull();
  expect(src.companyCodes).toEqual([]);
});

test('pickup: first day a van is open for all 12 nights, outside closed periods', () => {
  // Season only Mar–Oct 2027 (closed Nov–Feb); van B blocked 1–20 Mar.
  const data = {
    unit: 'night', currency: 'EUR', charges: [], overrides: [], package_items: [],
    seasons: [{ id: 's', start_date: '2027-03-01', end_date: '2027-10-31', min_nights: null }],
    rates: [{ vehicle_id: 'A', season_id: 's', price: 100, min_nights: null }, { vehicle_id: 'B', season_id: 's', price: 100, min_nights: null }],
  } as unknown as PricingData;
  const day = (d: Date | null) => d?.toISOString().slice(0, 10);
  expect(day(firstOpenPickup(data, ['A'], [], new Date('2027-01-03T00:00:00Z')))).toBe('2027-03-01');
  const block = [{ vehicle_id: 'A', start_at: '2027-03-01T00:00:00Z', end_at: '2027-03-21T00:00:00Z' }];
  expect(day(firstOpenPickup(data, ['A'], block, new Date('2027-01-03T00:00:00Z')))).toBe('2027-03-21');
  expect(day(firstOpenPickup(data, ['A', 'B'], block, new Date('2027-01-03T00:00:00Z')))).toBe('2027-03-01');
  // The last day a 12-night stay still fits: 20 Oct (nights 20–31 Oct).
  expect(day(firstOpenPickup(data, ['A'], [], new Date('2027-10-20T00:00:00Z')))).toBe('2027-10-20');
  expect(firstOpenPickup(data, ['A'], [], new Date('2027-10-21T00:00:00Z'))).toBeNull(); // no open stay within a year
  // The open van and the rental at its own prices: 12 nights × 100.
  expect(openVanOn(data, ['A', 'B'], block, new Date('2027-03-01T00:00:00Z'))).toBe('B');
  expect(openVanOn(data, ['A'], block, new Date('2027-03-01T00:00:00Z'))).toBeNull();
  expect(sampleRental(data, 'B', new Date('2027-03-01T10:00:00Z'))).toEqual({ qty: 12, amount: 1200 });
  // Per day (pickup and return day both count): 13 days × 100.
  expect(sampleRental({ ...data, unit: 'day' } as PricingData, 'B', new Date('2027-03-01T10:00:00Z'))).toEqual({ qty: 13, amount: 1300 });
});

test.describe('Preview PDF books the company\'s own items on an open day', () => {
  let db: SupabaseClient;
  test.beforeAll(async () => {
    ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  });

  test('Slovak preview: own item names and prices, first open pickup day', async ({ page }) => {
    const LANG = 'sk';
    const coded = (await db.from('booking_charges').select('id').eq('company_id', DEMO_COMPANY_ID).not('contract_code', 'is', null)).data ?? [];
    test.skip(coded.length > 0, 'the demo company has coded charges: the preview books those (covered elsewhere)');
    const [charges, extras, s, vans, blocks, pricing] = await Promise.all([
      db.from('booking_charges').select('kind, name_i18n, catalog_extra_id, calc, amount').eq('company_id', DEMO_COMPANY_ID).eq('active', true).order('sort_order'),
      db.from('extras').select('id, name_i18n, active').eq('company_id', DEMO_COMPANY_ID),
      db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).single(),
      db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active'),
      db.from('vehicle_blocks').select('vehicle_id, start_at, end_at').eq('company_id', DEMO_COMPANY_ID).gt('end_at', new Date().toISOString()),
      loadPricingData(db, DEMO_COMPANY_ID),
    ]);
    const items = sampleItems((charges.data ?? []) as never, new Map((extras.data ?? []).map((e) => [e.id as string, e.name_i18n as Record<string, string> | null])), LANG,
      new Set((extras.data ?? []).filter((e) => e.active === false).map((e) => e.id as string)));
    const tz = (s.data?.company_timezone as string) || 'UTC';
    const pickup = pricing && pricing.rates.length && vans.data?.length
      ? firstOpenPickup(pricing, vans.data.map((v) => v.id as string), (blocks.data ?? []) as never, new Date(Date.now() + 14 * 86_400_000)) ?? undefined
      : undefined;
    const src = sampleContractSource(LANG, tz, { items, pickup });
    const van = pickup && pricing ? openVanOn(pricing, (vans.data ?? []).map((v) => v.id as string), (blocks.data ?? []) as never, pickup) : null;
    const rental = van && pickup && pricing ? sampleRental(pricing, van, pickup) : null;
    if (van) {
      const row = (await db.from('vehicles').select('*').eq('id', van).eq('company_id', DEMO_COMPANY_ID).maybeSingle()).data
      if (row) src.vehicle = vehicleFromRow(row as Record<string, unknown>)
    }
    if (rental) {
      src.lines = src.lines.map((l) => (l.kind === 'rental' ? { ...l, qty: rental.qty, amount: rental.amount } : l));
      src.total = null;
    }
    // Same spacing as the PDF text: Slovak thousands use a no-break space, the PDF reader gives a plain one.
    const want = Object.fromEntries(Object.entries(buildContractValues(src)).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\s+/g, ' ') : v]));

    await page.goto('/en/staff/settings/terms'); // staff session cookies for page.request
    const res = await page.request.post('/api/staff/legal/contracts/preview', {
      data: { locale: LANG, variant: 'company', body: 'Auto {{vehicle.make_model}} / {{vehicle.plate}} Zaciatok {{rental.start_date}} Najom {{price.rental}} Spolu {{price.total}}\n\n{{extras.table}}\n\nKoniec sablony pre test.' },
    });
    expect(res.status()).toBe(200);
    const text = await pdfText(Buffer.from(await res.body()));
    // The van shown is the van that was priced (no made-up sample van when one is open).
    expect(text).toContain(`Auto ${want['vehicle.make_model']} / ${want['vehicle.plate']}`);
    if (van) expect(text).not.toContain('PU000XX');
    expect(text).toContain(`Zaciatok ${want['rental.start_date']}`);
    // The rental at the company's own prices (when a van is open), and a total that adds up.
    expect(text).toContain(`Najom ${want['price.rental']}`);
    expect(text).toContain(`Spolu ${want['price.total']}`);
    if (items.length) {
      for (const it of items) expect(text).toContain(it.name);
      expect(text).not.toContain('Nosič bicyklov');
    } else {
      expect(text).toContain('Nosič bicyklov'); // no own items: the generic ones, in Slovak
    }
    expect(text).not.toContain('Bike rack');
  });

  test('Individual preview: a private person, no company details', async ({ page }) => {
    await page.goto('/en/staff/settings/terms'); // staff session cookies for page.request
    const res = await page.request.post('/api/staff/legal/contracts/preview', {
      data: { locale: 'sk', variant: 'individual', body: 'Typ {{box:!renter.is_company}} fyzicka {{box:renter.is_company}} pravnicka\n\nFirma [{{renter.company_name}}] ICO [{{renter.company_ico}}] DPH [{{renter.company_ic_dph}}] Za najomcu [{{renter.signer}}]\n\nKoniec.' },
    });
    expect(res.status()).toBe(200);
    const text = await pdfText(Buffer.from(await res.body()));
    expect(text).toMatch(/Firma \[[\s…]*\] ICO \[[\s…]*\] DPH \[[\s…]*\]/); // empty (blank or dotted), as for a real private person
    expect(text).toMatch(/Za najomcu \[\s?Ján Vzorový\s?\]/); // signs in their own name, not as konateľ
    expect(text).not.toContain('Vzorová firma');
  });
});

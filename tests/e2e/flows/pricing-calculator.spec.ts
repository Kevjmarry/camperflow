import { test, expect } from '@playwright/test';
import { quote, type PricingData, type PricingCharge } from '../../../lib/booking/pricing';

// Booking system PR 3: the shared price calculator (lib/booking/pricing.ts).
// Pure function checks — no browser, no database.

const V = 'veh-1';
const SUMMER = { id: 's-summer', start_date: '2027-07-01', end_date: '2027-08-31', min_nights: 7 };

function data(patch: Partial<PricingData> = {}): PricingData {
  return {
    unit: 'night',
    currency: 'EUR',
    seasons: [SUMMER],
    rates: [
      { vehicle_id: V, season_id: null, price: 100, min_nights: 2 },
      { vehicle_id: V, season_id: SUMMER.id, price: 150, min_nights: 7 },
    ],
    charges: [],
    overrides: [],
    package_items: [],
    ...patch,
  };
}

const fee = (id: string, calc: PricingCharge['calc'], amount: number): PricingCharge =>
  ({ id, kind: 'fee', catalog_extra_id: null, name_i18n: { en: id }, description_i18n: null, calc, amount, max_quantity: 1 });

test('per night: units = nights, base price outside seasons', () => {
  const q = quote(data(), { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-13' });
  expect(q).toMatchObject({ ok: true, nights: 3, units: 3, rental: 300, total: 300 });
});

test('per day: pickup and return day both count', () => {
  const q = quote(data({ unit: 'day' }), { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-13' });
  expect(q).toMatchObject({ ok: true, nights: 3, units: 4, rental: 400 });
});

test('a stay across a season edge prices each night by its own season', () => {
  // Nights of 28, 29, 30 June at base 100; 1, 2 July at summer 150. Pickup season = none → min 2.
  const q = quote(data(), { vehicleId: V, pickupDate: '2027-06-28', returnDate: '2027-07-03' });
  expect(q).toMatchObject({ ok: true, nights: 5, rental: 3 * 100 + 2 * 150 });
});

test('minimum stay comes from the van row for the season of the pickup date', () => {
  const short = quote(data(), { vehicleId: V, pickupDate: '2027-07-10', returnDate: '2027-07-15' });
  expect(short).toEqual({ ok: false, reason: 'min_stay', minNights: 7 });
  const base = quote(data(), { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-11' });
  expect(base).toEqual({ ok: false, reason: 'min_stay', minNights: 2 });
  const ok = quote(data(), { vehicleId: V, pickupDate: '2027-07-10', returnDate: '2027-07-17' });
  expect(ok).toMatchObject({ ok: true, rental: 7 * 150 });
  // Item 25: a season's own minimum is ignored; an empty van-season row follows the van's default (2).
  const emptyRow = data({ rates: [{ vehicle_id: V, season_id: null, price: 100, min_nights: 2 }, { vehicle_id: V, season_id: SUMMER.id, price: 150, min_nights: null }] });
  expect(quote(emptyRow, { vehicleId: V, pickupDate: '2027-07-10', returnDate: '2027-07-11' })).toEqual({ ok: false, reason: 'min_stay', minNights: 2 });
});

test('no price, or bad dates, give no quote', () => {
  expect(quote(data(), { vehicleId: 'other', pickupDate: '2027-05-10', returnDate: '2027-05-12' })).toEqual({ ok: false, reason: 'no_price' });
  expect(quote(data(), { vehicleId: V, pickupDate: '2027-05-12', returnDate: '2027-05-12' })).toEqual({ ok: false, reason: 'invalid_dates' });
  expect(quote(data(), { vehicleId: V, pickupDate: 'nope', returnDate: '2027-05-12' })).toEqual({ ok: false, reason: 'invalid_dates' });
  const seasonOnly = data({ rates: [{ vehicle_id: V, season_id: SUMMER.id, price: 150, min_nights: null }] });
  expect(quote(seasonOnly, { vehicleId: V, pickupDate: '2027-06-29', returnDate: '2027-07-09' })).toEqual({ ok: false, reason: 'no_price' });
});

test('fees: per booking, per unit and % of the rental, with per-vehicle overrides', () => {
  const d = data({
    charges: [fee('service', 'percent', 10), fee('cleaning', 'per_booking', 80), fee('tax', 'per_unit', 2.5), fee('off', 'per_booking', 999)],
    overrides: [
      { charge_id: 'cleaning', vehicle_id: V, disabled: false, amount: 60 },
      { charge_id: 'off', vehicle_id: V, disabled: true, amount: null },
    ],
  });
  const q = quote(d, { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-14' }); // 4 nights × 100
  expect(q.ok).toBe(true);
  if (!q.ok) return;
  expect(q.lines.map((l) => [l.kind, l.chargeId ?? null, l.amount])).toEqual([
    ['rental', null, 400],
    ['fee', 'service', 40],
    ['fee', 'cleaning', 60],
    ['fee', 'tax', 10],
  ]);
  expect(q.total).toBe(510);
});

test('package includes extras for free; more is charged; quantity is capped', () => {
  const extra = (catalog: string, calc: PricingCharge['calc'], amount: number, max: number): PricingCharge =>
    ({ id: `x-${catalog}`, kind: 'extra', catalog_extra_id: catalog, name_i18n: null, description_i18n: null, calc, amount, max_quantity: max });
  const d = data({
    charges: [
      extra('linen', 'per_booking', 15, 4),
      extra('bikes', 'per_unit', 5, 2),
      { id: 'vip', kind: 'package', catalog_extra_id: null, name_i18n: { en: 'VIP' }, description_i18n: null, calc: 'per_booking', amount: 99, max_quantity: 1 },
    ],
    package_items: [{ package_id: 'vip', catalog_extra_id: 'linen', quantity: 2 }],
  });
  const q = quote(d, { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-13', packageId: 'vip', extras: { linen: 3, bikes: 9 } });
  expect(q.ok).toBe(true);
  if (!q.ok) return;
  const byKind = Object.fromEntries(q.lines.map((l) => [l.chargeId ?? l.kind, l]));
  expect(byKind.vip.amount).toBe(99);
  expect([byKind['x-linen'].quantity, byKind['x-linen'].included, byKind['x-linen'].amount]).toEqual([1, 2, 15]);
  expect([byKind['x-bikes'].quantity, byKind['x-bikes'].amount]).toEqual([2, 2 * 5 * 3]); // capped at 2, × 3 nights
  expect(q.total).toBe(300 + 99 + 15 + 30);
});

test('amounts are rounded to cents', () => {
  const d = data({ rates: [{ vehicle_id: V, season_id: null, price: 33.33, min_nights: null }], seasons: [], charges: [fee('pct', 'percent', 7)] });
  const q = quote(d, { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-13' });
  expect(q).toMatchObject({ ok: true, rental: 99.99, total: 106.99 }); // 7 % of 99.99 = 6.9993 → 7.00
});

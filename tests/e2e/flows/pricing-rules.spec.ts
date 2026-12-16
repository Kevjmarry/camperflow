import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { quote, kmTerms, chargeFitsStay, type PricingData, type PricingCharge } from '../../../lib/booking/pricing';
import { holidayCountry, isHoliday, isWeekendOrHoliday } from '../../../lib/booking/holidays';
import { countryCode, depositForCountry } from '../../../lib/payments/country';

// Pricing rules (migration 192): km per van/season or unlimited, fee/extra conditions (stay length,
// free from N nights, per week, weekend/holiday pickup-return fee, unlimited-km extra) and a
// higher deposit for guests from other countries. Pure checks first, then the database and the
// screens. Demo companies only: the test booking and the "E2E-…" charges are deleted afterwards,
// and the demo settings are put back exactly.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const V = 'veh-1';
const SUMMER = { id: 's-summer', start_date: '2027-07-01', end_date: '2027-08-31', min_nights: null };

function data(patch: Partial<PricingData> = {}): PricingData {
  return {
    unit: 'night', currency: 'EUR', seasons: [SUMMER],
    rates: [
      { vehicle_id: V, season_id: null, price: 100, min_nights: 1, km_per_day: 250 },
      { vehicle_id: V, season_id: SUMMER.id, price: 150, min_nights: 1, km_per_day: null },
    ],
    charges: [], overrides: [], package_items: [],
    rules: { km_per_day: 200, extra_km_price: 0.3, timezone: 'Europe/Bratislava' },
    ...patch,
  };
}
const charge = (id: string, kind: PricingCharge['kind'], calc: PricingCharge['calc'], amount: number, extra: Partial<PricingCharge> = {}): PricingCharge =>
  ({ id, kind, catalog_extra_id: kind === 'extra' ? `cat-${id}` : null, name_i18n: { en: id }, description_i18n: null, calc, amount, max_quantity: 1, ...extra });

// ── Pure checks ────────────────────────────────────────────────────────────────────────────────

test('holidays: country from the time zone, fixed days and Easter days', () => {
  expect(holidayCountry('Europe/Bratislava')).toBe('SK');
  expect(holidayCountry('Europe/Lisbon')).toBeNull();
  expect(isHoliday('2027-03-29', 'SK')).toBe(true);   // Easter Monday 2027
  expect(isHoliday('2027-03-26', 'SK')).toBe(true);   // Good Friday 2027
  expect(isHoliday('2027-09-01', 'SK')).toBe(false);  // no longer a day off
  expect(isHoliday('2027-11-17', 'CZ')).toBe(true);
  expect(isHoliday('2027-05-27', 'AT')).toBe(true);   // Corpus Christi 2027
  expect(isWeekendOrHoliday('2027-05-15', null)).toBe(true);  // Saturday
  expect(isWeekendOrHoliday('2027-05-12', 'SK')).toBe(false); // Wednesday
});

test('km: season row, then the van default, then the company default; unlimited wins', () => {
  // 3 nights in May: van default 250/night.
  expect(kmTerms(data(), V, '2027-05-10', 3)).toEqual({ unlimited: false, allowance: 750, extraKmPrice: 0.3, byExtra: false });
  // Summer row has no km → falls back to the van default.
  expect(kmTerms(data(), V, '2027-07-10', 2)?.allowance).toBe(500);
  // No van km at all → company default 200.
  const noVan = data({ rates: [{ vehicle_id: V, season_id: null, price: 100, min_nights: 1 }] });
  expect(kmTerms(noVan, V, '2027-05-10', 4)?.allowance).toBe(800);
  // An unlimited summer row makes a stay touching summer unlimited.
  const unl = data({ rates: [
    { vehicle_id: V, season_id: null, price: 100, min_nights: 1, km_per_day: 250 },
    { vehicle_id: V, season_id: SUMMER.id, price: 150, min_nights: 1, km_unlimited: true },
  ] });
  expect(kmTerms(unl, V, '2027-06-29', 4)?.unlimited).toBe(true);
  // Nothing set anywhere and no extra-km price → nothing to show.
  expect(kmTerms(data({ rates: [{ vehicle_id: V, season_id: null, price: 100, min_nights: 1 }], rules: null }), V, '2027-05-10', 3)).toBeNull();
  // The quote carries the km terms.
  const q = quote(data(), { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-13' });
  expect(q.ok && q.km?.allowance).toBe(750);
});

test('conditions: stay length, free from N nights, per week', () => {
  expect(chargeFitsStay({ min_nights: 3, max_nights: 6 }, 2)).toBe(false);
  expect(chargeFitsStay({ min_nights: 3, max_nights: 6 }, 6)).toBe(true);
  expect(chargeFitsStay({ min_nights: null, max_nights: 4 }, 5)).toBe(false);
  const d = data({ charges: [
    charge('short', 'fee', 'per_booking', 50, { max_nights: 4 }),
    charge('clean', 'fee', 'per_week', 20),
    charge('bed', 'extra', 'per_booking', 30, { free_from_nights: 7 }),
  ] });
  const short = quote(d, { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-13', extras: { 'cat-bed': 1 } });
  expect(short.ok && short.lines.filter((l) => l.kind !== 'rental').map((l) => [l.chargeId, l.amount])).toEqual([['short', 50], ['clean', 20], ['bed', 30]]);
  // 10 nights: no short-stay fee, 2 weeks of cleaning, bedding free.
  const long = quote(d, { vehicleId: V, pickupDate: '2027-05-10', returnDate: '2027-05-20', extras: { 'cat-bed': 1 } });
  expect(long.ok && long.lines.filter((l) => l.kind !== 'rental').map((l) => [l.chargeId, l.amount])).toEqual([['clean', 40], ['bed', 0]]);
});

test('weekend/holiday fee counts pickup and return days; an unlimited-km extra lifts the limit', () => {
  const d = data({ charges: [
    charge('wkd', 'fee', 'per_booking', 30, { rule_trigger: 'weekend_holiday' }),
    charge('unl', 'extra', 'per_booking', 90, { unlimited_km: true }),
  ] });
  // Sat 8 May 2027 → Wed 12 May: one case.
  const one = quote(d, { vehicleId: V, pickupDate: '2027-05-08', returnDate: '2027-05-12' });
  expect(one.ok && one.lines.find((l) => l.chargeId === 'wkd')).toMatchObject({ quantity: 1, amount: 30 });
  // Sat → Sun: two cases.
  const two = quote(d, { vehicleId: V, pickupDate: '2027-05-15', returnDate: '2027-05-23' });
  expect(two.ok && two.lines.find((l) => l.chargeId === 'wkd')).toMatchObject({ quantity: 2, amount: 60 });
  // Wed → Fri: no fee line at all.
  const none = quote(d, { vehicleId: V, pickupDate: '2027-05-12', returnDate: '2027-05-14' });
  expect(none.ok && none.lines.some((l) => l.chargeId === 'wkd')).toBe(false);
  const km = quote(d, { vehicleId: V, pickupDate: '2027-05-12', returnDate: '2027-05-14', extras: { 'cat-unl': 1 } });
  expect(km.ok && km.km).toMatchObject({ unlimited: true, byExtra: true });
});

test('deposit by guest country: only known foreign countries pay more', () => {
  expect(countryCode(' Slovensko ')).toBe('SK');
  expect(countryCode('Deutschland')).toBe('DE');
  expect(countryCode('Atlantis')).toBeNull();
  expect(depositForCountry(1000, 1500, ['SK', 'CZ'], 'Germany')).toBe(1500);
  expect(depositForCountry(1000, 1500, ['SK', 'CZ'], 'Česko')).toBe(1000);
  expect(depositForCountry(1000, 1500, ['SK', 'CZ'], 'Atlantis')).toBe(1000); // unknown → normal
  expect(depositForCountry(1000, 1500, [], 'Germany')).toBe(1000);            // no home list → normal
  expect(depositForCountry(1000, 800, ['SK'], 'Germany')).toBe(1000);         // never lower
});

// ── Database and screens ───────────────────────────────────────────────────────────────────────

test.describe('with the demo company', () => {
  test.describe.configure({ mode: 'serial' });

  const SETTINGS = 'payments_enabled, payment_iban, deposit_method, deposit_amount, payment_card_enabled, mileage_km_per_day, mileage_extra_km_price, deposit_home_countries, deposit_foreign_amount';
  let db: SupabaseClient;
  let tb: TestBooking;
  let original: Record<string, unknown> | null = null;
  let vehicleId = '';
  let depositId = '';
  const created: string[] = [];

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
    expect(error).toBeNull();
    original = s as Record<string, unknown>;
    expect((await db.from('company_settings').update({
      payments_enabled: true, payment_iban: 'SK3112000000198742637541', deposit_method: 'transfer', deposit_amount: 1000,
      payment_card_enabled: false, mileage_km_per_day: 200, mileage_extra_km_price: 0.3,
    }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    tb = await createTestBooking(db); // far future, 7 days, confirmed
    const b = await db.from('bookings').select('vehicle_id, staff_metadata').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    vehicleId = b.data!.vehicle_id as string;
    const meta = (b.data!.staff_metadata ?? {}) as Record<string, unknown>;
    expect((await db.from('bookings').update({ staff_metadata: {
      ...meta, handover_vehicle_data: { km: '10000' }, return_vehicle_data: { km: '12000' },
    } }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
    const dep = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'deposit', p_amount: 1000, p_due_date: null, p_method: 'transfer' });
    expect(dep.error).toBeNull();
    depositId = (dep.data as { id: string }).id;
    expect((await db.rpc('update_payment', { p_payment_id: depositId, p_action: 'received', p_amount: 1000 })).error).toBeNull();
  });

  test.afterAll(async () => {
    if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
    if (created.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', created);
    if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  test('the database checks the new rules and the km terms of a booking', async () => {
    // Bad values are refused.
    for (const bad of [
      { kind: 'fee', name_i18n: { en: `E2E-Bad1-${RUN}` }, calc: 'per_booking', amount: 10, min_nights: 6, max_nights: 3 },
      { kind: 'extra', name_i18n: { en: `E2E-Bad2-${RUN}` }, calc: 'per_booking', amount: 10, rule_trigger: 'weekend_holiday' },
      { kind: 'fee', name_i18n: { en: `E2E-Bad3-${RUN}` }, calc: 'per_booking', amount: 10, unlimited_km: true },
    ]) {
      const r = await db.from('booking_charges').insert({ company_id: DEMO_COMPANY_ID, ...bad }).select('id').single();
      if (r.data?.id) created.push(r.data.id);
      expect(r.error?.code, JSON.stringify(bad)).toBe('23514');
    }
    const ok = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: { en: `E2E-Weekend-${RUN}` }, calc: 'per_week', amount: 5,
      rule_trigger: 'weekend_holiday', min_nights: 2, max_nights: 30, active: false,
    }).select('id').single();
    expect(ok.error).toBeNull();
    created.push(ok.data!.id);

    // The staff price list carries the new fields.
    const rates = await db.from('vehicle_rates').select('km_per_day, km_unlimited').eq('vehicle_id', vehicleId);
    expect(rates.error).toBeNull();

    const r = await db.rpc('get_booking_km_terms', { p_booking_id: tb.bookingId });
    expect(r.error).toBeNull();
    const k = r.data as { unlimited: boolean; allowance: number | null; units: number; driven: number; over_km: number; over_cost: number | null; extra_km_price: number };
    expect(k.driven).toBe(2000);
    expect(Number(k.extra_km_price)).toBe(0.3);
    const vanHasKm = (rates.data ?? []).some((x) => x.km_per_day != null || x.km_unlimited);
    if (!vanHasKm) {
      expect(k.unlimited).toBe(false);
      expect([7, 8]).toContain(k.units);
      expect(k.allowance).toBe(200 * k.units);
    }
    if (!k.unlimited) {
      expect(k.over_km).toBe(Math.max(0, 2000 - (k.allowance ?? 0)));
      expect(Number(k.over_cost)).toBeCloseTo(k.over_km * 0.3, 2);
    }
  });

  test('return checklist shows km driven and over; the refund is filled in minus the extra km', async ({ page }) => {
    const r = await db.rpc('get_booking_km_terms', { p_booking_id: tb.bookingId });
    const k = r.data as { unlimited: boolean; over_km: number; over_cost: number | null };
    test.skip(k.unlimited || !(k.over_km > 0), 'this demo van has more km included than the test drive');

    await page.goto(`/${LOCALE}/staff/checklists/${tb.returnId}`);
    const sum = page.getByTestId('km-summary');
    await expect(sum).toBeVisible({ timeout: 60_000 });
    await expect(sum.getByTestId('km-driven')).toContainText('2');
    await expect(sum).toHaveAttribute('data-over', String(k.over_km));
    await expect(sum.getByTestId('km-over')).toBeVisible();

    await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
    const box = page.getByTestId('booking-payments');
    await expect(box).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {}); // km terms loaded
    const row = box.locator(`[data-testid="payment-row"][data-kind="deposit"]`);
    await row.getByTestId('payment-refund-due').click();
    await row.getByTestId('payment-refunded').click({ timeout: 20_000 });
    const expected = Math.round((1000 - Number(k.over_cost)) * 100) / 100;
    await expect(box.getByTestId('payment-amount')).toHaveValue(String(expected), { timeout: 15_000 });
    await expect(box.getByTestId('payment-refund-km')).toBeVisible();
  });

  test('pricing page: km column with help, bad km refused; charge conditions open', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/pricing#prices`); // km column is on the Prices tab
    await expect(page.getByTestId('prices-km-help')).toBeVisible({ timeout: 60_000 });
    const km = page.getByTestId(`base-km-${vehicleId}`);
    await expect(km).toBeVisible();
    const before = await km.inputValue();
    await km.fill('abc');
    await page.getByTestId('save-prices').click();
    await expect(page.getByTestId('prices-msg')).toContainText('km per day must be a whole number', { timeout: 15_000 });
    await km.fill(before); // nothing was saved

    await page.goto(`/${LOCALE}/staff/pricing#extras`);
    await expect(page.getByTestId('add-fee')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('add-fee').click();
    const card = page.getByTestId('charge-card-new-fee');
    await expect(card.getByTestId('charge-calc').locator('option[value="per_week"]')).toHaveCount(1);
    const cond = card.getByTestId('charge-conditions');
    await cond.locator('summary').click();
    await expect(cond.getByTestId('charge-weekend')).toBeVisible();
    await expect(cond.getByTestId('charge-unlimited-km')).toHaveCount(0); // extras only
    await card.getByTestId('charge-name').fill(`E2E-Cond-${RUN}`);
    await card.getByTestId('charge-amount').fill('10');
    await cond.getByTestId('charge-min-nights').fill('6');
    await cond.getByTestId('charge-max-nights').fill('3');
    await card.getByTestId('charge-save').click();
    await expect(card.getByTestId('charge-msg')).toContainText('Nights must be whole numbers', { timeout: 15_000 });
    await cond.getByTestId('charge-max-nights').fill('');
    await cond.getByTestId('charge-weekend').check();
    await card.getByTestId('charge-save').click();
    let id = '';
    await expect.poll(async () => {
      const { data } = await db.from('booking_charges').select('id, name_i18n, min_nights, rule_trigger').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'fee');
      const row = (data ?? []).find((x) => Object.values(x.name_i18n ?? {}).includes(`E2E-Cond-${RUN}`));
      id = row?.id ?? '';
      return row ? [row.min_nights, row.rule_trigger] : null;
    }, { timeout: 15_000 }).toEqual([6, 'weekend_holiday']);
    created.push(id);
  });

  test('Company → Payments: foreign deposit and home countries save; bad codes are refused', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/company#payments`);
    const s = page.getByTestId('payment-settings');
    await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await s.getByTestId('pay-deposit-foreign').fill('1500');
    const home = s.getByTestId('pay-deposit-home');
    await home.fill('SKX');
    await home.press('Enter');
    await expect(s.getByTestId('pay-msg')).toContainText('country codes', { timeout: 15_000 });
    await home.fill('sk, cz');
    await home.press('Enter');
    await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
    const { data } = await db.from('company_settings').select('deposit_home_countries, deposit_foreign_amount').eq('id', DEMO_COMPANY_ID).single();
    expect(data?.deposit_home_countries).toEqual(['SK', 'CZ']);
    expect(Number(data?.deposit_foreign_amount)).toBe(1500);
  });
});

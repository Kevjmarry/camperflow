import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import {
  blocksHandover, checkDriver, effectiveRules, licenceCovers, requiredLicence,
} from '../../../lib/booking/driverEligibility';
import { bookingTotal } from '../../../lib/finance/bookingTotal';
import { buildContractValues, sampleContractSource } from '../../../lib/contracts/fields';
import { EXTRAS_TABLE } from '../../../lib/contracts/template';

// Migration 195 and the locations follow-ups:
// - licence categories: the van's weight says which licence it needs (B / C1 / C); drivers' categories
//   come from online check-in or the staff form; a missing or wrong category blocks until a manager
//   approves;
// - sites on the New booking form, with the one-way price saved and added to the total (an agreed
//   price stays the full amount), and the one-way line in the contract.
// Demo companies only: one throwaway booking, sites named "E2E-LOC SL …" (deleted afterwards; the
// locations spec's clean-up also catches them), and the van's weight is put back as it was.

const LOCALE = 'en';
const RUN = Date.now();
const DAY = 86_400_000;

// ── Pure checks ────────────────────────────────────────────────────────────────────────────────

test('licence needed from the van weight, and which categories cover it', () => {
  expect(requiredLicence(null)).toBe('B');
  expect(requiredLicence(3500)).toBe('B');
  expect(requiredLicence(3501)).toBe('C1');
  expect(requiredLicence(7500)).toBe('C1');
  expect(requiredLicence(7501)).toBe('C');
  expect(licenceCovers(null, 'B')).toBe(true);
  expect(licenceCovers(['B'], 'C1')).toBe(false);
  expect(licenceCovers(['B', 'C1'], 'C1')).toBe(true);
  expect(licenceCovers(['B', 'C'], 'C1')).toBe(true); // C includes C1
  expect(licenceCovers(['B', 'C1'], 'C')).toBe(false);
  expect(licenceCovers(['CE'], 'C')).toBe(true);
  // No weight = no category check, and the rules look exactly as before.
  expect(effectiveRules({ driver_min_age: 21 })).toEqual({ min_age: 21, max_age: null, min_licence_years: null });
  expect(effectiveRules({}, 4200)).toMatchObject({ licence: 'C1' });
});

test('a heavy van: missing categories block, a wrong one fails, an override lifts both', () => {
  const rules = effectiveRules({}, 4200);
  const adult = { date_of_birth: '1990-01-01', licence_issued_on: '2010-01-01' };
  const missing = checkDriver(rules, { ...adult, licence_categories: null }, '2031-06-01');
  expect(missing).toMatchObject({ status: 'unknown', missing: ['licence_categories'] });
  expect(blocksHandover(missing, null)).toBe(true);
  expect(blocksHandover(missing, 'Licence seen at the desk')).toBe(false);
  const wrong = checkDriver(rules, { ...adult, licence_categories: ['B'] }, '2031-06-01');
  expect(wrong).toMatchObject({ status: 'fail', reasons: ['licence_category'] });
  expect(blocksHandover(wrong, null)).toBe(true);
  expect(checkDriver(rules, { ...adult, licence_categories: ['B', 'C1'] }, '2031-06-01').status).toBe('ok');
  // A normal van never asks: missing categories don't matter.
  expect(checkDriver(effectiveRules({}, 3000), { ...adult, licence_categories: null }, '2031-06-01').status).toBe('ok');
});

test('the one-way fee is added where the total is worked out; an agreed or confirmed price stays as it is', () => {
  expect(bookingTotal({ calculated: 500, oneWayFee: 150 })).toMatchObject({ amount: 650, source: 'calculated' });
  expect(bookingTotal({ rental: 400, savedLinesTotal: 100, oneWayFee: 150 })).toMatchObject({ amount: 650, source: 'lines' });
  expect(bookingTotal({ agreedPrice: 700, calculated: 500, oneWayFee: 150 })).toMatchObject({ amount: 700, source: 'agreed' });
  expect(bookingTotal({ confirmedPrice: 650, calculated: 500, oneWayFee: 150 })).toMatchObject({ amount: 650, source: 'confirmed' });
  expect(bookingTotal({ calculated: 500, oneWayFee: null })).toMatchObject({ amount: 500 });
});

test('the contract lists the one-way line in the extras table', () => {
  const src = sampleContractSource('en', 'UTC');
  src.lines = [...src.lines, { kind: 'one_way', code: null, name: 'One-way: Site A → Site B', qty: 1, amount: 150 }];
  const values = buildContractValues(src);
  expect(String(values[EXTRAS_TABLE])).toContain('One-way: Site A → Site B');
});

// ── Database and screens ───────────────────────────────────────────────────────────────────────

test.describe('with the demo company', () => {
  test.describe.configure({ mode: 'serial' });

  let db: SupabaseClient;
  let anon: SupabaseClient;
  let tb: TestBooking | null = null;
  let token = '';
  let vehicleId = '';
  let originalWeight: number | null = null;
  const newBookingIds: string[] = [];
  const NAME = `E2E SL Guest ${RUN}`;

  const renter = {
    renter_type: 'individual', full_name: 'E2E SL Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456',
    street: 'Testova 1', postal_code: '81101', city: 'Bratislava', country: 'Slovakia', phone: '+421900000000', email: 'e2e-sl@example.com',
  };
  const driver = { full_name: 'E2E SL Driver', licence_number: 'DL-SL', date_of_birth: '1990-05-01', licence_issued_on: '2010-01-01' };
  const save = (drivers: unknown[]) =>
    anon.rpc('guest_save_checkin', { p_code: tb!.bookingNumber, p_token: token, p_renter: renter, p_drivers: drivers });
  const cats = async () => (await db.from('booking_drivers').select('licence_categories, override_reason')
    .eq('booking_id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('position', 1).single()).data!;

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await db.from('company_locations').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E-LOC%'); // a crashed run's leftovers
    tb = await createTestBooking(db);
    const { data: b } = await db.from('bookings').select('guest_access_token, vehicle_id').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    token = b!.guest_access_token as string;
    vehicleId = b!.vehicle_id as string;
    expect(vehicleId, 'the test booking has a van').toBeTruthy();
    originalWeight = ((await db.from('vehicles').select('max_weight_kg').eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID).single()).data?.max_weight_kg as number | null) ?? null;
    expect((await db.from('vehicles').update({ max_weight_kg: 4200 }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  });

  test.afterAll(async () => {
    if (!db) return;
    if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
    for (const id of newBookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
    await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).eq('customer_name', NAME);
    await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).eq('full_name', NAME);
    if (vehicleId) await db.from('vehicles').update({ max_weight_kg: originalWeight }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
    await db.from('company_locations').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E-LOC%');
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  test('check-in: the heavy van asks for C1; categories are checked, saved, kept and clear an override', async () => {
    const got = await anon.rpc('guest_get_checkin', { p_code: tb!.bookingNumber, p_token: token });
    expect(got.data).toMatchObject({ required_licence: 'C1' });
    for (const bad of [['X'], 'B', [1], ['B', 'BE', 'C1', 'C1E', 'C', 'CE', 'B']]) {
      expect((await save([{ ...driver, licence_categories: bad }])).data, JSON.stringify(bad)).toMatchObject({ ok: false, field: 'licence_categories' });
    }
    expect((await save([{ ...driver, licence_categories: ['C1', 'B', 'B'] }])).data).toEqual({ ok: true });
    expect((await cats()).licence_categories).toEqual(['B', 'C1']); // sorted, no duplicates
    expect((await save([driver])).data).toEqual({ ok: true }); // an older page without categories
    expect((await cats()).licence_categories).toEqual(['B', 'C1']);
    // The table refuses unknown categories too.
    const direct = await db.from('booking_drivers').update({ licence_categories: ['Z'] }).eq('booking_id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('position', 1);
    expect(direct.error?.code).toBe('23514');
    // A manager's approval is cleared when the categories change.
    expect((await db.from('booking_drivers').update({ override_reason: 'Licence seen at the desk' }).eq('booking_id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('position', 1)).error).toBeNull();
    expect((await cats()).override_reason).toBe('Licence seen at the desk');
    expect((await save([{ ...driver, licence_categories: ['B'] }])).data).toEqual({ ok: true });
    expect(await cats()).toEqual({ licence_categories: ['B'], override_reason: null });
  });

  test('check-in page shows the category boxes; staff fix them on the booking', async ({ page }) => {
    await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb!.bookingNumber)}/checkin?token=${token}`);
    await expect(page.getByTestId('checkin-form')).toBeVisible({ timeout: 60_000 });
    const box = page.getByTestId('checkin-driver-1-categories');
    await expect(box).toBeVisible();
    await expect(box).toContainText('C1');
    await expect(page.getByTestId('checkin-driver-1-cat-B')).toBeChecked();
    await expect(page.getByTestId('checkin-driver-1-warning')).toBeVisible(); // B only: not enough for this van

    await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
    const details = page.getByTestId('renter-details');
    await expect(details).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await details.getByTestId('renter-driver-1-cat-C1').check();
    await details.getByTestId('renter-save').click();
    await expect(details.getByTestId('renter-msg')).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await cats()).licence_categories, { timeout: 15_000 }).toEqual(['B', 'C1']);
  });

  test('New booking: sites with a one-way price; the price is saved and added to the total', async ({ page }) => {
    const a = (await db.from('company_locations').insert({ company_id: DEMO_COMPANY_ID, name: 'E2E-LOC SL A', sort_order: 0 }).select('id').single()).data!;
    const b = (await db.from('company_locations').insert({ company_id: DEMO_COMPANY_ID, name: 'E2E-LOC SL B', sort_order: 1 }).select('id').single()).data!;
    expect((await db.from('company_location_fees').insert({ company_id: DEMO_COMPANY_ID, from_location_id: a.id, to_location_id: b.id, fee: 120 })).error).toBeNull();

    await page.goto(`/${LOCALE}/staff/bookings/new`);
    const sites = page.getByTestId('booking-new-sites');
    await expect(sites).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('booking-new-site-pickup').selectOption(a.id as string);
    await expect(page.getByTestId('booking-new-site-return')).toHaveValue(a.id as string); // a round trip first
    await page.getByTestId('booking-new-site-return').selectOption(b.id as string);
    await expect(sites).toHaveAttribute('data-fee', '120');
    await expect(page.getByTestId('booking-new-sites-fee')).toContainText('added to the booking total');

    const pickup = Date.UTC(2096, 0, 1) + (RUN % 300) * DAY;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    await page.locator('input[name="pickup_at"]').fill(`${day(pickup)}T10:00`);
    await page.locator('input[name="return_at"]').fill(`${day(pickup + 3 * DAY)}T17:00`);
    await page.locator('input[name="customer_name"]').fill('E2E SL Guest');
    await page.locator('input[name="customer_last_name"]').fill(String(RUN));
    await page.locator('input[name="customer_phone"]').fill('+421900555777');
    await page.getByTestId('booking-new-submit').click();
    await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/bookings$`), { timeout: 30_000 });

    const { data: bk } = await db.from('bookings').select('id, pickup_location_id, return_location_id, one_way_fee')
      .eq('company_id', DEMO_COMPANY_ID).eq('customer_name', NAME).single();
    newBookingIds.push(bk!.id as string);
    expect(bk).toMatchObject({ pickup_location_id: a.id, return_location_id: b.id });
    expect(Number(bk!.one_way_fee)).toBe(120);
  });
});

import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { driverCap, isExtraDriverExtra, unpaidExtraDrivers, MAX_DRIVERS } from '../../../lib/booking/drivers';
import { buildContractValues, sampleContractSource, CONTRACT_FIELDS } from '../../../lib/contracts/fields';
import { TABLE_KEYS } from '../../../lib/contracts/template';

// Migration 200 (Epic audit 2026-12-20): up to 5 drivers per booking (fewer than the van's seats
// never). Guests add them at online check-in, staff on the booking; contracts get driver 3–5 and
// {{drivers.all}}; staff see a warning when a company with an "additional driver" extra has more
// drivers on a booking than 2 free plus those paid for. Demo companies only: the test booking and
// the test extra are deleted.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// ── Pure checks ────────────────────────────────────────────────────────────────────────────────

test('caps, the extra-driver name and the unpaid count', () => {
  expect(MAX_DRIVERS).toBe(5);
  expect(driverCap(null)).toBe(5);
  expect(driverCap(4)).toBe(4);
  expect(driverCap(7)).toBe(5);
  expect(isExtraDriverExtra({ en: 'Additional driver (from the 3rd)' })).toBe(true);
  expect(isExtraDriverExtra({ sk: 'Ďalší vodič' })).toBe(true);
  expect(isExtraDriverExtra({ de: 'Zusätzlicher Fahrer' })).toBe(true);
  expect(isExtraDriverExtra({ en: 'Bike rack' }, 'Bike rack')).toBe(false);
  expect(unpaidExtraDrivers(2, 0)).toBe(0);
  expect(unpaidExtraDrivers(4, 1)).toBe(1);
  expect(unpaidExtraDrivers(4, 2)).toBe(0);
});

test('contracts: driver 3–5 fields and the all-drivers table', () => {
  expect(CONTRACT_FIELDS).toEqual(expect.arrayContaining(['driver3.name', 'driver5.licence', 'drivers.all']));
  expect(TABLE_KEYS).toContain('drivers.all');
  const src = sampleContractSource('en', 'Europe/Bratislava');
  expect(src.drivers).toHaveLength(3); // the preview sample has 3 drivers
  const four = [...src.drivers.slice(0, 2), { full_name: 'Third Driver', licence_number: 'L3' }, { full_name: 'Fourth Driver', licence_number: 'L4' }].slice(0, 4);
  const v = buildContractValues({ ...src, drivers: four });
  expect(v['driver3.name']).toBe('Third Driver');
  expect(v['driver4.licence']).toBe('L4');
  expect(v['driver5.name']).toBe('—');
  expect(String(v['drivers.all']).split('\n')).toHaveLength(4);
  expect(String(v['drivers.all']).split('\n')[2]).toBe('3.\tThird Driver\tL3');
});

// ── With the demo company ──────────────────────────────────────────────────────────────────────

test.describe('with the demo company', () => {
  test.describe.configure({ mode: 'serial' });

  let db: SupabaseClient;
  let anon: SupabaseClient;
  let tb: TestBooking;
  let token = '';
  let extraId = '';
  const renter = { renter_type: 'individual', full_name: 'E2E Drivers Renter', date_of_birth: '1985-03-01', id_document_number: 'ED1', email: 'e2e-drivers@example.com' };
  const driver = (n: number) => ({ full_name: `E2E Driver ${n}`, licence_number: `L${n}`, date_of_birth: '1980-01-01', licence_issued_on: '2000-01-01' });
  const save = (drivers: unknown[]) => anon.rpc('guest_save_checkin', { p_code: tb.bookingNumber, p_token: token, p_renter: renter, p_drivers: drivers });

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    tb = await createTestBooking(db);
    token = (await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single()).data!.guest_access_token as string;
  });

  test.afterAll(async () => {
    if (!db) return;
    if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
    if (extraId) await db.from('extras').delete().eq('id', extraId).eq('company_id', DEMO_COMPANY_ID);
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  test('online check-in takes 5 drivers and refuses a 6th; the table keeps positions 1–5', async () => {
    expect((await save([1, 2, 3, 4, 5].map(driver))).data).toEqual({ ok: true });
    const { data: rows } = await db.from('booking_drivers').select('position, full_name').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).order('position');
    expect(rows!.map((r) => r.position)).toEqual([1, 2, 3, 4, 5]);
    expect((await save([1, 2, 3, 4, 5, 6].map(driver))).data).toMatchObject({ ok: false, error: 'invalid_input' });
    const sixth = await db.from('booking_drivers').insert({ booking_id: tb.bookingId, company_id: DEMO_COMPANY_ID, position: 6, full_name: 'X' });
    expect(sixth.error).not.toBeNull();
    // Back to 3 drivers: 4 and 5 are removed.
    expect((await save([1, 2, 3].map(driver))).data).toEqual({ ok: true });
    const { count } = await db.from('booking_drivers').select('id', { count: 'exact', head: true }).eq('booking_id', tb.bookingId);
    expect(count).toBe(3);
  });

  test('the guest form adds drivers up to 5', async ({ page }) => {
    await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}/checkin?token=${token}`);
    await expect(page.getByTestId('checkin-form')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('checkin-driver-3-name')).toHaveValue('E2E Driver 3');
    const add = page.getByTestId('checkin-add-driver');
    await add.click();
    await add.click();
    await expect(page.getByTestId('checkin-driver-5-name')).toBeVisible();
    await expect(add).toHaveCount(0);
    // A driver in the middle can be removed.
    await page.getByTestId('checkin-remove-driver-5').click();
    await expect(page.getByTestId('checkin-driver-5-name')).toHaveCount(0);
    await expect(add).toBeVisible();
  });

  test('staff: with an "additional driver" extra, 3 drivers and none paid shows a warning', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
    await expect(page.getByTestId('renter-driver-3-name')).toHaveValue('E2E Driver 3', { timeout: 60_000 });
    // Without such an extra in the catalog there is no warning ...
    const { data: cat } = await db.from('extras').select('name, name_i18n').eq('company_id', DEMO_COMPANY_ID);
    const hasOne = (cat ?? []).some((x) => isExtraDriverExtra(x.name_i18n as Record<string, string> | null, x.name as string | null));
    if (!hasOne) await expect(page.getByTestId('renter-extra-drivers-unpaid')).toHaveCount(0);
    // ... with one, the 3rd driver is unpaid.
    const x = await db.from('extras').insert({
      company_id: DEMO_COMPANY_ID, item_type: 'service', name_i18n: { en: `E2E-DRIVERS Additional driver ${RUN}` }, on_checklist: false,
    }).select('id').single();
    expect(x.error).toBeNull();
    extraId = x.data!.id as string;
    await page.reload();
    const warn = page.getByTestId('renter-extra-drivers-unpaid');
    await expect(warn).toBeVisible({ timeout: 60_000 });
    await expect(warn).toHaveAttribute('data-unpaid', '1');
    await expect(warn).toContainText('3 drivers');
  });
});

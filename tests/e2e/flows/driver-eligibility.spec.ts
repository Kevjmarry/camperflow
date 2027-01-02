import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { checkDriver, effectiveRules, fullYears, rulesHint, blocksHandover } from '../../../lib/booking/driverEligibility';

// Driver eligibility — migration 113: per-company age / licence limits (own and insurer's), checked
// for every driver at guest check-in, contract preparation and handover; a manager can approve a
// driver who fails, with a reason. Demo companies only: one throwaway booking (deleted afterwards),
// and the demo company's limits are put back exactly as they were.

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const LIMIT_COLS = 'driver_min_age, driver_max_age, driver_min_licence_years, insurer_min_age, insurer_max_age, insurer_min_licence_years';

// ── The shared check (no browser, no database) ───────────────────────────────

test('the stricter of company and insurer limits applies', () => {
  expect(effectiveRules({ driver_min_age: 23, insurer_min_age: 21 })).toEqual({ min_age: 23, max_age: null, min_licence_years: null });
  expect(effectiveRules({ driver_max_age: 80, insurer_max_age: 75, insurer_min_licence_years: 2 })).toEqual({ min_age: null, max_age: 75, min_licence_years: 2 });
  expect(effectiveRules(null)).toEqual({ min_age: null, max_age: null, min_licence_years: null });
  expect(rulesHint({ driver_min_age: 23 })).toBe('company_only');
  expect(rulesHint({ insurer_min_age: 21 })).toBe('insurer_only');
  expect(rulesHint({ driver_min_age: 23, insurer_min_age: 21 })).toBeNull();
  expect(rulesHint({})).toBeNull();
});

test('age counts full years on the pickup date; a birthday on that day counts', () => {
  expect(fullYears('2004-06-15', '2027-06-14')).toBe(22);
  expect(fullYears('2004-06-15', '2027-06-15')).toBe(23);
  const rules = { min_age: 23, max_age: null, min_licence_years: null };
  expect(checkDriver(rules, { date_of_birth: '2004-06-15', licence_issued_on: null }, '2027-06-14')).toMatchObject({ status: 'fail', reasons: ['too_young'], age: 22 });
  expect(checkDriver(rules, { date_of_birth: '2004-06-15', licence_issued_on: null }, '2027-06-15')).toMatchObject({ status: 'ok', age: 23 });
  expect(checkDriver(rules, { date_of_birth: '1930-01-01', licence_issued_on: null }, '2027-06-15').status).toBe('ok'); // no maximum
});

test('maximum age, licence years and missing dates', () => {
  const rules = { min_age: 21, max_age: 75, min_licence_years: 2 };
  expect(checkDriver(rules, { date_of_birth: '1950-01-01', licence_issued_on: '1970-01-01' }, '2027-01-02')).toMatchObject({ status: 'fail', reasons: ['too_old'] });
  expect(checkDriver(rules, { date_of_birth: '1990-01-01', licence_issued_on: '2026-01-01' }, '2027-06-01')).toMatchObject({ status: 'fail', reasons: ['licence_too_new'], licenceYears: 1 });
  expect(checkDriver(rules, { date_of_birth: '1990-01-01', licence_issued_on: '2025-06-01' }, '2027-06-01').status).toBe('ok');
  const missing = checkDriver(rules, { date_of_birth: null, licence_issued_on: null }, '2027-06-01');
  expect(missing).toMatchObject({ status: 'unknown', missing: ['date_of_birth', 'licence_issued_on'] });
  // Only a failed driver blocks; an override with a reason lifts the block; missing dates only warn.
  expect(blocksHandover(missing, null)).toBe(false);
  const fail = checkDriver(rules, { date_of_birth: '2010-01-01', licence_issued_on: null }, '2027-06-01');
  expect(blocksHandover(fail, null)).toBe(true);
  expect(blocksHandover(fail, 'Insurer approved by email')).toBe(false);
  // Licence rule optional: without it, no licence date is needed.
  expect(checkDriver({ min_age: 23, max_age: null, min_licence_years: null }, { date_of_birth: '1990-01-01', licence_issued_on: null }, '2027-06-01').status).toBe('ok');
});

// ── Database and screens ─────────────────────────────────────────────────────

test.describe('with a booking', () => {
  test.describe.configure({ mode: 'serial' });

  let db: SupabaseClient;
  let anon: SupabaseClient;
  let tb: TestBooking;
  let token: string;
  let original: Record<string, number | null> | null = null;

  const renter = {
    renter_type: 'individual', full_name: 'E2E Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456',
    street: 'Testova 1', postal_code: '81101', city: 'Bratislava', country: 'Slovakia', phone: '+421900000000', email: 'e2e-renter@example.com',
  };
  const adult = { full_name: 'E2E Adult Driver', licence_number: 'DL-1', date_of_birth: '1990-05-01', licence_issued_on: '2010-01-01' };
  const young = { full_name: 'E2E Young Driver', licence_number: 'DL-2', date_of_birth: '2010-01-01', licence_issued_on: '2026-01-01' };
  const save = (drivers: unknown[], t = token) =>
    anon.rpc('guest_save_checkin', { p_code: tb.bookingNumber, p_token: t, p_renter: renter, p_drivers: drivers });
  const driverRow = async (position: number) =>
    (await db.from('booking_drivers').select('id, override_reason, override_by, override_at, date_of_birth')
      .eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('position', position).single()).data!;

  test.beforeAll(async () => {
    ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: s, error } = await db.from('company_settings').select(LIMIT_COLS).eq('id', DEMO_COMPANY_ID).single();
    expect(error).toBeNull();
    original = s as unknown as Record<string, number | null>;
    tb = await createTestBooking(db);
    const { data } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    token = data!.guest_access_token as string;
  });

  test.afterAll(async () => {
    if (!db) return;
    if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
    if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  });

  test('staff set the limits on the Company settings page, with hints', async ({ page }) => {
    await db.from('company_settings').update({
      driver_min_age: null, driver_max_age: null, driver_min_licence_years: null,
      insurer_min_age: null, insurer_max_age: null, insurer_min_licence_years: null,
    }).eq('id', DEMO_COMPANY_ID);
    await page.goto(`/${LOCALE}/staff/company#driver-requirements`); // opens the Rental rules tab
    const section = page.getByTestId('driver-requirements');
    await expect(section).toBeVisible({ timeout: 60_000 });
    await expect(section).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
    await section.getByTestId('driver-req-driver_min_age').fill('23');
    await expect(section.getByTestId('driver-req-hint')).toHaveAttribute('data-rule-hint', 'company_only');
    await section.getByTestId('driver-req-insurer_min_age').fill('21');
    await expect(section.getByTestId('driver-req-hint')).toHaveCount(0);
    await section.getByTestId('driver-req-insurer_min_licence_years').fill('3');
    await expect(section.getByTestId('driver-req-effective')).toContainText('min. age 23');
    await page.getByTestId('company-save-bar').locator('button[type="submit"]').click(); // the page's one Save
    await expect(section.getByTestId('driver-req-msg')).toHaveText('Saved');

    const { data } = await db.from('company_settings').select(LIMIT_COLS).eq('id', DEMO_COMPANY_ID).single();
    expect(data).toMatchObject({ driver_min_age: 23, driver_max_age: null, insurer_min_age: 21, insurer_min_licence_years: 3 });

    // The database refuses a minimum above the maximum.
    const bad = await db.from('company_settings').update({ driver_min_age: 30, driver_max_age: 25 }).eq('id', DEMO_COMPANY_ID);
    expect(bad.error?.code).toBe('23514');
  });

  test('the guest check-in returns the limits only with the right token, and checks driver dates', async () => {
    const ok = await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: token });
    expect(ok.data).toMatchObject({ driver_rules: { min_age: 23, max_age: null, min_licence_years: 3 } });
    expect((ok.data as { driver_rules: Record<string, unknown> }).driver_rules).not.toHaveProperty('insurer_min_age');
    expect((await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: WRONG_TOKEN })).data).toBeNull();
    expect((await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: null })).data).toBeNull();
    expect((await save([adult], WRONG_TOKEN)).data).toEqual({ ok: false, error: 'not_found' });

    for (const bad of [
      { ...adult, date_of_birth: 'not-a-date' },
      { ...adult, date_of_birth: '2020-01-01' },             // younger than 16
      { ...adult, licence_issued_on: '2999-01-01' },         // in the future
      { ...adult, licence_issued_on: '1980-01-01' },         // before the date of birth
    ]) {
      expect((await save([bad])).data, JSON.stringify(bad)).toMatchObject({ ok: false, field: 'driver_dates' });
    }
    expect((await save([adult, young])).data).toEqual({ ok: true });
    const { data: rows } = await db.from('booking_drivers').select('position, date_of_birth, licence_issued_on')
      .eq('booking_id', tb.bookingId).order('position');
    expect(rows).toEqual([
      { position: 1, date_of_birth: adult.date_of_birth, licence_issued_on: adult.licence_issued_on },
      { position: 2, date_of_birth: young.date_of_birth, licence_issued_on: young.licence_issued_on },
    ]);
  });

  test('overrides: a reason is required, the database stamps who and when, new details clear it', async () => {
    expect((await anon.from('booking_drivers').update({ override_reason: 'Anon trying' }).eq('booking_id', tb.bookingId).select('id')).data ?? []).toEqual([]);

    const row = await driverRow(2);
    const short = await db.from('booking_drivers').update({ override_reason: 'ok' }).eq('id', row.id).eq('company_id', DEMO_COMPANY_ID);
    expect(short.error?.code).toBe('23514');

    const fake = await db.from('booking_drivers')
      .update({ override_reason: 'Insurer approved by email', override_by: null, override_at: '2000-01-01T00:00:00Z' })
      .eq('id', row.id).eq('company_id', DEMO_COMPANY_ID);
    expect(fake.error).toBeNull();
    const stamped = await driverRow(2);
    expect(stamped.override_reason).toBe('Insurer approved by email');
    expect(stamped.override_by).not.toBeNull();                       // the signed-in manager, not the caller's value
    expect(Date.parse(stamped.override_at!)).toBeGreaterThan(Date.now() - 10 * 60_000);

    // The guest saves again with the same details: the approval stays.
    expect((await save([adult, young])).data).toEqual({ ok: true });
    expect((await driverRow(2)).override_reason).toBe('Insurer approved by email');

    // Different date of birth: the approval no longer applies.
    expect((await save([adult, { ...young, date_of_birth: '2009-12-31' }])).data).toEqual({ ok: true });
    expect(await driverRow(2)).toMatchObject({ override_reason: null, override_by: null, override_at: null });

    // Removing the second driver removes its row.
    expect((await save([adult])).data).toEqual({ ok: true });
    const { count } = await db.from('booking_drivers').select('id', { count: 'exact', head: true }).eq('booking_id', tb.bookingId);
    expect(count).toBe(1);
  });

  test('the guest sees a warning for a driver who is too young', async ({ page }) => {
    await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}/checkin?token=${token}`);
    await expect(page.getByTestId('checkin-form')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('checkin-driver-1-warning')).toHaveCount(0);
    await page.getByTestId('checkin-add-driver').click();
    await page.getByTestId('checkin-driver-2-name').fill(young.full_name);
    await page.getByTestId('checkin-driver-2-licence').fill(young.licence_number);
    await page.getByTestId('checkin-driver-2-dob').fill(young.date_of_birth);
    await page.getByTestId('checkin-driver-2-licence-date').fill(young.licence_issued_on);
    await expect(page.getByTestId('checkin-driver-2-warning')).toContainText('at least 23');
    // A warning, not a block: the form can still be sent.
    await page.getByTestId('checkin-save').click();
    await expect(page.getByTestId('checkin-saved')).toBeVisible({ timeout: 15_000 });
  });

  test('a driver who fails blocks the contract until a manager approves them', async ({ page }) => {
    // Without approval the contract can't be started, also not by calling the API directly.
    const refused = await page.request.post(`/api/staff/bookings/${tb.bookingId}/contract`, { data: {} });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toEqual({ error: 'driver_not_eligible' });

    await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
    const panel = page.getByTestId('driver-eligibility');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel).toHaveAttribute('data-blocked', 'true');
    await expect(panel.getByTestId('driver-check-1')).toHaveAttribute('data-status', 'ok');
    await expect(panel.getByTestId('driver-check-2')).toHaveAttribute('data-status', 'fail');
    const sign = page.getByTestId('contract-card-sign');
    if (await sign.count()) await expect(sign).toBeDisabled();

    await panel.getByTestId('driver-override-reason-2').fill('ok');
    await panel.getByTestId('driver-override-save-2').click();
    await expect(panel.getByTestId('driver-eligibility-msg')).toContainText('at least 5');

    await panel.getByTestId('driver-override-reason-2').fill('Insurer approved by email');
    await panel.getByTestId('driver-override-save-2').click();
    await expect(panel.getByTestId('driver-check-2')).toHaveAttribute('data-status', 'overridden', { timeout: 15_000 });
    await expect(panel).toHaveAttribute('data-blocked', 'false');
    if (await sign.count()) await expect(sign).toBeEnabled();
    expect((await driverRow(2)).override_reason).toBe('Insurer approved by email');

    // Approval removed again: blocked again.
    await panel.getByTestId('driver-override-remove-2').click();
    await expect(panel).toHaveAttribute('data-blocked', 'true', { timeout: 15_000 });
  });
});

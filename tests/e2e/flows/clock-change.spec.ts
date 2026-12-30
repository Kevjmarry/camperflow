import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { companyDay } from '../../../lib/time/companyDay';
import { stayDates } from '../../../lib/booking/pricing';
import { daysUntil } from '../../../lib/booking/pickupReminder';
import { nightsBetween } from '../../../lib/widget/events';

// Clock changes (Kevin 2026-12-29): summer time starts on the last Sunday of March and ends on the
// last Sunday of October (2027: 28 March, 31 October). Company days, nights and pickup times must
// not shift by an hour or a day. The server and CI run in UTC, so the browser test runs in Slovakia.

test.use({ timezoneId: 'Europe/Bratislava' });

const SK = 'Europe/Bratislava';

test('company day around midnight on both change days', () => {
  expect(companyDay('2027-03-27T22:30:00Z', SK)).toBe('2027-03-27'); // 23:30 winter time
  expect(companyDay('2027-03-27T23:30:00Z', SK)).toBe('2027-03-28'); // 00:30 winter time
  expect(companyDay('2027-03-28T22:30:00Z', SK)).toBe('2027-03-29'); // 00:30 summer time
  expect(companyDay('2027-10-30T21:30:00Z', SK)).toBe('2027-10-30'); // 23:30 summer time
  expect(companyDay('2027-10-30T22:30:00Z', SK)).toBe('2027-10-31'); // 00:30 summer time
  expect(companyDay('2027-10-31T22:30:00Z', SK)).toBe('2027-10-31'); // 23:30 winter time
  expect(companyDay('2027-10-31T23:30:00Z', SK)).toBe('2027-11-01'); // 00:30 winter time
  // The morning jobs run at 07:00 UTC: the same calendar day in Slovakia and New York.
  for (const iso of ['2027-03-28T07:00:00Z', '2027-10-31T07:00:00Z']) {
    expect(companyDay(iso, SK)).toBe(iso.slice(0, 10));
    expect(companyDay(iso, 'America/New_York')).toBe(iso.slice(0, 10));
  }
  // A broken or missing zone falls back to UTC instead of failing.
  expect(companyDay('2027-03-27T23:30:00Z', 'Bad/Zone')).toBe('2027-03-27');
  expect(companyDay('2027-03-27T23:30:00Z', null)).toBe('2027-03-27');
});

test('nights and days across the change are whole: no 23- or 25-hour day shifts the count', () => {
  expect(stayDates('2027-03-26', '2027-03-30', 'night')).toHaveLength(4);
  expect(stayDates('2027-03-26', '2027-03-30', 'day')).toHaveLength(5);
  expect(stayDates('2027-10-29', '2027-11-02', 'night')).toHaveLength(4);
  expect(stayDates('2027-10-29', '2027-11-02', 'day')).toHaveLength(5);
  expect(stayDates('2027-03-26', '2027-03-30', 'night')).toEqual(['2027-03-26', '2027-03-27', '2027-03-28', '2027-03-29']);
  expect(nightsBetween('2027-03-26', '2027-03-30')).toBe(4);
  expect(nightsBetween('2027-10-29', '2027-11-02')).toBe(4);
  expect(daysUntil('2027-03-27', '2027-03-29')).toBe(2);
  expect(daysUntil('2027-10-30', '2027-11-01')).toBe(2);
});

// ── Browser: New booking typed in Slovak time across the spring change ──────────────────────────
const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = Date.now();
const EMAIL = `e2e-dst-${RUN}@example.com`;
let db: SupabaseClient;

test.describe('New booking across the spring change', () => {
  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  });
  test.afterAll(async () => {
    await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).eq('customer_email', EMAIL);
    await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL);
  });

  test('10:00 before and after the change is saved as 10:00 Slovak time both days', async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
    // A spring far ahead (year varies per run so runs don't clash): Friday before the change → Tuesday after.
    const year = 2034 + (RUN % 5);
    const lastSunday = (() => { const d = new Date(Date.UTC(year, 2, 31)); d.setUTCDate(31 - d.getUTCDay()); return d.getTime(); })();
    const pickup = lastSunday - 2 * DAY, ret = lastSunday + 2 * DAY;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
    const { data: busy } = await db.from('bookings').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID)
      .lt('pickup_at', new Date(ret + DAY).toISOString()).gt('return_at', new Date(pickup - DAY).toISOString());
    const taken = new Set((busy ?? []).map((b) => b.vehicle_id));
    const vehicleId = ((vehicles ?? []).find((v) => !taken.has(v.id))?.id as string) ?? '';
    test.skip(!vehicleId, 'no free demo van');

    await page.goto(`/${LOCALE}/staff/bookings/new`);
    const vehicle = page.locator('select[name="vehicle_id"]');
    await expect(vehicle).toBeVisible({ timeout: 60_000 });
    await expect(vehicle.locator(`option[value="${vehicleId}"]`)).toHaveCount(1, { timeout: 30_000 });
    await vehicle.selectOption(vehicleId);
    await page.locator('input[name="pickup_at"]').fill(`${day(pickup)}T10:00`);
    await page.locator('input[name="return_at"]').fill(`${day(ret)}T10:00`);
    await page.locator('input[name="customer_name"]').fill('E2E Clock change');
    await page.locator('input[name="customer_last_name"]').fill(String(RUN));
    await page.locator('input[name="customer_phone"]').fill('+421900555778');
    await page.locator('input[name="customer_email"]').fill(EMAIL);
    if (await page.getByTestId('block-overlap-accept').count()) await page.getByTestId('block-overlap-accept').check();
    await page.getByTestId('booking-new-submit').click();
    await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/bookings$`), { timeout: 30_000 });

    const { data: booking } = await db.from('bookings').select('id, pickup_at, return_at').eq('company_id', DEMO_COMPANY_ID)
      .eq('customer_email', EMAIL).single();
    expect(booking).toBeTruthy();
    // Winter time (UTC+1) at pickup, summer time (UTC+2) at return.
    expect(new Date(booking!.pickup_at as string).toISOString()).toBe(`${day(pickup)}T09:00:00.000Z`);
    expect(new Date(booking!.return_at as string).toISOString()).toBe(`${day(ret)}T08:00:00.000Z`);
    expect(companyDay(booking!.pickup_at as string, SK)).toBe(day(pickup));
    expect(companyDay(booking!.return_at as string, SK)).toBe(day(ret));

    // Opened again, the edit fields still read 10:00 on both days.
    await page.goto(`/${LOCALE}/staff/bookings/${booking!.id}`);
    await page.getByTestId('booking-action-edit').click();
    await expect(page.locator('#pickup_at')).toHaveValue(`${day(pickup)}T10:00`, { timeout: 30_000 });
    await expect(page.locator('#return_at')).toHaveValue(`${day(ret)}T10:00`);
  });
});

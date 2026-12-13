import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Per-day pricing: the pickup and return days both count. A company that charges per day gets
// {{rental.days}} = nights + 1 in its contracts (Mon to Wed = 3 days); per night it stays the
// number of nights. Demo companies only: the price unit is switched for this file and put back
// afterwards, and the throwaway booking (and its draft contract) is deleted. Nothing is published.

const LOCALE = 'en';
const DAY = 86_400_000;

let db: SupabaseClient;
let savedUnit: string | null = null;
let tb: TestBooking | null = null;

const setUnit = async (unit: string) => {
  const { error } = await db.from('company_settings').update({ booking_price_unit: unit }).eq('id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
};

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data } = await db.from('company_settings').select('booking_price_unit').eq('id', DEMO_COMPANY_ID).single();
  savedUnit = (data?.booking_price_unit as string | null) ?? 'night';
  // Monday 10:00 to Wednesday 07:00 (UTC), far in the future: two nights, three days.
  const pickupAt = new Date(Date.UTC(2032, 2, 1, 10) + (Date.now() % 200) * 7 * DAY); // 1 Mar 2032 is a Monday
  tb = await createTestBooking(db, { pickupAt, returnAt: new Date(pickupAt.getTime() + 2 * DAY - 3 * 3_600_000) });
});

test.afterAll(async () => {
  if (savedUnit) await setUnit(savedUnit);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

async function contractDays(page: import('@playwright/test').Page) {
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  const res = await page.request.post(`/api/staff/bookings/${tb!.bookingId}/contract`, { data: { locale: 'cs' } });
  const body = await res.json().catch(() => ({}));
  test.skip(res.status() === 409 && ['no_template', 'driver_not_eligible'].includes(body.error), `contract not available: ${body.error}`);
  test.skip(res.status() === 403, 'digital contracts are not switched on for this demo company');
  expect(res.status(), JSON.stringify(body)).toBe(200);
  return (body.values as Record<string, string>)['rental.days'];
}

test('per day: the contract counts the pickup and return days (Mon to Wed = 3 days)', async ({ page }) => {
  await setUnit('day');
  expect(await contractDays(page)).toBe('3');
});

test('per night: the contract counts nights (Mon to Wed = 2)', async ({ page }) => {
  await setUnit('night');
  expect(await contractDays(page)).toBe('2');
});

test('the template preview still renders in per-day mode', async ({ page }) => {
  await setUnit('day');
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const res = await page.request.post('/api/staff/legal/contracts/preview', {
    data: { locale: 'cs', body: ['# E2E PER DAY', 'Dní: {{rental.days}}', '| {{signature:staff}} | {{signature:renter}} |'].join('\n') },
  });
  expect(res.status(), await res.text().catch(() => '')).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');
});

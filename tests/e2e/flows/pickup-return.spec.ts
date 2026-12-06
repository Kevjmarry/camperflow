import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// One place for pickup and return (onboarding audit A1): times and place live on Company →
// Pickup & return; the Terms page only points there; a contract prints its booking's own times.
// Alpine demo companies only; changed settings and the test booking are removed afterwards.

const LOCALE = 'en';
let db: SupabaseClient;
let saved: { contract_pickup_place: string | null; contract_pickup_time: string | null; contract_return_time: string | null } | null = null;
let tb: TestBooking | null = null;

test.describe.configure({ mode: 'serial' });

// The iPhone install banner sits over the bottom of the screen, where the Save bar is; keep it closed.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings')
    .select('contract_pickup_place, contract_pickup_time, contract_return_time').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  saved = data as typeof saved;
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
});

test('Company → Pickup & return holds the place and default times, and saves the place', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#pickup-return`);
  const box = page.getByTestId('pickup-return');
  await expect(box).toBeVisible({ timeout: 60_000 });
  // Wait for the saved settings: typing earlier is overwritten when they arrive.
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(box.locator('#pickup_time')).toBeVisible();
  await expect(box.locator('#dropoff_time')).toBeVisible();
  const place = `E2E Depot ${Date.now()}`;
  await box.getByTestId('pickup-place').fill(place);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await db.from('company_settings').select('contract_pickup_place').eq('id', DEMO_COMPANY_ID).single()).data!.contract_pickup_place, { timeout: 20_000 })
    .toBe(place);
});

test('the Terms page no longer asks for times or place, and points to Company', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  await expect(page.getByTestId('contract-defaults')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('contract-default-pickup')).toHaveCount(0);
  await expect(page.getByTestId('contract-default-place')).toHaveCount(0);
  await expect(page.getByTestId('contract-defaults-company-link')).toHaveAttribute('href', `/${LOCALE}/staff/company#pickup-return`);
});

test('a contract prints its booking’s own pickup time, not an old contract default', async ({ page }) => {
  // An old contract default that must no longer win over the booking's time.
  await db.from('company_settings').update({ contract_pickup_time: '09:00' }).eq('id', DEMO_COMPANY_ID);
  const pickupAt = new Date(Date.UTC(2031, 6, 1 + (Date.now() % 200), 13, 47));
  tb = await createTestBooking(db, { pickupAt, returnAt: new Date(pickupAt.getTime() + 5 * 86_400_000) });

  await page.goto(`/${LOCALE}/staff/settings/terms`); // session cookies for page.request
  const res = await page.request.post(`/api/staff/bookings/${tb.bookingId}/contract`, { data: {} });
  const body = await res.json().catch(() => ({}));
  test.skip(res.status() === 409, `contract not available for the test booking: ${body.error}`);
  expect(res.status()).toBe(200);
  const time = String(body.values['rental.pickup_time']);
  expect(time).toContain('47');
  expect(time).not.toMatch(/^0?9[:.]00/);
});

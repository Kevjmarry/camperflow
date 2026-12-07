import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Booking page layout (density audit): quick actions at the top, checklists first, and the guest
// link, the edit fields, the reminders and an empty renter form folded until opened. Editing still
// saves. Demo companies only; the throwaway booking is deleted afterwards.

const LOCALE = 'en';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
});

test('checklists come first; guest link, edit fields and reminders are folded', async ({ page }) => {
  const checklists = await page.locator('#booking-checklists').boundingBox();
  const contract = await page.locator('#booking-contract').boundingBox();
  expect(checklists && contract && checklists.y < contract.y, 'checklists above the contract').toBe(true);

  await expect(page.getByRole('button', { name: 'Copy link' })).toHaveCount(0);
  await expect(page.locator('#customer_name')).toHaveCount(0);
  await expect(page.getByText('Remind me to send pre-arrival message')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);

  await page.getByTestId('booking-action-share').click();
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();

  await page.getByTestId('booking-more-toggle').click();
  await expect(page.locator('#reminders')).toBeVisible();
});

test('an empty renter form is a short summary until "Fill in"', async ({ page }) => {
  const box = page.getByTestId('renter-details');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('renter-id_document_number')).toHaveCount(0);
  await page.getByTestId('renter-open').click();
  await expect(page.getByTestId('renter-id_document_number')).toBeVisible();
});

test('"Edit booking" opens the fields and saving still works', async ({ page }) => {
  await page.getByTestId('booking-action-edit').click();
  await expect(page.locator('#customer_name')).toBeVisible();
  const notes = `E2E layout note ${Date.now()}`;
  await page.locator('#notes').fill(notes);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await db.from('bookings').select('notes').eq('id', tb!.bookingId).single()).data?.notes, { timeout: 20_000 })
    .toBe(notes);
});

test('a link from an Operations reminder (#reminders) opens the reminders', async ({ page }) => {
  await page.goto('about:blank'); // a hash-only change would not reload the page
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}#reminders`);
  await expect(page.locator('#reminders')).toBeVisible({ timeout: 60_000 });
});

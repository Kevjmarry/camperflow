import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Bookings page timeline: centred on the company's own "today" (the demo company's frozen date,
// same as Operations), vehicle names stay visible while scrolling, and an empty window says so.
// One E2E booking (far future) makes sure the timeline has a vehicle row in either demo
// company; it is deleted afterwards.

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
});

test('bookings data carries the company date used by the timeline', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings`);
  const res = await page.request.get('/api/staff/bookings-snapshot');
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(typeof body.companyNow).toBe('string');
  expect(Number.isNaN(new Date(body.companyNow).getTime())).toBe(false);
  expect(typeof body.companyTimezone).toBe('string');
});

test('vehicle names stay visible when the timeline scrolls', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings`);
  const names = page.getByTestId('timeline-vehicle-names');
  await expect(names).toBeVisible({ timeout: 60_000 });
  const firstName = names.locator('span').first();
  await expect(firstName).not.toHaveText('');
  const before = await firstName.boundingBox();

  const scroller = page.getByTestId('timeline-scroll');
  await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);

  await expect(firstName).toBeInViewport();
  const after = await firstName.boundingBox();
  expect(Math.round(after!.x)).toBe(Math.round(before!.x));

});

test('the timeline shows bookings, or says the period is empty and links to one', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings`);
  await expect(page.getByTestId('timeline-vehicle-names')).toBeVisible({ timeout: 60_000 });
  const bars = page.getByTestId('timeline-scroll').locator('a[href*="/staff/bookings/"]');
  const empty = page.getByTestId('timeline-empty-window');
  if (await bars.count() > 0) {
    await expect(empty).toHaveCount(0);
  } else {
    await expect(empty).toBeVisible();
    await expect(page.getByTestId('timeline-nearest-booking')).toHaveAttribute('href', /\/staff\/bookings\/[0-9a-f-]{36}$/);
  }
});

test('the timeline reaches the last booking (up to two years ahead), not a fixed 180 days', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings`);
  const track = page.getByTestId('timeline-track');
  await expect(track).toBeVisible({ timeout: 60_000 });
  // The E2E booking is in 2031, more than two years away: the calendar goes the full two years.
  await expect(track).toHaveAttribute('data-days-forward', '730');
});

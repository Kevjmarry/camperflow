import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// One clock for the whole app: Operations reads "today" from the database (get_company_now,
// migration 063) like the Bookings page, so a frozen demo date applies everywhere.

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('Operations and Bookings use the same company clock as the database', async ({ page }) => {
  const db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: dbNow, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();

  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });

  const ops = await page.request.get('/api/staff/ops-snapshot');
  expect(ops.ok()).toBeTruthy();
  const opsToday = new Date((await ops.json()).timelineData.today as string).getTime();

  const bookings = await page.request.get('/api/staff/bookings-snapshot');
  expect(bookings.ok()).toBeTruthy();
  const bookingsNow = new Date((await bookings.json()).companyNow as string).getTime();

  const dbMs = new Date(dbNow as string).getTime();
  // Same clock: equal when frozen; within a few minutes of each other on the real clock.
  expect(Math.abs(opsToday - dbMs)).toBeLessThan(5 * 60_000);
  expect(Math.abs(bookingsNow - dbMs)).toBeLessThan(5 * 60_000);
});

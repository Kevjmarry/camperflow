import { test, expect } from '@playwright/test';

// Bookings page timeline: centred on the company's own "today" (the demo company's frozen date,
// same as Operations), vehicle names stay visible while scrolling, and an empty window says so.
// Read-only.

const LOCALE = 'en';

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

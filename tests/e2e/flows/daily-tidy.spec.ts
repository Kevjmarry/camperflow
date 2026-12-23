import { test, expect } from '@playwright/test';

// Settings audit fix 10 (2026-12-23): daily-screen tidy-up.
// Bookings list: the "Active only" / "Completed only" tick boxes could clash with the Status menu, so they
// are gone and "Active (upcoming + on rent)" is a Status choice. (The booking page's "Pickup & return" group
// is checked in locations.spec, the hold time on Requests in request-hold-time.spec, the new page tours in
// helper-tour.spec.) Read-only: nothing is changed.

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('bookings list: status is filtered in one place, with an "Active" choice', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings`);
  const status = page.getByTestId('bookings-status-filter');
  await expect(status).toBeVisible({ timeout: 60_000 });
  await expect(status.locator('option')).toHaveText(['All', 'Active (upcoming + on rent)', 'Pending', 'Confirmed', 'On rent', 'Completed', 'Cancelled']);
  await expect(page.getByLabel('Active only', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Completed only', { exact: true })).toHaveCount(0);

  await status.selectOption('active');
  await expect(status).toHaveValue('active');
  const clear = page.getByRole('button', { name: 'Clear filters' });
  await expect(clear).toBeVisible();
  await clear.click();
  await expect(status).toHaveValue('all');
  // Nothing sideways on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

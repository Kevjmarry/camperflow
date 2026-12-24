import { test, expect } from '@playwright/test';
import { DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { snowSeasonActive } from '../../../components/SeasonalSnow';

// Seasonal snow (Kevin 2026-12-23): 21 Dec 00:00 – 3 Jan 23:59:59 in Bratislava time, every year,
// checked in the browser. ?snow=on / ?snow=off force it for one page view; reduced motion wins.
// Never blocks clicks; not inside the booking widget. Read-only: nothing is saved.

const LOCALE = 'en';
// Bratislava is UTC+1 in winter: local midnight = 23:00 UTC the day before.
const bratislava = (y: number, m: number, d: number, hh: number, mm: number) => new Date(Date.UTC(y, m - 1, d, hh - 1, mm));

test('the dates, in Bratislava time, every year', () => {
  expect(snowSeasonActive(bratislava(2026, 12, 20, 23, 59))).toBe(false);
  expect(snowSeasonActive(bratislava(2026, 12, 21, 0, 0))).toBe(true);
  expect(snowSeasonActive(bratislava(2026, 12, 31, 12, 0))).toBe(true);
  expect(snowSeasonActive(bratislava(2027, 1, 1, 0, 0))).toBe(true);
  expect(snowSeasonActive(bratislava(2027, 1, 3, 23, 59))).toBe(true);
  expect(snowSeasonActive(bratislava(2027, 1, 4, 0, 0))).toBe(false);
  expect(snowSeasonActive(bratislava(2031, 12, 25, 18, 0))).toBe(true); // no hard-coded years
  expect(snowSeasonActive(bratislava(2027, 7, 1, 12, 0))).toBe(false);
  // 20 Dec 23:30 in Bratislava is already 21 Dec in Tokyo: Bratislava decides.
  expect(snowSeasonActive(new Date(Date.UTC(2026, 11, 20, 22, 30)))).toBe(false);
});

// The install banner would cover the bottom navigation on phones: dismissed, as in the other staff tests.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('?snow=on shows one fixed canvas behind the content that never blocks clicks (staff page)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations?snow=on`);
  const snow = page.getByTestId('seasonal-snow');
  await expect(snow).toHaveCount(1, { timeout: 30_000 });
  await expect(snow).toHaveAttribute('aria-hidden', 'true');
  await expect(snow).toHaveCSS('pointer-events', 'none');
  await expect(snow).toHaveCSS('position', 'fixed');
  await expect(snow).toHaveCSS('z-index', '-1');
  // Clicks still reach the page: a link in the navigation works.
  await page.getByRole('link', { name: 'Bookings' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/bookings`));
});

test('?snow=off creates nothing; reduced motion beats ?snow=on; the widget never snows', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations?snow=off`);
  await page.waitForLoadState('load');
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('seasonal-snow')).toHaveCount(0);

  // Speed (Kevin 2026-12-24): staff pages don't snow unless ?snow=on.
  await page.goto(`/${LOCALE}/staff/operations`);
  await page.waitForLoadState('load');
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('seasonal-snow')).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/${LOCALE}/staff/operations?snow=on`);
  await page.waitForLoadState('load');
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('seasonal-snow')).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?snow=on`);
  await page.waitForLoadState('load');
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('seasonal-snow')).toHaveCount(0);
});

test('guest side: the guest booking lookup page snows with ?snow=on', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/bookings?snow=on`);
  await expect(page.getByTestId('seasonal-snow')).toHaveCount(1, { timeout: 30_000 });
});

test('Christmas CF logo: tab icon and install banner icon with ?snow=on, normal with ?snow=off', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/bookings?snow=on`);
  const fav = page.locator('link[data-seasonal="favicon"]');
  await expect(fav).toHaveCount(1, { timeout: 30_000 });
  await expect(fav).toHaveAttribute('href', '/icons/christmas-favicon-48.png');
  // The icon files are served.
  for (const f of ['/icons/christmas-favicon-48.png', '/icons/christmas-192.png']) {
    const res = await page.request.get(f);
    expect(res.status(), f).toBe(200);
    expect(res.headers()['content-type']).toContain('image/png');
  }
  // The install banner shows only on some browsers (not once installed or dismissed): check it when it's there.
  const icon = page.getByTestId('install-banner-icon');
  if (await icon.count()) await expect(icon).toHaveAttribute('src', '/icons/christmas-192.png');

  await page.goto(`/${LOCALE}/guest/bookings?snow=off`);
  await page.waitForLoadState('load');
  await expect(page.locator('link[data-seasonal="favicon"]')).toHaveCount(0);
  if (await icon.count()) await expect(icon).toHaveAttribute('src', '/icons/icon-192.png');
});

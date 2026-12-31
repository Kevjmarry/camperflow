import { test, expect } from '@playwright/test';

// Kevin 2026-12-31: staff pages were different widths (My availability 900px vs Vehicles 1400px).
// Every staff page now uses the full 1400px, so cards line up from page to page.
const LOCALE = 'en';
const WIDENED = ['availability', 'reports', 'support', 'settings/notifications', 'settings/terms', 'settings/messages', 'team/new', 'setup', 'setup/call', 'help/analytics'];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('the once-narrow staff pages are as wide as Vehicles on a wide screen', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  const width = async (path: string) => {
    await page.goto(`/${LOCALE}/staff/${path}`, { timeout: 60_000 });
    const inner = page.locator('.page-container-inner').first();
    await expect(inner).toBeVisible({ timeout: 60_000 });
    return (await inner.boundingBox())?.width ?? 0;
  };
  const vehicles = await width('vehicles');
  expect(vehicles).toBeGreaterThan(1300);
  for (const path of WIDENED) {
    expect(Math.abs((await width(path)) - vehicles), path).toBeLessThan(4);
  }
});

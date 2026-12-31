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
  // A page this login may not open (role, plan) sends it on to Operations: that page is skipped.
  const width = async (path: string): Promise<number | null> => {
    await page.goto(`/${LOCALE}/staff/${path}`, { timeout: 60_000 }).catch((e: Error) => {
      if (!/interrupted by another navigation/.test(e.message)) throw e;
    });
    await page.waitForLoadState('load');
    if (!new URL(page.url()).pathname.endsWith(`/staff/${path}`)) return null;
    const inner = page.locator('.page-container-inner').first();
    await expect(inner).toBeVisible({ timeout: 60_000 });
    return (await inner.boundingBox())?.width ?? 0;
  };
  const vehicles = (await width('vehicles')) ?? 0;
  expect(vehicles).toBeGreaterThan(1300);
  let checked = 0;
  for (const path of WIDENED) {
    const w = await width(path);
    if (w === null) continue;
    checked++;
    expect(Math.abs(w - vehicles), path).toBeLessThan(4);
  }
  expect(checked).toBeGreaterThan(5);
});

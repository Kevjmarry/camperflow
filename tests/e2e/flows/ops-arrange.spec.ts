import { test, expect, type Page } from '@playwright/test';

// Kevin #1: Operations tiles can be put in any order ("Arrange tiles": ↑/↓ or drag). Getting
// started stays on top; the order survives a reload (this browser) and "Reset order" restores the
// default. Read-only for the database.

const LOCALE = 'en';
const y = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())?.y ?? Number.NaN;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('move "On rent now" to the top, keep it after a reload, then reset', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('#ops-section-on-rent')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('ops-arrange').click();
  await expect(page.getByTestId('ops-arrange-panel')).toBeVisible();

  const up = page.getByTestId('ops-arrange-up-ops-section-on-rent');
  for (let i = 0; i < 6 && await up.isEnabled(); i++) await up.click();
  await expect(up).toBeDisabled();
  await expect(page.locator('.ops-tiles')).toHaveAttribute('data-custom', 'true');
  expect(await y(page, '#ops-section-on-rent')).toBeLessThan(await y(page, '#ops-section-next-up'));
  expect(await y(page, '#ops-section-on-rent')).toBeLessThan(await y(page, '#ops-section-timeline'));

  // Getting started (when shown) stays above every tile.
  if (await page.getByTestId('setup-checklist').count()) {
    expect(await y(page, '[data-testid="setup-checklist"]')).toBeLessThan(await y(page, '#ops-section-on-rent'));
  }

  await page.reload();
  await expect(page.locator('#ops-section-on-rent')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.ops-tiles')).toHaveAttribute('data-custom', 'true');
  expect(await y(page, '#ops-section-on-rent')).toBeLessThan(await y(page, '#ops-section-next-up'));

  await page.getByTestId('ops-arrange').click();
  await page.getByTestId('ops-arrange-reset').click();
  await expect(page.locator('.ops-tiles')).toHaveAttribute('data-custom', 'false');
  expect(await y(page, '#ops-section-next-up')).toBeLessThan(await y(page, '#ops-section-on-rent'));
});

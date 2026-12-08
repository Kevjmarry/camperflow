import { test, expect } from '@playwright/test';

// Pricing layout (density audit): four tabs (Seasons / Prices / Extras & fees / Rules) that follow
// the address, and one price table with a row per vehicle. Read-only.

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('seasons tab first and by default; the prices tab has only the price table', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.getByTestId('pricing-tabs')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('pricing-tab-seasons')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[role="tab"]').first()).toHaveAttribute('data-testid', 'pricing-tab-seasons');
  await expect(page.getByTestId('season-form')).toBeVisible();
  await expect(page.locator('#vehicle-prices')).toHaveCount(0);

  await page.getByTestId('pricing-tab-prices').click();
  await expect(page).toHaveURL(/#prices$/);
  await expect(page.locator('#vehicle-prices')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('season-form')).toHaveCount(0);
  // The prices tab points to the Seasons tab (create one, or edit them).
  await expect(page.getByTestId('prices-seasons-hint')).toBeVisible();
  await page.getByTestId('prices-open-seasons').click();
  await expect(page.getByTestId('pricing-tab-seasons')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('season-form')).toBeVisible();
  await page.getByTestId('pricing-tab-prices').click();
  await expect(page.getByTestId('extras-catalog')).toHaveCount(0);
  await expect(page.getByTestId('add-fee')).toHaveCount(0);
  await expect(page.getByTestId('save-general')).toHaveCount(0);

  const table = page.getByTestId('vehicle-prices-table');
  if (await table.count()) {
    const rows = table.locator('tbody tr[data-testid^="vehicle-prices-"]');
    expect(await rows.count()).toBeGreaterThan(0);
    // Every row has the base price and minimum nights inputs, labelled for screen readers.
    const first = rows.first();
    await expect(first.locator('input[data-testid^="base-price-"]')).toHaveAttribute('aria-label', /:/);
    await expect(first.locator('input[data-testid^="base-min-"]')).toHaveCount(1);
  }
});

test('tabs switch the sections and follow the address', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.getByTestId('pricing-tabs')).toBeVisible({ timeout: 60_000 });

  await page.getByTestId('pricing-tab-extras').click();
  await expect(page.getByTestId('add-fee')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#vehicle-prices')).toHaveCount(0);
  await expect(page).toHaveURL(/#extras$/);

  await page.getByTestId('pricing-tab-rules').click();
  await expect(page.getByTestId('save-general')).toBeVisible();
  await expect(page.getByTestId('add-fee')).toHaveCount(0);
  await expect(page).toHaveURL(/#rules$/);

  // A deep link opens the right tab (old section links still work).
  await page.goto('about:blank');
  await page.goto(`/${LOCALE}/staff/pricing#pricing-general`);
  await expect(page.getByTestId('pricing-tab-rules')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await page.goto('about:blank');
  await page.goto(`/${LOCALE}/staff/pricing#extras-catalog`);
  await expect(page.getByTestId('pricing-tab-extras')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
});

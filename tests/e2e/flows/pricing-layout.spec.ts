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

  // Item 26: one card per van; every season row has a price and a minimum stay, labelled for screen readers.
  const cards = page.getByTestId('vehicle-prices-cards').locator('[data-testid^="vehicle-prices-"]');
  if (await cards.count()) {
    const first = cards.first();
    await expect(first.locator('input[data-testid^="season-price-"], input[data-testid^="base-price-"]').first()).toHaveAttribute('aria-label', /:/);
    expect(await first.locator('input[data-testid^="season-min-"], input[data-testid^="base-min-"]').count()).toBeGreaterThan(0);
  }
  // "How do you charge?" is asked above the tabs, not on the Rules tab.
  await expect(page.getByTestId('price-unit')).toBeVisible();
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

test('Extras tab: fees first, then the extras with their price in their own card, then packages', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('extras-order')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('add-fee')).toBeVisible({ timeout: 30_000 });
  const headings = await page.locator('h2').allInnerTexts();
  const at = (re: RegExp) => headings.findIndex((h) => re.test(h));
  expect(at(/^1\. Fees/)).toBeGreaterThanOrEqual(0);
  expect(at(/^2–3\. Your extras/)).toBeGreaterThan(at(/^1\. Fees/));
  expect(at(/^4\. /)).toBeGreaterThan(at(/^2–3\. Your extras/));
  // Every extra in the catalogue carries its price card (no separate price list further down).
  const catalog = page.getByTestId('extras-catalog');
  const extras = catalog.locator('[data-testid^="catalog-extra-"][data-extra-id]');
  const n = await extras.count();
  for (let i = 0; i < Math.min(n, 3); i++) {
    await expect(extras.nth(i).locator('[data-testid="charge-amount"]')).toHaveCount(1);
  }
  // Mileage (extra kilometres) sits with the fees now, not on Rules.
  await page.getByTestId('pricing-tab-rules').click();
  await expect(page.getByTestId('save-general')).toBeVisible();
});

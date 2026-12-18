import { test, expect } from '@playwright/test';
import { demoStaffClient } from '../fixtures/demo-guard';

// One place for documents (Kevin 2026-12-14): T&Cs and contracts are uploaded only in
// Terms & contracts → Your documents. Old links to the Company page's Documents tab go there, the
// "Found in your documents" boxes link there, and the Terms page has no second upload form.
// Read-only: nothing is uploaded or changed. Demo companies only.

const LOCALE = 'en';

test.beforeAll(async () => {
  await demoStaffClient(); // aborts unless the user is in a demo company
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the Company page has no Documents tab; old Documents links open Terms & contracts → Your documents', async ({ page }) => {
  for (const old of ['#tab-documents', '#import']) { // each opened from another page, so the Company page loads afresh
    await page.goto(`/${LOCALE}/staff/company${old}`);
    await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/settings/terms#documents$`), { timeout: 60_000 });
    await expect(page.getByTestId('terms-documents').getByTestId('your-docs')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  }
  await expect(page.getByTestId('terms-file')).toHaveCount(0);
  // Nothing sticks out sideways on the phone.
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
  await page.goto(`/${LOCALE}/staff/company`);
  await expect(page.getByTestId('company-tab-company')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('company-tab-documents')).toHaveCount(0);
});

test('"Found in your documents" on Pricing links to the one documents place', async ({ page }) => {
  // The link Your documents uses (#found-extras) opens the Extras tab, not the first tab.
  await page.goto(`/${LOCALE}/staff/pricing#found-extras`);
  const found = page.getByTestId('found-extras');
  await expect(found).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId('pricing-tab-extras')).toHaveAttribute('aria-selected', 'true');
  await expect(found.getByTestId('found-extras-docs-place')).toHaveAttribute('href', `/${LOCALE}/staff/settings/terms#documents`);
});

test('#found-prices opens the Prices tab with its "Found in your documents" box', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#found-prices`);
  await expect(page.getByTestId('found-prices')).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId('pricing-tab-prices')).toHaveAttribute('aria-selected', 'true');
});

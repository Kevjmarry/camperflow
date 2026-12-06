import { test, expect } from '@playwright/test';

// Onboarding polish: Guest content in tabs, plain-language hints, a tab link from the address,
// and plain wording in the Company page reminders. Read-only: nothing is saved.
// Alpine demo companies only (the signed-in demo manager).

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('Guest content opens on contacts; each tab shows only its own sections', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content`);
  const tabs = page.getByTestId('guest-content-tabs');
  await expect(tabs).toBeVisible({ timeout: 60_000 });
  await expect(tabs.getByRole('tab')).toHaveCount(5);
  await expect(page.locator('#contact_phone')).toBeVisible();
  await expect(page.getByTestId('guest-content-tab-contacts')).toHaveAttribute('aria-selected', 'true');

  await page.getByTestId('guest-content-tab-guide').click();
  await expect(page.locator('#guide')).toBeVisible();
  await expect(page.locator('#contact_phone')).toBeHidden();

  await page.getByTestId('guest-content-tab-trip').click();
  const bring = page.getByTestId('guest-content-bring-items');
  await page.locator('details', { has: bring }).locator('summary').click();
  await expect(bring).toBeVisible();

  await page.getByTestId('guest-content-tab-languages').click();
  await expect(page.locator('#languages')).toBeVisible();
  await expect(page.locator('button[type="submit"]')).toBeVisible();
});

test('a link with #features opens the Guest features tab; it has no main Save button', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#features`);
  await expect(page.getByTestId('guest-content-trip-photos')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guest-content-tab-features')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#contact_phone')).toBeHidden();
  await expect(page.locator('button[type="submit"]')).toHaveCount(0);
});

test('hints are plain sentences with an example, not "Lines ending : = …" rules', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#guide`);
  await expect(page.locator('#guide')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/= (headings|accordion title|group title|Navigate card)/)).toHaveCount(0);
  await page.getByTestId('guest-content-tab-trip').click();
  await expect(page.getByText(/= (headings|accordion title|group title|Navigate card)/)).toHaveCount(0);
});

test('Company reminders use plain wording with an example', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#reminders`);
  await expect(page.locator('#reminders')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Choose which to-dos staff see on the Operations screen, and when.')).toBeVisible();
  await expect(page.getByText('100% upfront cutoff')).toHaveCount(0);
  await expect(page.getByText(/split payments/i)).toHaveCount(0);
});

// Document reading without an AI key on the server: the API answers 503 not_configured. The
// browser fakes that answer here, so nothing is read or saved.
test('document import and check say "not switched on yet" when reading is not set up', async ({ page }) => {
  const notConfigured = { status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'not_configured' }) };
  await page.route('**/api/staff/onboarding/extract', (r) => r.fulfill(notConfigured));
  await page.route('**/api/staff/onboarding/check', (r) => r.fulfill(notConfigured));

  await page.goto(`/${LOCALE}/staff/company#import`);
  const imp = page.getByTestId('doc-import');
  await expect(imp).toHaveAttribute('open', '', { timeout: 60_000 });
  await imp.getByTestId('doc-import-files').setInputFiles({ name: 'terms.txt', mimeType: 'text/plain', buffer: Buffer.from('E2E terms.') });
  await imp.getByTestId('doc-import-run').click();
  await expect(imp.getByTestId('doc-import-msg')).toContainText('switched on yet', { timeout: 20_000 });

  const check = page.getByTestId('doc-check');
  await check.locator('summary').click();
  await check.getByTestId('doc-check-run').click();
  await expect(check.getByTestId('doc-check-msg')).toContainText('switched on yet', { timeout: 20_000 });
});

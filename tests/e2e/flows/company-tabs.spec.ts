import { test, expect } from '@playwright/test';

// Company settings tabs (settings audit fix 4, 2026-12-23): "Reminders & messages" split into
// "Payments" (guest payments + balance timing) and "Instant booking"; the e-mail sender moved to
// the top of Guest messages. Read-only: nothing is saved.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} };

test('Payments and Instant booking are their own tabs; the old Reminders tab is gone', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/company`);
  await expect(page.getByTestId('company-tab-payments')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('company-tab-payments')).toHaveText(/Payments/);
  await expect(page.getByTestId('company-tab-instant')).toHaveText(/Instant booking/);
  await expect(page.getByTestId('company-tab-reminders')).toHaveCount(0);

  await page.getByTestId('company-tab-payments').click();
  await expect(page).toHaveURL(/#tab-payments$/);
  await expect(page.locator('#reminders')).toBeVisible();
  await expect(page.getByTestId('instant-booking')).toBeHidden();

  await page.getByTestId('company-tab-instant').click();
  await expect(page).toHaveURL(/#tab-instant$/);
  await expect(page.locator('#reminders')).toBeHidden();
  await expect(page.getByTestId('email-sender')).toHaveCount(0);
});

test('old and section links open the right tab', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/company#tab-reminders`);
  await expect(page.getByTestId('company-tab-payments')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });

  await page.goto(`/${LOCALE}/staff/company#instant-booking`);
  await expect(page.getByTestId('company-tab-instant')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });

  await page.goto(`/${LOCALE}/staff/company#reminders`);
  await expect(page.getByTestId('company-tab-payments')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
});

test('the e-mail sender sits at the top of Guest messages', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/settings/messages`);
  await expect(page.getByTestId('email-sender')).toBeVisible({ timeout: 60_000 });
});

test('an unsaved change on Payments marks that tab', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/company#tab-payments`);
  await expect(page.getByTestId('company-form-fields')).not.toHaveAttribute('disabled', { timeout: 60_000 });
  const box = page.locator('#reminders input[type="checkbox"]').first();
  await expect(box).toBeVisible();
  test.skip(await box.isDisabled(), 'the e2e login cannot edit company settings');
  await expect(page.getByTestId('company-tab-dirty-payments')).toHaveCount(0);
  await box.click();
  await expect(page.getByTestId('company-tab-dirty-payments')).toBeVisible();
  await expect(page.getByTestId('company-tab-dirty-instant')).toHaveCount(0);
  // Undo: back to the saved value, nothing left to save.
  await box.click();
  await expect(page.getByTestId('company-save-bar')).toHaveAttribute('data-dirty', 'false');
});

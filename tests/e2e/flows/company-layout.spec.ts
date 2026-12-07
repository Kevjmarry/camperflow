import { test, expect } from '@playwright/test';

// Company page layout (density audit): the WhatsApp message templates fold behind "Edit message",
// the rarer balance-reminder settings behind "More options". Opening them changes nothing.
// Read-only (nothing is saved).

const LOCALE = 'en';

test('reminder message templates and extra balance settings fold away until asked for', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#reminders`);
  await expect(page.getByTestId('company-tab-reminders')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('company-form-fields')).not.toHaveAttribute('disabled', { timeout: 60_000 });

  for (const [btn, field] of [['reminder-edit-pre-arrival', '#pre_arrival_template'], ['reminder-edit-return-prep', '#return_prep_template']]) {
    await expect(page.locator(field)).toHaveCount(0);
    await page.getByTestId(btn).click();
    await expect(page.locator(field)).toBeVisible();
    await expect(page.getByTestId(btn)).toHaveAttribute('aria-expanded', 'true');
  }

  // Balance reminders: only when switched on for the demo company.
  const more = page.getByTestId('reminder-balance-more');
  if (await more.count()) {
    await expect(page.locator('#final_payment_due_days')).toBeVisible();
    await expect(page.locator('#final_payment_urgent_days')).toHaveCount(0);
    await more.click();
    await expect(page.locator('#final_payment_urgent_days')).toBeVisible();
    await expect(page.locator('#custom_payment_reminder_days')).toBeVisible();
  }

  // Unfolding is not an edit.
  const bar = page.getByTestId('company-save-bar');
  if (await bar.count()) await expect(bar).toHaveAttribute('data-dirty', 'false');
});

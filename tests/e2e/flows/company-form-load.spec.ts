import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Company page: the settings fields stay locked until the saved values have loaded, so nothing
// typed early is overwritten when they arrive (bug audit, slow-load gap). Read-only: nothing saved.

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('settings fields are locked while the saved values load, then show them', async ({ page }) => {
  const db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data } = await db.from('company_settings').select('pickup_time').eq('id', DEMO_COMPANY_ID).single();
  const saved = ((data?.pickup_time as string | null) ?? '').slice(0, 5);

  // Hold back the settings request a few seconds, as on a slow connection.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route(/\/rest\/v1\/company_settings\?.*pickup_time/, async (route) => {
    await held;
    await route.continue();
  });

  await page.goto(`/${LOCALE}/staff/company#pickup-return`);
  const fields = page.getByTestId('company-form-fields');
  await expect(fields).toBeAttached({ timeout: 60_000 });
  await expect(fields).toHaveAttribute('disabled', ''); // a <fieldset> itself never counts as disabled for toBeDisabled
  await expect(page.locator('#pickup_time')).toBeDisabled();

  release();
  await expect(page.getByTestId('pickup-return')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(fields).not.toHaveAttribute('disabled');
  await expect(page.locator('#pickup_time')).toBeEnabled();
  if (saved) await expect(page.locator('#pickup_time')).toHaveValue(new RegExp(`^${saved}`));
});

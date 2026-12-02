import { test as setup, expect } from '@playwright/test';
import { demoStaffClient, requireEnv, STAFF_SESSION_FILE } from './demo-guard';

// Staff session setup: logs in through the real login form and saves the session.
// Before touching the browser it verifies (via demo-guard) that the e2e user belongs
// to the demo company — the run aborts for any other company.

setup('authenticate as demo-company staff', async ({ page }) => {
  await demoStaffClient(); // throws unless the user is in the demo company

  await page.goto('/en/staff/login');
  await page.locator('#email').fill(requireEnv('E2E_STAFF_EMAIL'));
  await page.locator('#password').fill(requireEnv('E2E_STAFF_PASSWORD'));
  await page.locator('form button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/staff\/login/, { timeout: 60_000 });

  await page.context().storageState({ path: STAFF_SESSION_FILE });
});

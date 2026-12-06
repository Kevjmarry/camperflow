import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// "Check my documents against my settings" on the Company page. On preview the server reads the
// documents with the pattern reader instead of OpenAI (same quoting and comparison rules).
// Alpine demo companies only; the one setting it changes is put back afterwards.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let original: { driver_min_licence_years: number | null; pickup_time: string | null } | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings').select('driver_min_licence_years, pickup_time').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as typeof original;
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update({ driver_min_licence_years: original.driver_min_licence_years }).eq('id', DEMO_COMPANY_ID);
});

async function openCheck(page: import('@playwright/test').Page) {
  await page.goto(`/${LOCALE}/staff/company#check`); // opens the "From your documents" tab
  const box = page.getByTestId('doc-check');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await box.locator('summary').click();
  return box;
}

test('a file that contradicts a setting is flagged with its sentence, and "Use" takes its value', async ({ page }) => {
  const box = await openCheck(page);
  const pickup = original?.pickup_time ? original.pickup_time.slice(0, 5) : null;
  const lines = ['E2E terms.', 'The driver must have held a licence for at least 41 years.'];
  if (pickup) lines.push(`Pickup is from ${pickup} on the first day.`);
  await box.getByTestId('doc-check-files').setInputFiles({ name: 'terms-check.txt', mimeType: 'text/plain', buffer: Buffer.from(lines.join('\n')) });
  await box.getByTestId('doc-check-run').click();
  await expect(box.getByTestId('doc-check-results')).toBeVisible({ timeout: 60_000 });
  await expect(box.getByTestId('doc-check-sources')).toContainText('terms-check.txt');

  const row = box.getByTestId('doc-check-row-driver_min_licence_years');
  await expect(row).toHaveAttribute('data-status', /^(mismatch|not_set)$/);
  await expect(row).toContainText('licence for at least 41 years');
  // The same pickup time as the setting counts as a match.
  // (Unless a published document gives a different time: then it is flagged as a disagreement.)
  if (pickup) {
    const disagree = box.getByTestId('doc-check-disagree-pickup_time');
    if (!(await disagree.isVisible())) {
      await box.getByTestId('doc-check-matches').locator('summary').click();
      await expect(box.getByTestId('doc-check-match-pickup_time')).toBeVisible();
    }
  }

  await row.getByTestId('doc-check-use-driver_min_licence_years-upload').click();
  await expect(box.getByTestId('doc-check-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect.poll(async () => (await db.from('company_settings').select('driver_min_licence_years').eq('id', DEMO_COMPANY_ID).single()).data!.driver_min_licence_years)
    .toBe(41);
});

test('with no files it checks the published documents, or says there are none', async ({ page }) => {
  const box = await openCheck(page);
  await box.getByTestId('doc-check-run').click();
  await expect(box.getByTestId('doc-check-results').or(box.getByTestId('doc-check-msg'))).toBeVisible({ timeout: 60_000 });
  if (await box.getByTestId('doc-check-msg').isVisible()) {
    await expect(box.getByTestId('doc-check-msg')).toContainText('No published T&Cs or contract');
  } else {
    await expect(box.getByTestId('doc-check-sources')).toContainText('Checked:');
  }
});

test('signed-out callers are refused', async ({ playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.post('/api/staff/onboarding/check', { multipart: { note: 'x' } })).status()).toBe(401);
  await ctx.dispose();
});

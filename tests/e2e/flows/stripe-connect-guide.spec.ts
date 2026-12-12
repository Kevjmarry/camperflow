import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Company → Payments → Card payments: the "Before you start" guide next to "Connect Stripe"
// (what Stripe asks for, how long it takes, what happens next, where to get help).
// Nothing is saved and nothing is sent to Stripe; the demo settings are put back exactly.

const LOCALE = 'en';
let db: SupabaseClient;
let original: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select('payments_enabled, payment_iban, payment_card_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', payment_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('the Stripe guide lists what to have ready, fits the screen and folds away', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#payments`);
  const s = page.getByTestId('payment-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });

  // Card off: no guide.
  await expect(s.getByTestId('pay-connect-guide')).toHaveCount(0);

  await s.getByTestId('pay-card-enabled').check();
  await expect(s.getByTestId('pay-connect')).toHaveAttribute('data-status', /none|pending/);
  const status = await s.getByTestId('pay-connect').getAttribute('data-status');
  if (status === 'none') {
    const guide = s.getByTestId('pay-connect-guide');
    await expect(guide).toBeVisible();
    await expect(guide).toHaveAttribute('open', '');
    await expect(guide).toContainText('No Stripe account yet?');
    await expect(s.getByTestId('pay-connect-guide-items').locator('li')).toHaveCount(6);
    await expect(guide).toContainText('IBAN');
    // Folds away and opens again.
    await guide.locator('summary').click();
    await expect(s.getByTestId('pay-connect-guide-items')).toBeHidden();
    await guide.locator('summary').click();
    await expect(s.getByTestId('pay-connect-guide-items')).toBeVisible();
  } else {
    await expect(s.getByTestId('pay-connect-pending-help')).toBeVisible();
  }
  await expect(s.getByTestId('pay-connect-stuck').getByRole('link')).toHaveAttribute('href', 'mailto:info@camperflow.io');
  await expect(s.getByTestId('pay-connect-start')).toBeVisible();

  // Nothing sticks out sideways on the phone.
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
  await test.info().attach(`stripe guide (${test.info().project.name})`, { body: await s.getByTestId('pay-connect-help').screenshot(), contentType: 'image/png' });

  // Not saved.
  await s.getByTestId('pay-card-enabled').uncheck();
  await expect(s.getByTestId('pay-connect-help')).toHaveCount(0);
  const v = await db.from('company_settings').select('payment_card_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(v.data!.payment_card_enabled).toBe(false);
});

import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// "Deposit returned within N (working) days" sits next to the deposit in Company → Payments
// when guest payments are on. Guest content then shows it read-only with a link there, and
// Pricing → Deposit and kilometres repeats it. Demo companies only; settings are put back.

const LOCALE = 'en';
const IBAN = 'SK3112000000198742637541';
const SETTINGS = 'payments_enabled, payment_iban, payment_bic, payment_account_name, payment_first_kind, payment_first_value, payment_first_due_days, payment_default_method, payment_own_invoice, deposit_method, deposit_amount, deposit_return_days, deposit_return_working_days';

let db: SupabaseClient;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: IBAN, payment_bic: 'TATRSKBX', payment_account_name: 'Alpine Demo',
    payment_first_kind: 'percent', payment_first_value: 50, payment_first_due_days: 3, payment_default_method: 'transfer',
    payment_own_invoice: false, deposit_method: 'handover', deposit_amount: 1000,
    deposit_return_days: 7, deposit_return_working_days: true,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('Company → Payments: return days sit under the deposit and save with the page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#payments`);
  const s = page.getByTestId('payment-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const days = s.getByTestId('pay-deposit-return-days');
  await expect(days).toHaveValue('7');
  await expect(s.getByTestId('pay-deposit-return-working')).toBeChecked();

  // Next to the deposit amount: below it on a phone, beside it (same row or below) on a wide screen.
  // Both boxes in one read: the page may still be scrolling to #payments between two separate reads.
  const { amountBox, daysBox } = await s.evaluate((root) => {
    const r = (id: string) => {
      const b = root.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
      return { x: b.x, y: b.y };
    };
    return { amountBox: r('pay-deposit-amount'), daysBox: r('pay-deposit-return-days') };
  });
  expect(daysBox.y > amountBox.y || (Math.abs(daysBox.y - amountBox.y) < 2 && daysBox.x > amountBox.x)).toBe(true);

  await days.fill('5');
  await s.getByTestId('pay-deposit-return-working').uncheck();
  await days.press('Enter');
  await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
  const { data } = await db.from('company_settings').select('deposit_return_days, deposit_return_working_days').eq('id', DEMO_COMPANY_ID).single();
  expect(data?.deposit_return_days).toBe(5);
  expect(data?.deposit_return_working_days).toBe(false);

  // Out of range is refused.
  await days.fill('120');
  await days.press('Enter');
  await expect(s.getByTestId('pay-msg')).toHaveText(/0–90/, { timeout: 15_000 });

  // No deposit: the field goes away.
  await s.getByTestId('pay-deposit-method').selectOption('none');
  await expect(s.getByTestId('pay-deposit-return')).toHaveCount(0);
});

test('Guest content shows it read-only with a link to Payments', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#trip`);
  const ro = page.getByTestId('deposit-return-in-payments');
  await expect(ro).toHaveCount(1, { timeout: 60_000 });
  if (!(await ro.isVisible())) await page.locator('details', { has: ro }).locator('summary').first().click();
  await expect(ro).toContainText('5 days');
  await expect(page.getByTestId('deposit-return-days')).toHaveCount(0);
  await expect(page.getByTestId('deposit-return-payments-link')).toHaveAttribute('href', `/${LOCALE}/staff/company#deposit-settings`);
});

test('Pricing → Deposit and kilometres repeats it', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('deposit-km-deposit')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('deposit-km-return')).toHaveText('Returned within 5 days.');
});

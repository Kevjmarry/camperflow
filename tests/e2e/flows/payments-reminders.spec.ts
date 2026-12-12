import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Guest payments and the Reminders section (migration 163):
//  * a balance / pay-in-full payment request marks the booking's balance invoice as sent, so the
//    Operations reminder, the balance_due push and the booking task don't ask for it again;
//    cancelling it brings the reminder back;
//  * Company → Reminders keeps the balance days visible while payments are on (payments use
//    them), and the Payments note follows them live.
// Demo companies only: the test booking is deleted and the settings are put back exactly.

const LOCALE = 'en';
const SETTINGS = 'payments_enabled, payment_iban, payment_default_method, final_payment_reminders_enabled, final_payment_due_days';

let db: SupabaseClient;
let tb: TestBooking;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  tb = await createTestBooking(db);
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', payment_default_method: 'transfer',
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

const sent = async () => (await db.from('bookings').select('balance_invoice_sent').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single()).data?.balance_invoice_sent ?? null;
const create = async (kind: string, amount: number) => {
  const { data, error } = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: kind, p_amount: amount, p_due_date: null, p_method: null, p_note: null });
  expect(error).toBeNull();
  return (data as { id: string }).id;
};
const cancel = async (id: string) => {
  const { error } = await db.rpc('update_payment', { p_payment_id: id, p_action: 'cancel', p_amount: null, p_due_date: null, p_method: null, p_path: null });
  expect(error).toBeNull();
};

test('a balance payment request marks the balance invoice as sent; cancelling it brings the reminder back', async () => {
  expect(await sent()).not.toBe(true);

  const first = await create('first', 300);
  expect(await sent()).not.toBe(true); // the first payment is not the balance

  const balance = await create('balance', 700);
  expect(await sent()).toBe(true);

  // Two balance-type requests: cancelling one keeps "sent".
  const full = await create('full', 700);
  await cancel(full);
  expect(await sent()).toBe(true);

  await cancel(balance);
  expect(await sent()).toBe(false);

  await cancel(first);
  expect(await sent()).toBe(false);
});

test('Company → Reminders: balance days stay visible while payments are on and the Payments note follows them', async ({ page }) => {
  expect((await db.from('company_settings').update({ final_payment_reminders_enabled: false, final_payment_due_days: 30 }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#payments`);
  await expect(page.getByTestId('company-tab-reminders')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  const s = page.getByTestId('payment-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('company-form-fields')).not.toHaveAttribute('disabled', { timeout: 60_000 });

  // Reminder off, payments on: the days are still there, with a note why.
  const days = page.getByTestId('reminder-balance-days');
  await expect(days).toBeVisible();
  await expect(page.getByTestId('reminder-balance-payments-note')).toBeVisible();
  await expect(s.getByTestId('pay-balance-note')).toContainText('30 days');

  // Editing the days updates the Payments note straight away (before saving).
  await page.locator('#final_payment_due_days').fill('21');
  await expect(s.getByTestId('pay-balance-note')).toContainText('21 days');

  // The "Change in Reminders" link lands on a visible field.
  await s.getByTestId('pay-balance-note').getByRole('link').click();
  await expect(page.locator('#final_payment_due_days')).toBeInViewport({ timeout: 10_000 });

  // Payments off (not saved): the days fold away with the reminder, as before.
  await s.getByTestId('pay-enabled').uncheck();
  await expect(days).toHaveCount(0);
  await expect(page.getByTestId('reminder-balance-payments-note')).toHaveCount(0);

  // Nothing above was saved.
  const v = await db.from('company_settings').select('final_payment_due_days, payments_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(v.data).toMatchObject({ final_payment_due_days: 30, payments_enabled: true });
});

import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// "Late bookings pay in full" (Company page → Reminders, company_settings.final_payment_urgent_days,
// bug audit B4). A booking made this many days or fewer before pickup has no balance to invoice:
// no "final payment" reminder on Operations or the booking page, a hint with a "100% upfront"
// button on the booking page, and a note in the widget request form.
// Demo companies only: the settings this spec changes are put back afterwards and its throwaway
// bookings are deleted. No request is sent, so no email goes out.

const LOCALE = 'en';
const RULE_DAYS = 10;
const DAY = 86_400_000;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
const made: TestBooking[] = [];
let original: Record<string, unknown> | null = null;

async function setRule(days: number | null) {
  const { error } = await db.from('company_settings').update({ final_payment_urgent_days: days }).eq('id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
}

async function splitBooking(pickupInDays?: number): Promise<TestBooking> {
  const dates = pickupInDays == null ? undefined
    : { pickupAt: new Date(Date.now() + pickupInDays * DAY), returnAt: new Date(Date.now() + (pickupInDays + 3) * DAY) };
  const tb = await createTestBooking(db, dates);
  made.push(tb);
  const { data: row } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).single();
  const { error } = await db.from('bookings')
    .update({ payment_type: 'split', staff_metadata: { ...(row?.staff_metadata ?? {}), payment_plan: 'split' }, balance_invoice_reminder_enabled: true })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
  return tb;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings')
    .select('final_payment_urgent_days, final_payment_reminders_enabled, widget_public_enabled, booking_requests_enabled, payment_auto_balance')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data;
  const on = await db.from('company_settings')
    // Automatic balance requests off: staff send the final payment, so the booking keeps its reminder (balance-auto.spec covers the other case).
    .update({ final_payment_urgent_days: RULE_DAYS, final_payment_reminders_enabled: true, widget_public_enabled: true, booking_requests_enabled: true, payment_auto_balance: false })
    .eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  for (const tb of made) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('a late booking: hint, no final-payment reminder, one click to 100% upfront', async ({ page }) => {
  const tb = await splitBooking(5);
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await page.getByTestId('booking-more-toggle').click({ timeout: 60_000 }); // reminders are folded (density audit)
  const hint = page.getByTestId('pay-in-full-hint');
  await expect(hint).toBeVisible({ timeout: 60_000 });
  await expect(hint).toContainText(/Booked \d+ days before pickup/);
  await expect(page.getByText('Remind me about final payment')).toHaveCount(0);

  await page.getByTestId('pay-in-full-set').click();
  await expect(page.locator('#reminders select').first()).toHaveValue('full');
  await expect(page.getByTestId('pay-in-full-set')).toHaveCount(0);
});

test('a booking made well ahead keeps the final-payment reminder and gets no hint', async ({ page }) => {
  const tb = await splitBooking(); // far-future pickup
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await page.getByTestId('booking-more-toggle').click({ timeout: 60_000 });
  // The reminders load after the fold opens (slow on the WebKit runner).
  await expect(page.getByText('Remind me about final payment')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('pay-in-full-hint')).toHaveCount(0);
});

test('Operations leaves late bookings out of the final-payment reminders', async ({ page }) => {
  const tb = await splitBooking(5);
  // Only the final-payment rows: the same booking may also have a pre-arrival reminder.
  const balanceRows = page.locator('#ops-section-reminders .ops-reminder-row[data-type="balance_invoice"]');

  await setRule(null); // rule off: the booking is due a balance reminder
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('#ops-section-reminders')).toBeAttached({ timeout: 60_000 });
  const shownWithoutRule = await balanceRows.and(page.locator(`[data-booking="${tb.bookingNumber}"]`)).count();
  // The demo company's Operations "today" can be frozen (DEMO_FROZEN_DATE); then this booking isn't due yet.
  test.skip(shownWithoutRule === 0, 'booking not in the reminder window on this preview (frozen demo date)');

  await setRule(RULE_DAYS);
  await page.reload();
  await expect(page.locator('#ops-section-reminders')).toBeAttached({ timeout: 60_000 });
  await expect(balanceRows.and(page.locator(`[data-booking="${tb.bookingNumber}"]`))).toHaveCount(0);
});

test('the widget request form says the full price is due for close dates only', async ({ page }) => {
  await setRule(RULE_DAYS);
  const ymd = (ms: number) => new Date(ms).toLocaleDateString('en-CA');
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible();

  await page.locator('#wf-pickup').fill(ymd(Date.now() + 3 * DAY));
  await page.locator('#wf-return').fill(ymd(Date.now() + 6 * DAY));
  await expect(page.getByTestId('wf-pay-in-full')).toBeVisible();

  await page.locator('#wf-pickup').fill(ymd(Date.now() + 120 * DAY));
  await page.locator('#wf-return').fill(ymd(Date.now() + 124 * DAY));
  await expect(page.getByTestId('wf-pay-in-full')).toHaveCount(0);
});

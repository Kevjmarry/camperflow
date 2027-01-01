import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openPaymentMore } from '../fixtures/booking-page';

// "Show payment QR" (Kevin 2026-12-23, no cash at pickup): an open bank-transfer deposit shows a
// "Show payment QR" button on the handover checklist (next to "Deposit collected") and on the
// booking's payment request; it opens a full-screen QR with the amount, IBAN and the same reference
// as the e-mail ("booking number + pro forma number"). Paid or cash requests show no button.
// Writes only a test booking of the demo company and puts the payment settings back afterwards.

const LOCALE = 'en';
const IBAN = 'SK3112000000198742637541'; // a valid example IBAN (mod-97)
const SETTINGS = 'payments_enabled, payment_iban, payment_bic, payment_account_name, deposit_method, deposit_amount, before_arrival_info, guest_content_i18n';

let db: SupabaseClient;
let tb: TestBooking | null = null;
let original: Record<string, unknown> | null = null;
let depositNumber = '';
let bookingNumber = '';
let token = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  // The guest pickup page's default "Before you arrive" list shows only without the company's own text.
  const i18n = { ...((original.guest_content_i18n as Record<string, Record<string, unknown>>) ?? {}) };
  for (const k of Object.keys(i18n)) i18n[k] = { ...i18n[k], before_arrival_info: null };
  expect((await db.from('company_settings').update({
    before_arrival_info: null, guest_content_i18n: i18n,
    payments_enabled: true, payment_iban: IBAN, payment_bic: 'TATRSKBX', payment_account_name: 'Alpine Demo QR',
    deposit_method: 'transfer', deposit_amount: 1000,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  tb = await createTestBooking(db); // far-future, confirmed, with handover + return checklists
  const b = await db.from('bookings').select('booking_number, guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  bookingNumber = b.data!.booking_number as string;
  token = b.data!.guest_access_token as string;
  const dep = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'deposit', p_amount: 1000, p_due_date: null, p_method: 'transfer', p_note: null });
  expect(dep.error).toBeNull();
  const row = await db.from('booking_payments').select('number').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('kind', 'deposit').single();
  depositNumber = row.data!.number as string;
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

async function checkDialog(page: import('@playwright/test').Page) {
  const dialog = page.getByTestId('payment-qr-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('payment-qr-image')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('payment-qr-amount')).toContainText('1,000');
  await expect(page.getByTestId('payment-qr-iban')).toContainText('SK31 1200 0000 1987 4263 7541');
  await expect(page.getByTestId('payment-qr-reference')).toContainText(`${bookingNumber} ${depositNumber}`);
  // Full screen: it covers the viewport.
  const box = await dialog.boundingBox();
  const vp = page.viewportSize()!;
  expect(box!.width).toBeGreaterThanOrEqual(vp.width - 1);
  expect(box!.height).toBeGreaterThanOrEqual(vp.height - 1);
  await test.info().attach(`payment QR (${test.info().project.name})`, { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

test('handover checklist: "Show payment QR" next to the deposit opens the full-screen QR', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.handoverId}`);
  await expect(page.getByText('Paperwork', { exact: true })).toBeVisible({ timeout: 60_000 });
  const button = page.getByTestId(`payment-qr-${depositNumber}`);
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.click();
  await checkDialog(page);
  // Clicking the button doesn't tick "Deposit collected" (it sits outside the tick box).
  const dc = await db.from('checklist_instances').select('office_deposit_collected').eq('id', tb!.handoverId).single();
  expect(dc.data?.office_deposit_collected ?? false).toBe(false);
});

test('booking page: the open transfer request has the button; once paid it is gone', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  const row = page.locator(`[data-testid="payment-row"][data-number="${depositNumber}"]`);
  await expect(row).toBeVisible({ timeout: 60_000 });
  await openPaymentMore(row); // Usability PR 4: the QR button is in the row's More
  await row.getByTestId(`payment-qr-${depositNumber}`).click();
  await page.getByTestId('payment-qr-close').click();
  await expect(page.getByTestId('payment-qr-dialog')).toHaveCount(0);

  // Paid in full: no QR any more.
  const pay = await db.from('booking_payments').select('id').eq('booking_id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('kind', 'deposit').single();
  const paid = await db.rpc('update_payment', { p_payment_id: pay.data!.id, p_action: 'received', p_amount: 1000 });
  expect(paid.error).toBeNull();
  await page.reload();
  await expect(row).toHaveAttribute('data-status', 'paid', { timeout: 60_000 });
  await expect(row.getByTestId(`payment-qr-${depositNumber}`)).toHaveCount(0);
});

test('guest pickup page: the default deposit line follows the deposit method (no "cash")', async ({ page }) => {
  test.setTimeout(120_000);
  const q = `code=${encodeURIComponent(bookingNumber)}&token=${token}`;
  await page.goto(`/${LOCALE}/guest/pickup?${q}`);
  await expect(page.getByText('Before you arrive', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/scanning the payment QR code/)).toBeVisible();
  await expect(page.getByText(/must be paid in cash/)).toHaveCount(0);
  // Deposit at handover: the at-pickup line instead.
  expect((await db.from('company_settings').update({ deposit_method: 'handover' }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(page.getByText('The deposit is paid at pickup.', { exact: true })).toBeVisible({ timeout: 60_000 });
  // No deposit (no method and no amount): no line. A company amount with the method left at "none" still says "at pickup" (deposit-one-place.spec).
  expect((await db.from('company_settings').update({ deposit_method: 'none', deposit_amount: null }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(page.getByText('Before you arrive', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/The deposit is paid at pickup|scanning the payment QR code/)).toHaveCount(0);
});

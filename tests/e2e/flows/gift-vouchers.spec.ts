import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { openPaymentMore } from '../fixtures/booking-page';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { nextPayments, termsFrom } from '../../../lib/payments/terms';
import { voucherState } from '../../../lib/vouchers/state';

// Gift vouchers V1 (migration 181): Pricing → Vouchers settings, create a voucher, mark it paid,
// the PDF, use it on a booking (a paid 'voucher' payment), the balance check, release, cancel.
// Demo companies only: the test booking ("E2E-…", far future) is deleted, the test vouchers
// (buyer "E2E-Voucher-<run>") are cancelled and deleted, and the voucher settings are put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const BUYER = `E2E-Voucher-${RUN}`;
const IBAN = 'SK3112000000198742637541';
const SETTINGS = 'vouchers_enabled, voucher_min_amount, voucher_validity_months, voucher_vat_mode, voucher_terms, payment_iban, payment_own_invoice';

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

// The "Install the app" banner is fixed at the bottom of the screen and can cover buttons there.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    vouchers_enabled: false, voucher_min_amount: 100, voucher_validity_months: 12, voucher_vat_mode: 'multi',
    voucher_terms: null, payment_iban: original.payment_iban || IBAN, payment_own_invoice: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  tb = await createTestBooking(db); // far-future, confirmed
  expect((await db.from('bookings').update({ agreed_price: 1000 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  const { data: mine } = await db.from('vouchers').select('id').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', BUYER);
  for (const v of mine ?? []) {
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'cancel' });
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'delete' });
  }
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Pure rules ──────────────────────────────────────────────────────────────
test('voucher state, and a used voucher lowers the payments still to request', () => {
  const today = '2027-03-01';
  expect(voucherState({ status: 'pending_payment', balance: 100, expiresAt: null, today })).toBe('pending_payment');
  expect(voucherState({ status: 'active', balance: 100, expiresAt: '2027-12-31', today })).toBe('active');
  expect(voucherState({ status: 'active', balance: 0, expiresAt: '2027-12-31', today })).toBe('used');
  expect(voucherState({ status: 'active', balance: 50, expiresAt: '2027-02-01', today })).toBe('expired');
  expect(voucherState({ status: 'cancelled', balance: 100, expiresAt: '2027-12-31', today })).toBe('cancelled');

  const terms = { ...termsFrom({ payments_enabled: true }), firstValue: 50, firstDueDays: 3 };
  // €1000 booking, €200 voucher: the first payment is 50% of the €800 left.
  expect(nextPayments({ terms, total: 1000, today, pickup: '2027-09-01', stage: 'approval',
    existing: [{ kind: 'voucher', amount: 200, status: 'paid' }] }))
    .toEqual([{ kind: 'first', amount: 400, dueDate: '2027-03-04' }]);
  // A voucher covering everything: nothing to request.
  expect(nextPayments({ terms, total: 1000, today, pickup: '2027-09-01', stage: 'balance',
    existing: [{ kind: 'voucher', amount: 1000, status: 'paid' }] })).toEqual([]);
  // A released (cancelled) voucher payment no longer counts.
  expect(nextPayments({ terms, total: 1000, today, pickup: '2027-09-01', stage: 'approval',
    existing: [{ kind: 'voucher', amount: 200, status: 'cancelled' }] }))
    .toEqual([{ kind: 'first', amount: 500, dueDate: '2027-03-04' }]);
});

// ── Database: who may do what ────────────────────────────────────────────────
test('guests cannot read or create vouchers; staff cannot write the table directly', async () => {
  expect((await anon.from('vouchers').select('id').eq('company_id', DEMO_COMPANY_ID)).data ?? []).toEqual([]);
  expect((await anon.rpc('create_voucher', { p_amount: 100, p_buyer_name: 'x', p_buyer_email: 'x@example.com' })).error).not.toBeNull();
  expect((await anon.rpc('redeem_voucher', { p_booking_id: tb.bookingId, p_code: 'AAAA-BBBB', p_amount: 10 })).error).not.toBeNull();
  const direct = await db.from('vouchers').insert({ company_id: DEMO_COMPANY_ID, number: 'V-X', code: 'X', amount: 100, buyer_name: BUYER });
  expect(direct.error).not.toBeNull();
  // Vouchers off: nothing can be created.
  const off = await db.rpc('create_voucher', { p_amount: 150, p_buyer_name: BUYER, p_buyer_email: 'delivered@resend.dev' });
  expect(off.error?.message ?? '').toContain('vouchers_off');
});

// ── Staff screens ────────────────────────────────────────────────────────────
test('Pricing → Vouchers: switch on, create a voucher, mark it paid, open the PDF', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#vouchers`);
  const settings = page.getByTestId('vouchers-settings');
  await expect(settings).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  // Usability PR 5: vouchers have their own page; an old Pricing link lands there.
  await expect(page).toHaveURL(/\/staff\/vouchers#vouchers$/);
  await expect(page.getByTestId('vouchers-page')).toBeVisible();
  await expect(page.getByTestId('voucher-new')).toHaveCount(0); // off
  await settings.getByTestId('vouchers-enabled').check();
  await settings.getByTestId('vouchers-months').fill('18');
  await settings.getByTestId('vouchers-save').click();
  await expect(settings.getByTestId('vouchers-settings-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
  const s = await db.from('company_settings').select('vouchers_enabled, voucher_validity_months').eq('id', DEMO_COMPANY_ID).single();
  expect(s.data).toMatchObject({ vouchers_enabled: true, voucher_validity_months: 18 });

  const list = page.getByTestId('vouchers-list');
  await list.getByTestId('voucher-new').click();
  const form = list.getByTestId('voucher-form');
  await form.getByTestId('voucher-amount').fill('50'); // under the €100 minimum
  await form.getByTestId('voucher-buyer-name').fill(BUYER);
  await form.getByTestId('voucher-buyer-email').fill(`delivered+v${RUN}@resend.dev`);
  await form.getByTestId('voucher-recipient').fill('Jana');
  await form.getByTestId('voucher-message').fill('Happy birthday!');
  await form.getByTestId('voucher-create').click();
  await expect(list.getByTestId('vouchers-msg')).toContainText('at least', { timeout: 15_000 });
  await form.getByTestId('voucher-amount').fill('150');
  await form.getByTestId('voucher-create').click();
  await expect(list.getByTestId('voucher-form')).toHaveCount(0, { timeout: 20_000 });

  const { data: v } = await db.from('vouchers').select('id, number, code, status, amount, delivery, vat_mode')
    .eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', BUYER).single();
  expect(v).toMatchObject({ status: 'pending_payment', delivery: 'email', vat_mode: 'multi' });
  expect(Number(v!.amount)).toBe(150);
  expect(v!.number).toMatch(/^V-\d{4}-\d{4}$/);
  expect(v!.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);

  const row = list.locator(`[data-testid="voucher-row"][data-number="${v!.number}"]`);
  await expect(row).toHaveAttribute('data-state', 'pending_payment');
  await expect(row.getByTestId('voucher-pdf')).toHaveCount(0); // not valid yet
  await row.getByTestId('voucher-mark-paid').click();
  await row.getByTestId('voucher-pay-method').selectOption('cash');
  await row.getByTestId('voucher-pay-confirm').click();
  await expect(row).toHaveAttribute('data-state', 'active', { timeout: 20_000 });

  const paid = await db.from('vouchers').select('status, paid_method, expires_at, invoice_status, emailed_at').eq('id', v!.id).single();
  expect(paid.data).toMatchObject({ status: 'active', paid_method: 'cash', invoice_status: 'none' });
  expect(paid.data!.emailed_at).not.toBeNull(); // e-mail delivery: the PDF went out at once
  // Counted from the company's local date, like the DB (it failed just after midnight on 1 Jan).
  const { data: tzRow } = await db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).maybeSingle();
  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: (tzRow as { company_timezone: string | null } | null)?.company_timezone || 'UTC' }).format(new Date());
  const exp = paid.data!.expires_at as string;
  const months = (Number(exp.slice(0, 4)) - Number(localToday.slice(0, 4))) * 12
    + Number(exp.slice(5, 7)) - Number(localToday.slice(5, 7));
  expect(months).toBe(18);

  const pdf = await page.request.get(`/api/staff/vouchers/${v!.id}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
});

test('a voucher is used on a booking, cannot be overdrawn, and can be released', async ({ page }) => {
  const { data: v } = await db.from('vouchers').select('id, number, code').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', BUYER).single();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  await expect(box).toBeVisible({ timeout: 30_000 });

  // Wrong code first.
  await box.getByTestId('payments-voucher-toggle').click();
  const form = box.getByTestId('payments-voucher-form');
  await form.getByTestId('voucher-code').fill('0000-0000');
  await form.getByTestId('voucher-amount').fill('100');
  await form.getByTestId('voucher-apply').click();
  await expect(box.getByTestId('payments-msg')).toContainText('No voucher', { timeout: 15_000 });

  await form.getByTestId('voucher-code').fill(v!.code.toLowerCase()); // typed in lower case: still found
  await form.getByTestId('voucher-amount').fill('120');
  await form.getByTestId('voucher-apply').click();
  const used = box.locator('[data-testid="payment-row"][data-kind="voucher"]');
  await expect(used).toHaveCount(1, { timeout: 20_000 });
  await expect(used).toHaveAttribute('data-status', 'paid');
  await expect(used).toContainText(v!.number);
  const pay = await db.from('booking_payments').select('id, method, amount, invoice_status, voucher_id')
    .eq('booking_id', tb.bookingId).eq('kind', 'voucher').single();
  expect(pay.data).toMatchObject({ method: 'voucher', invoice_status: 'to_send', voucher_id: v!.id }); // multi-purpose: invoice when used
  expect(Number(pay.data!.amount)).toBe(120);

  // Only €30 left on it.
  await box.getByTestId('payments-voucher-toggle').click();
  await box.getByTestId('payments-voucher-form').getByTestId('voucher-code').fill(v!.code);
  await box.getByTestId('payments-voucher-form').getByTestId('voucher-amount').fill('50');
  await box.getByTestId('payments-voucher-form').getByTestId('voucher-apply').click();
  await expect(box.getByTestId('payments-msg')).toContainText('Not that much left', { timeout: 15_000 });

  // Used vouchers can't be cancelled.
  const cancel = await db.rpc('update_voucher', { p_voucher_id: v!.id, p_action: 'cancel' });
  expect(cancel.error?.message ?? '').toContain('voucher_used');

  // The list shows what is left.
  await page.goto(`/${LOCALE}/staff/vouchers`);
  const row = page.locator(`[data-testid="voucher-row"][data-number="${v!.number}"]`);
  await expect(row).toContainText('30.00 left', { timeout: 30_000 });
  await expect(row.getByTestId('voucher-cancel')).toHaveCount(0);

  // Release on the booking: the money is back on the voucher.
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box2 = page.getByTestId('booking-payments');
  await openPaymentMore(box2.locator('[data-testid="payment-row"][data-kind="voucher"]')); // Usability PR 4: under the row's More
  await box2.locator('[data-testid="payment-row"][data-kind="voucher"]').getByTestId('payment-voucher-release').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(box2.locator('[data-testid="payment-row"][data-kind="voucher"]')).toHaveCount(0, { timeout: 20_000 });
  const released = await db.from('booking_payments').select('status').eq('id', pay.data!.id).single();
  expect(released.data!.status).toBe('cancelled');
});

test('an unused voucher can be cancelled from the list', async ({ page }) => {
  const { data: v } = await db.from('vouchers').select('number').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', BUYER).single();
  await page.goto(`/${LOCALE}/staff/vouchers`);
  const row = page.locator(`[data-testid="voucher-row"][data-number="${v!.number}"]`);
  await expect(row).toHaveAttribute('data-state', 'active', { timeout: 30_000 });
  await row.getByTestId('voucher-cancel').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(row).toHaveAttribute('data-state', 'cancelled', { timeout: 20_000 });
  await expect(row.getByTestId('voucher-pdf')).toHaveCount(0);
});

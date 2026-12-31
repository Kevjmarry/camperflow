import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Partial deposit refunds (migration 191): "Mark refunded" asks for the amount given back (the
// whole deposit filled in); a smaller amount shows "partly refunded … kept" to staff and guest.
// Demo companies only: the test booking ("E2E-…", far future) and its payments are deleted
// afterwards, and the demo payment settings are put back exactly.

const LOCALE = 'en';

let db: SupabaseClient;
let tb: TestBooking;
let token = '';
let depositId = '';
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

const SETTINGS = 'payments_enabled, payment_iban, deposit_method, deposit_amount, payment_card_enabled';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', deposit_method: 'transfer', deposit_amount: 1000, payment_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  tb = await createTestBooking(db); // far-future, confirmed
  const b = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  token = b.data!.guest_access_token as string;
  const dep = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'deposit', p_amount: 1000, p_due_date: null, p_method: 'transfer' });
  expect(dep.error).toBeNull();
  depositId = (dep.data as { id: string }).id;
  expect((await db.rpc('update_payment', { p_payment_id: depositId, p_action: 'received', p_amount: 1000 })).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('the refund amount must be more than 0 and at most what was paid', async () => {
  for (const amount of [0, -5, 1000.01]) {
    const r = await db.rpc('update_payment', { p_payment_id: depositId, p_action: 'refunded', p_amount: amount });
    expect(r.error?.message).toContain('bad_amount');
  }
  const row = await db.from('booking_payments').select('refund_status, refunded_amount').eq('id', depositId).single();
  expect(row.data).toEqual({ refund_status: null, refunded_amount: null });
});

test('staff refund part of the deposit; staff and guest see what was kept', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  await expect(box).toBeVisible({ timeout: 30_000 });
  const row = box.locator(`[data-testid="payment-row"][data-kind="deposit"]`);
  // Usability PR 4: one step: "Refund deposit", the amount (all of it by default), one confirm.
  await row.getByTestId('payment-refunded').click({ timeout: 20_000 });
  await expect(box.getByTestId('payment-amount')).toHaveValue('1000');
  await expect(box.getByTestId('payment-method')).toHaveCount(0); // no method for a refund
  await box.getByTestId('payment-amount').fill('850');
  await box.getByTestId('payment-save').click();
  await expect(row).toContainText('partly refunded', { timeout: 20_000 });
  await expect(row).toContainText('kept');
  await expect(row.getByTestId('payment-refunded')).toHaveCount(0);

  const after = await db.from('booking_payments').select('refund_status, refunded_amount').eq('id', depositId).single();
  expect(after.data!.refund_status).toBe('refunded');
  expect(Number(after.data!.refunded_amount)).toBe(850);

  await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}?token=${token}`);
  const gp = page.getByTestId('guest-payments');
  await expect(gp).toBeVisible({ timeout: 30_000 });
  const grow = gp.getByTestId('guest-payment-row');
  await expect(grow).toContainText('refunded');
  await expect(grow).toContainText('kept');
});

test('a full refund (no amount given) shows just "refunded"', async ({ page }) => {
  expect((await db.rpc('update_payment', { p_payment_id: depositId, p_action: 'refunded', p_amount: null })).error).toBeNull();
  const after = await db.from('booking_payments').select('refunded_amount').eq('id', depositId).single();
  expect(Number(after.data!.refunded_amount)).toBe(1000);

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const row = page.getByTestId('booking-payments').locator(`[data-testid="payment-row"][data-kind="deposit"]`);
  await expect(row).toContainText('deposit refunded', { timeout: 30_000 });
  await expect(row).not.toContainText('kept');
});

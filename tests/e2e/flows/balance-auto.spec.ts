import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { openBookingMore } from '../fixtures/booking-page';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { balanceAutoState, balanceHandledByCamperFlow, balanceSendDay } from '../../../lib/payments/balanceTask';

// Kevin 2026-12-14: when the company lets CamperFlow send the balance request (Company → Payments →
// "Send the balance request automatically"), the booking's final-payment task shows what CamperFlow
// does (no "Remind me" switch, no "Mark checked"), and Operations doesn't remind staff about it.
// With automatic sending off, the old reminder stays. Demo company only; settings are put back.

const LOCALE = 'en';
const SETTINGS = 'payments_enabled, payment_iban, payment_default_method, payment_auto_balance, payment_own_invoice, final_payment_due_days, final_payment_urgent_days, final_payment_reminders_enabled';

let db: SupabaseClient;
let tb: TestBooking;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', payment_default_method: 'transfer',
    payment_auto_balance: true, payment_own_invoice: false, final_payment_due_days: 30, final_payment_urgent_days: null,
    final_payment_reminders_enabled: true,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  tb = await createTestBooking(db); // far-future pickup
  const { data: row } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).single();
  expect((await db.from('bookings')
    .update({ payment_type: 'split', staff_metadata: { ...(row?.staff_metadata ?? {}), payment_plan: 'split' }, balance_invoice_reminder_enabled: true })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
});

const createRequest = async (kind: string, amount: number) => {
  const { data, error } = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: kind, p_amount: amount, p_due_date: null, p_method: null, p_note: null });
  expect(error).toBeNull();
  return (data as { id: string }).id;
};
const openTasks = async (page: import('@playwright/test').Page) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await openBookingMore(page); // reminders are folded
};

test('the rule: who sends the final payment request', () => {
  const auto = { enabled: true, ownInvoice: false, autoBalance: true };
  expect(balanceAutoState({ ...auto, autoBalance: false }, [])).toBeNull();
  expect(balanceAutoState({ ...auto, ownInvoice: true }, [])).toBeNull();
  expect(balanceAutoState({ ...auto, enabled: false }, [])).toBeNull();
  expect(balanceAutoState(auto, [])?.state).toBe('not_started');
  expect(balanceAutoState(auto, [{ kind: 'first', status: 'requested' }])?.state).toBe('first_unpaid');
  expect(balanceAutoState(auto, [{ kind: 'first', status: 'paid' }])?.state).toBe('waiting');
  expect(balanceAutoState(auto, [{ kind: 'first', status: 'paid' }, { kind: 'balance', status: 'requested', created_at: '2027-05-01T08:00:00Z' }]))
    .toEqual({ state: 'sent', sentAt: '2027-05-01T08:00:00Z' });
  expect(balanceAutoState(auto, [{ kind: 'full', status: 'paid' }])?.state).toBe('full');
  expect(balanceAutoState(auto, [{ kind: 'balance', status: 'cancelled' }, { kind: 'deposit', status: 'requested' }])?.state).toBe('not_started');
  expect(balanceHandledByCamperFlow({ state: 'waiting' })).toBe(true);
  expect(balanceHandledByCamperFlow({ state: 'first_unpaid' })).toBe(false);
  expect(balanceHandledByCamperFlow(null)).toBe(false);
  expect(balanceSendDay('2027-06-30', 30, '2027-01-01')).toBe('2027-05-31');
  expect(balanceSendDay('2027-01-10', 30, '2027-01-05')).toBe('2027-01-05');
});

test('automatic sending on: no switch, the task says what CamperFlow does at each step', async ({ page }) => {
  await openTasks(page);
  const row = page.getByTestId('balance-auto');
  await expect(row).toHaveAttribute('data-state', 'not_started', { timeout: 60_000 });
  await expect(page.getByText('Remind me about final payment')).toHaveCount(0);
  await expect(row.getByRole('button')).toHaveCount(0);

  const first = await createRequest('first', 300);
  await openTasks(page);
  await expect(page.getByTestId('balance-auto')).toHaveAttribute('data-state', 'first_unpaid', { timeout: 60_000 });
  await expect(page.getByTestId('balance-auto')).toContainText('once the first payment is paid');

  expect((await db.rpc('update_payment', { p_payment_id: first, p_action: 'received', p_amount: 300, p_due_date: null, p_method: null, p_path: null })).error).toBeNull();
  await openTasks(page);
  await expect(page.getByTestId('balance-auto')).toHaveAttribute('data-state', 'waiting', { timeout: 60_000 });
  await expect(page.getByTestId('balance-auto')).toContainText('Nothing to do');

  await createRequest('balance', 700);
  await openTasks(page);
  await expect(page.getByTestId('balance-auto')).toHaveAttribute('data-state', 'sent', { timeout: 60_000 });
  await expect(page.getByTestId('balance-auto')).toContainText('Sent on');
});

test('automatic sending off: the old reminder with its switch is back', async ({ page }) => {
  expect((await db.from('company_settings').update({ payment_auto_balance: false }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await openTasks(page);
  await expect(page.getByText('Remind me about final payment')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('balance-auto')).toHaveCount(0);
});

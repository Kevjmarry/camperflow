import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { companyNowMs, createTestBooking, freeDemoVehicle, type TestBooking } from '../fixtures/checklist-data';
import { openPaymentMore } from '../fixtures/booking-page';

// Staff step plans, part B (migration 249, Kevin 2027-01-01):
//   - "Fixed" on a van problem asks what was done (optional note) and goes through resolve_issue;
//     managers see what was fixed lately and can put a problem back ("Not fixed after all").
//   - ask_manager: handover staff who are stuck tell the managers (the button itself is only shown
//     to non-managers; the demo login is a manager, so the rules are checked on the function).
//   - keep_deposit: a manager closes a deposit that is kept in full.
//   - My pay lists the payments recorded to me; "Mark paid" and declining time off ask first.
// Demo companies only. The test problem, booking, payment and payout are removed afterwards and the
// demo payment settings are put back exactly.

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const TITLE = `E2E fix note ${RUN}`;
const NOTE = `e2e: tightened the hinge ${RUN}`;
const SETTINGS = 'payments_enabled, payment_iban, deposit_method, deposit_amount, payment_card_enabled';
const NO_ID = '00000000-0000-4000-8000-000000000000';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let me: { profile_id: string; manager: boolean };
let vehicleId: string | null = null;
let issueId = '';
let tb: TestBooking | null = null;
let depositId = '';
let payoutId = '';
let original: Record<string, unknown> | null = null;

const issue = async () => {
  const { data, error } = await db.from('vehicle_issues').select('resolved, fix_note, resolved_at')
    .eq('id', issueId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  return data as { resolved: boolean; fix_note: string | null; resolved_at: string | null };
};

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: p, error } = await db.from('staff_profiles').select('profile_id, role, can_manage')
    .eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  me = { profile_id: p!.profile_id, manager: p!.role === 'admin' || p!.can_manage === true };
  const nowMs = await companyNowMs(db);
  vehicleId = await freeDemoVehicle(db, new Date(nowMs - DAY), new Date(nowMs + 3 * DAY));
  if (!vehicleId) return;
  // Not blocking: a blocking problem would mark the van not ready until it is fixed.
  const ins = await db.from('vehicle_issues').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, title: TITLE, resolved: false, severity: 'low', blocking: false,
  }).select('id').single();
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  issueId = ins.data!.id as string;
});

test.afterAll(async () => {
  if (issueId) {
    await db.rpc('resolve_issue', { p_issue_id: issueId, p_note: null });
    await db.from('vehicle_issues').delete().eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
  }
  if (payoutId) await db.from('staff_payouts').delete().eq('id', payoutId).eq('company_id', DEMO_COMPANY_ID);
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('database: resolve_issue, reopen_issue, ask_manager and keep_deposit refuse what they should', async () => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only (the demo login is a manager)');
  const long = await db.rpc('resolve_issue', { p_issue_id: issueId, p_note: 'x'.repeat(501) });
  expect((long.data as { error?: string }).error).toBe('note_too_long');
  expect((await issue()).resolved).toBe(false);
  expect(((await db.rpc('resolve_issue', { p_issue_id: NO_ID, p_note: null })).data as { error?: string }).error).toBe('not_found');
  expect(((await db.rpc('reopen_issue', { p_issue_id: issueId })).data as { error?: string }).error).toBe('not_found'); // it is not fixed yet

  expect(((await db.rpc('ask_manager', { p_booking_id: NO_ID, p_reason: 'coffee' })).data as { error?: string }).error).toBe('bad_reason');
  expect(((await db.rpc('ask_manager', { p_booking_id: NO_ID, p_reason: 'driver' })).data as { error?: string }).error).toBe('not_found');

  expect(((await db.rpc('keep_deposit', { p_payment_id: NO_ID })).data as { error?: string }).error).toBe('not_a_held_deposit');
});

test('Problems: "Fixed" asks for a note, and a manager can put the problem back', async ({ page }) => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/problems`);
  await expect(page.getByTestId('problems-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const row = page.locator(`[data-testid="problems-row"][data-issue-id="${issueId}"]`);
  await expect(row).toBeVisible({ timeout: 30_000 });

  // Cancel leaves it open.
  await row.getByTestId('problems-fixed').click();
  await row.getByTestId('fix-problem-cancel').click();
  await expect(row.getByTestId('fix-problem-form')).toHaveCount(0);
  expect((await issue()).resolved).toBe(false);

  await row.getByTestId('problems-fixed').click();
  await row.getByTestId('fix-problem-note').fill(NOTE);
  await row.getByTestId('fix-problem-confirm').click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await issue()).resolved, { timeout: 15_000 }).toBe(true);
  const fixed = await issue();
  expect(fixed.fix_note).toBe(NOTE);
  expect(fixed.resolved_at).not.toBeNull();

  // Fixed lately (managers): the note is shown, and "Not fixed after all" puts it back.
  const done = page.locator(`[data-testid="problems-fixed-row"][data-issue-id="${issueId}"]`);
  await expect(done).toBeVisible({ timeout: 30_000 });
  await expect(done.getByTestId('problems-fix-note')).toContainText(NOTE);
  await done.getByTestId('problems-reopen').click();
  await expect(done).toHaveCount(0, { timeout: 30_000 });
  await expect(row).toBeVisible({ timeout: 30_000 });
  expect((await issue()).resolved).toBe(false);
});

test('Van page: "Fixed" closes the problem without a note too', async ({ page }) => {
  test.skip(!issueId, 'no free demo van');
  test.skip(!me.manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/vehicles/${vehicleId}`);
  // Only our own problem is touched; other demo problems on the van are left alone.
  await page.locator(`[data-testid="vehicle-issue-fixed"][data-issue-id="${issueId}"]`).click({ timeout: 60_000 });
  await page.locator(`[data-testid="fix-problem-form"][data-issue-id="${issueId}"]`).getByTestId('fix-problem-confirm').click();
  await expect.poll(async () => (await issue()).resolved, { timeout: 30_000 }).toBe(true);
  expect((await issue()).fix_note).toBeNull(); // the old note does not stay on a new fix
  await expect(page.getByText(TITLE)).toHaveCount(0, { timeout: 30_000 });
});

test('Payments: a manager keeps the whole deposit and it stops waiting', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', deposit_method: 'transfer', deposit_amount: 1000, payment_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  tb = await createTestBooking(db); // far-future, confirmed
  const dep = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'deposit', p_amount: 1000, p_due_date: null, p_method: 'transfer' });
  expect(dep.error).toBeNull();
  depositId = (dep.data as { id: string }).id;

  // Not paid yet: there is nothing to keep.
  expect(((await db.rpc('keep_deposit', { p_payment_id: depositId })).data as { error?: string }).error).toBe('not_a_held_deposit');
  expect((await db.rpc('update_payment', { p_payment_id: depositId, p_action: 'received', p_amount: 1000 })).error).toBeNull();

  // ask_manager on a real confirmed booking: accepted (the asker is never sent their own push).
  const asked = await db.rpc('ask_manager', { p_booking_id: tb.bookingId, p_reason: 'contract' });
  expect(asked.error).toBeNull();
  expect((asked.data as { ok?: boolean }).ok).toBe(true);

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  await expect(box).toBeVisible({ timeout: 30_000 });
  const row = box.locator('[data-testid="payment-row"][data-kind="deposit"]');
  await openPaymentMore(row);
  await row.getByTestId('payment-keep-deposit').click();
  // It asks first; Cancel changes nothing.
  await expect(page.getByTestId('confirm-dialog')).toContainText('Keep the whole deposit');
  await page.getByTestId('confirm-cancel').click();
  expect((await db.from('booking_payments').select('refund_status').eq('id', depositId).single()).data!.refund_status).toBeNull();

  await openPaymentMore(row);
  await row.getByTestId('payment-keep-deposit').click();
  await page.getByTestId('confirm-ok').click();
  await expect(row).toContainText('deposit kept in full', { timeout: 20_000 });
  await expect(row.getByTestId('payment-refunded')).toHaveCount(0);
  const after = await db.from('booking_payments').select('refund_status, refunded_amount').eq('id', depositId).single();
  expect(after.data!.refund_status).toBe('refunded');
  expect(Number(after.data!.refunded_amount)).toBe(0);
  // Closed: it can't be kept twice.
  expect(((await db.rpc('keep_deposit', { p_payment_id: depositId })).data as { error?: string }).error).toBe('not_a_held_deposit');
});

test('My pay lists the payments recorded to me', async ({ page }) => {
  test.skip(!me.manager, 'managers only (recording a payment is a manager action)');
  const today = new Date().toISOString().slice(0, 10);
  const ins = await db.from('staff_payouts').insert({
    company_id: DEMO_COMPANY_ID, profile_id: me.profile_id, amount: 12.5, paid_on: today, period_from: today, period_to: today, note: `e2e payout ${RUN}`,
  }).select('id').single();
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  payoutId = ins.data!.id as string;

  await page.goto(`/${LOCALE}/staff/pay`);
  await expect(page.getByTestId('pay-page')).toBeVisible({ timeout: 60_000 });
  const line = page.getByTestId('my-earnings-payout').filter({ hasText: `e2e payout ${RUN}` });
  await expect(line).toBeVisible({ timeout: 30_000 });
  await expect(line).toContainText('12.5');
});

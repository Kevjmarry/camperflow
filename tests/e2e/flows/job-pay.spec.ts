import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { setJobMode } from '../fixtures/job-mode';

// Cleaning pay (migration 240, Kevin 2026-12-31): a manager sets a person's rate per cleaning; a
// cleaning counts when the person claimed it, ticked an item and the checklist is completed, with the
// rate of that moment. Reports → Cleaning pay shows owed / paid / still to pay; "Mark paid" records a
// payout. The test user's own ticks and rate are put back afterwards; the 2096 booking, its claim and
// the payout are deleted. Anon reads and writes nothing.

const LOCALE = 'en';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const BASE = Date.UTC(2096, 8, 1) + (Math.floor(Date.now() / 1024) % 200) * DAY;
const at = (offsetDays: number, hour = 12) => new Date(BASE + offsetDays * DAY + hour * HOUR);
const NOTE = `E2E-Pay-${Date.now().toString(36)}`;
const RATE = 25;

test.describe.configure({ mode: 'serial' });

type PayRow = { profile_id: string; cleanings: number; owed: number; paid: number; left: number; balance: number; mine: boolean };

let db: SupabaseClient;
let uid = '';
let me: { profile_id: string; manager: boolean; can_clean: boolean; is_trainee: boolean };
let originalTicks: { can_clean: boolean; is_trainee: boolean } | null = null;
let originalRate: { per_cleaning: number | null; per_mechanical: number | null } | null | undefined;
let tb: TestBooking | null = null;
let cleaningId = '';
let claimId = '';
let payoutId: string | null = null;
// Real today ± 2 days: wide enough for any company time zone.
const realDay = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const FROM = realDay(-2);
const TO = realDay(2);
let before: PayRow | undefined;

const myRow = async (): Promise<PayRow | undefined> => {
  const { data, error } = await db.rpc('list_job_pay', { p_from: FROM, p_to: TO, p_profile: null });
  expect(error, JSON.stringify(error)).toBeNull();
  return (data as { rows: PayRow[] }).rows.find((r) => r.mine);
};

let restoreJobMode: (() => Promise<void>) | null = null;
test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  restoreJobMode = await setJobMode(db, 'earliest'); // 244: the demos start on 'assign'
  const { data: { user } } = await db.auth.getUser();
  uid = user!.id;
  const { data: p, error } = await db.from('staff_profiles')
    .select('profile_id, role, can_manage, can_clean, is_trainee')
    .eq('auth_user_id', uid).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  me = { profile_id: p!.profile_id, manager: p!.role === 'admin' || p!.can_manage === true, can_clean: !!p!.can_clean, is_trainee: !!p!.is_trainee };
  if (!me.manager) return;

  originalTicks = { can_clean: me.can_clean, is_trainee: me.is_trainee };
  const tick = await db.from('staff_profiles').update({ can_clean: true, is_trainee: false }).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  expect(tick.error, JSON.stringify(tick.error)).toBeNull();
  const { data: r } = await db.from('staff_pay_rates').select('per_cleaning, per_mechanical').eq('profile_id', me.profile_id).maybeSingle();
  originalRate = r ? { per_cleaning: r.per_cleaning, per_mechanical: r.per_mechanical } : null;

  tb = await createTestBooking(db, { pickupAt: at(0, 15), returnAt: at(4, 10) });
  const { data: lists } = await db.from('checklist_instances').select('id')
    .eq('company_id', DEMO_COMPANY_ID).eq('booking_id', tb.bookingId).eq('checklist_type', 'cleaning');
  cleaningId = lists?.[0]?.id ?? '';
  expect(cleaningId, 'the booking has a cleaning checklist').not.toBe('');
});

test.afterAll(async () => {
  if (restoreJobMode) await restoreJobMode();
  if (!db || !me?.manager) return;
  if (payoutId) await db.from('staff_payouts').delete().eq('id', payoutId).eq('company_id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (originalRate === null) await db.from('staff_pay_rates').delete().eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  else if (originalRate) await db.from('staff_pay_rates').update(originalRate).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  if (originalTicks) await db.from('staff_profiles').update(originalTicks).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
});

test('anon reads no rates or payouts, writes none and gets no report', async () => {
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'));
  expect((await anon.rpc('list_job_pay', { p_from: FROM, p_to: TO, p_profile: null })).error).not.toBeNull();
  expect((await anon.from('staff_pay_rates').select('profile_id').limit(1)).data ?? []).toEqual([]);
  expect((await anon.from('staff_payouts').select('id').limit(1)).data ?? []).toEqual([]);
  const ins = await anon.from('staff_payouts').insert({
    company_id: DEMO_COMPANY_ID, profile_id: me.profile_id, amount: 1, paid_on: FROM, period_from: FROM, period_to: TO,
  });
  expect(ins.error).not.toBeNull();
});

test('a manager sets the rate; a claimed, ticked and completed cleaning is counted with it', async () => {
  test.skip(!me.manager, 'the test user must be a manager to set its own rate');
  const up = await db.from('staff_pay_rates').upsert(
    { profile_id: me.profile_id, company_id: DEMO_COMPANY_ID, per_cleaning: RATE, per_mechanical: null }, { onConflict: 'profile_id' });
  expect(up.error, JSON.stringify(up.error)).toBeNull();
  before = await myRow();

  const c = await db.rpc('claim_job', { p_instance_id: cleaningId, p_planned_at: at(5, 9).toISOString() });
  expect(c.error, JSON.stringify(c.error)).toBeNull();
  claimId = (c.data as { id?: string }).id ?? '';
  expect(claimId, JSON.stringify(c.data)).not.toBe('');

  // Tick every item as the test user, then make sure the checklist is completed.
  const { data: items } = await db.from('checklist_instance_items').select('id').eq('instance_id', cleaningId);
  expect((items ?? []).length, 'the cleaning checklist has items').toBeGreaterThan(0);
  const tickAll = await db.from('checklist_instance_items')
    .update({ checked: true, checked_at: new Date().toISOString(), checked_by: uid }).eq('instance_id', cleaningId).select('id');
  expect(tickAll.error, JSON.stringify(tickAll.error)).toBeNull();
  const { data: inst } = await db.from('checklist_instances').select('status').eq('id', cleaningId).single();
  if (inst?.status !== 'completed') {
    const done = await db.from('checklist_instances')
      .update({ status: 'completed', completed_at: new Date().toISOString() }).eq('id', cleaningId).eq('company_id', DEMO_COMPANY_ID);
    expect(done.error, JSON.stringify(done.error)).toBeNull();
  }

  await expect.poll(async () => {
    const { data } = await db.from('job_pay_lines').select('pay_amount').eq('claim_id', claimId).maybeSingle();
    return data ? Number(data.pay_amount) : null;
  }, { timeout: 15_000 }).toBe(RATE);

  const after = await myRow();
  expect(after, 'my row is in the report').toBeTruthy();
  expect(after!.cleanings - (before?.cleanings ?? 0)).toBe(1);
  expect(Number(after!.owed) - Number(before?.owed ?? 0)).toBe(RATE);
});

test('a later rate change does not rewrite a counted job', async () => {
  test.skip(!me.manager, 'needs the counted job above');
  const up = await db.from('staff_pay_rates').update({ per_cleaning: RATE + 10 }).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
  expect(up.error).toBeNull();
  const { data } = await db.from('job_pay_lines').select('pay_amount').eq('claim_id', claimId).single();
  expect(Number(data!.pay_amount)).toBe(RATE);
  await db.from('staff_pay_rates').update({ per_cleaning: RATE }).eq('profile_id', me.profile_id).eq('company_id', DEMO_COMPANY_ID);
});

test('Mark paid records the payout: paid goes up, still to pay goes down', async () => {
  test.skip(!me.manager, 'needs the counted job above');
  const mid = await myRow();
  const ins = await db.from('staff_payouts').insert({
    company_id: DEMO_COMPANY_ID, profile_id: me.profile_id, amount: RATE, paid_on: realDay(0), period_from: FROM, period_to: TO, note: NOTE,
  }).select('id').single();
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  payoutId = ins.data!.id;
  const after = await myRow();
  expect(Number(after!.paid) - Number(mid!.paid)).toBe(RATE);
  expect(Number(after!.left)).toBe(Number(after!.owed) - Number(after!.paid));
  expect(Number(after!.balance) - Number(mid!.balance)).toBe(-RATE);
});

test('Reports shows Cleaning pay with my row; My jobs shows my earnings', async ({ page }) => {
  test.skip(!me.manager, 'needs the rate and counted job above');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/reports`);
  const report = page.getByTestId('job-pay-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  // Custom period covering today, whatever the company clock says.
  await report.getByTestId('job-pay-period-from').fill(FROM);
  await report.getByTestId('job-pay-period-to').fill(TO);
  await expect(report.locator(`[data-testid="job-pay-row"][data-profile="${me.profile_id}"]`)).toBeVisible({ timeout: 30_000 });
  await expect(report.getByTestId('job-pay-payout').filter({ hasText: NOTE })).toBeVisible();

  await page.goto(`/${LOCALE}/staff/pay`); // own pay has its own page (Cowork staff plan, 2027-01-01)
  await expect(page.getByTestId('my-earnings')).toBeVisible({ timeout: 60_000 });
});

test('the Team profile shows the rate box to managers', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/team/${me.profile_id}`);
  await expect(page.getByTestId('staff-pay-rates')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('staff-pay-cleaning')).toHaveValue(/^25(\.0+)?$/, { timeout: 30_000 });
});

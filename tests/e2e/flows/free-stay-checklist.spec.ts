import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { noDepositNeeded } from '../../../lib/checklists/freeStayDeposit';

// Free stay without a deposit (migration 179, Kevin 2026-12-14): the handover and return checklists
// show "No deposit" instead of the deposit step, and don't require it. With "Ask for the deposit
// anyway" on, the deposit step is back. One throwaway E2E booking in the demo company, deleted after.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking | null = null;
let manager = false;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  if (!manager) return;
  tb = await createTestBooking(db);
  const u = await db.from('bookings').update({ free_stay: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('the rule: only a free stay without "ask for the deposit" skips the deposit', () => {
  expect(noDepositNeeded({ free_stay: true, free_stay_deposit: false })).toBe(true);
  expect(noDepositNeeded({ free_stay: true, free_stay_deposit: true })).toBe(false);
  expect(noDepositNeeded({ free_stay: false, free_stay_deposit: false })).toBe(false);
  expect(noDepositNeeded(null)).toBe(false);
});

test('handover and return show "No deposit" for a free stay; asking for the deposit brings the step back', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.handoverId}`);
  await expect(page.getByTestId('handover-no-deposit')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Office confirmations', { exact: true })).toBeVisible();

  await page.goto(`/${LOCALE}/staff/checklists/${tb!.returnId}`);
  await expect(page.getByTestId('return-no-deposit')).toBeVisible({ timeout: 60_000 });

  const u = await db.from('bookings').update({ free_stay_deposit: true }).eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.handoverId}`);
  await expect(page.getByText('Office confirmations', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('handover-no-deposit')).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/checklists/${tb!.returnId}`);
  await expect(page.getByText('Deposit status', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('return-no-deposit')).toHaveCount(0);
});

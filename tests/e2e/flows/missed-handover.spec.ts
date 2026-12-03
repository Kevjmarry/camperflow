import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareHandoverForCompletion, type TestBooking } from '../fixtures/checklist-data';

// Missed-handover catch-up. A throwaway demo-company booking whose pickup was
// yesterday (company clock, demo-aware via get_company_now) and whose handover
// was never completed:
//   - shows in Operations → Missed handovers;
//   - completing it late requires a reason, which is saved on the booking;
//   - once completed it leaves the list and the booking goes on_rent.

const LOCALE = 'en';
const REASON = 'E2E: customer collected early, tablet was offline';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;
/** On rent but handover never completed (state left by data from before migration 082). */
let onRent: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: now, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (error) throw error;
  const companyNow = new Date(now as string);
  // 30 h back is always an earlier calendar day; the return is still ahead.
  tb = await createTestBooking(db, {
    pickupAt: new Date(companyNow.getTime() - 30 * 3_600_000),
    returnAt: new Date(companyNow.getTime() + 3 * 86_400_000),
  });
  onRent = await createTestBooking(
    db,
    {
      pickupAt: new Date(companyNow.getTime() - 54 * 3_600_000),
      returnAt: new Date(companyNow.getTime() + 4 * 86_400_000),
    },
    'on_rent',
  );
  console.log(`[e2e] missed-handover bookings ${tb.bookingNumber}, ${onRent.bookingNumber} (on_rent) in demo company ${DEMO_COMPANY_ID}`);
});

async function handoverStatus(b: TestBooking = tb): Promise<string> {
  const { data, error } = await db
    .from('checklist_instances')
    .select('status')
    .eq('id', b.handoverId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  return data.status;
}

async function booking(b: TestBooking = tb) {
  const { data, error } = await db
    .from('bookings')
    .select('status, staff_metadata')
    .eq('id', b.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  return data as { status: string; staff_metadata: { handover_catch_up?: { reason?: string; recorded_by?: string | null } } | null };
}

test('missed handover shows on Operations', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByTestId('ops-missed-handovers')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId(`missed-handover-${tb.bookingId}`)).toBeVisible();
  await expect(page.getByTestId(`missed-handover-catch-up-${tb.bookingId}`)).toHaveAttribute(
    'href',
    new RegExp(`/staff/checklists/${tb.handoverId}`),
  );
});

test('late completion needs a reason, then completes and records it', async ({ page }) => {
  await prepareHandoverForCompletion(db, tb);

  await page.goto(`/${LOCALE}/staff/operations`);
  await page.getByTestId(`missed-handover-catch-up-${tb.bookingId}`).click();
  await expect(page.getByTestId('late-handover-banner')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  // Without a reason: refused.
  await page.getByTestId('handover-complete-button').click();
  await expect(page.getByText('Enter a reason for the late handover before completing.')).toBeVisible();
  await page.waitForTimeout(2_000);
  expect(await handoverStatus()).not.toBe('completed');

  // With a reason: completes, booking goes on_rent, reason saved.
  await page.getByTestId('late-handover-reason').fill(REASON);
  await page.getByTestId('handover-complete-button').click();
  await expect.poll(handoverStatus, { timeout: 30_000 }).toBe('completed');
  await expect.poll(async () => (await booking()).status, { timeout: 30_000 }).toBe('on_rent');
  const meta = (await booking()).staff_metadata ?? {};
  expect(meta.handover_catch_up?.reason).toBe(REASON);
  expect(meta.handover_catch_up?.recorded_by).toBeTruthy();
});

test('caught-up booking leaves the Missed handovers list', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId(`missed-handover-${tb.bookingId}`)).toHaveCount(0);
});

test('on-rent booking without a completed handover is listed and can be caught up', async ({ page }) => {
  await prepareHandoverForCompletion(db, onRent);

  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByTestId(`missed-handover-${onRent.bookingId}`)).toBeVisible({ timeout: 60_000 });
  await page.getByTestId(`missed-handover-catch-up-${onRent.bookingId}`).click();
  await expect(page.getByTestId('late-handover-banner')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  await page.getByTestId('late-handover-reason').fill(REASON);
  await page.getByTestId('handover-complete-button').click();
  await expect.poll(() => handoverStatus(onRent), { timeout: 30_000 }).toBe('completed');
  const b = await booking(onRent);
  expect(b.status).toBe('on_rent');
  expect(b.staff_metadata?.handover_catch_up?.reason).toBe(REASON);
});

import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareHandoverForCompletion, prepareReturnForCompletion, type TestBooking } from '../fixtures/checklist-data';

// Staff step plans (Kevin 2027-01-01): every staff task gets what a booking has: a steps bar, one
// named next action and a "finished, this happens next" screen. Covered here: the steps bar and the
// "Next: …" label on a handover and a return, the handover done screen, the deposit line on the
// return done screen, the back link of a job opened from Today, and the short bar a cancelled
// booking keeps. Makes its own bookings in the demo company and deletes them afterwards.
// Runs on phone and desktop.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;
let cancelled: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  cancelled = await createTestBooking(db);
});

test.afterAll(async () => {
  for (const b of [tb, cancelled]) {
    if (b) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  }
});

async function openChecklist(page: Page, id: string, query = '') {
  // The install banner sits over the bottom finish bar until it is dismissed (once per device).
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/checklists/${id}${query}`);
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

test('handover: the steps bar shows the current step and the bar names the next thing', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const steps = page.getByTestId('checklist-steps');
  await expect(steps).toBeVisible({ timeout: 60_000 });
  await expect(steps).toHaveAttribute('data-current', 'van');
  for (const key of ['van', 'contract', 'deposit', 'keys']) await expect(page.getByTestId(`checklist-step-${key}`)).toBeVisible();
  await expect(page.getByTestId('checklist-step-van')).toHaveText(/Check the van/);
  await expect(page.getByTestId('checklist-step-van')).toHaveAttribute('data-state', 'todo');

  // The finish bar names the first missing thing and still counts what is left.
  const jump = page.getByTestId('checklist-left-jump');
  await expect(jump).toContainText('Next:');
  await expect(jump).toContainText('left');

  // Tapping a later step jumps to its first missing thing.
  await page.getByTestId('checklist-step-keys').click();
  const marked = page.locator('[data-cf-missing="true"]');
  await expect(marked).toHaveCount(1);
  await expect(marked).toBeInViewport();
  await noSidewaysScroll(page);
});

test('handover: finishing ends on "Handover finished" with the way back to Today', async ({ page }) => {
  await prepareHandoverForCompletion(db, tb);
  await openChecklist(page, tb.handoverId);
  const steps = page.getByTestId('checklist-steps');
  await expect(steps).toBeVisible({ timeout: 60_000 });
  await expect(steps).toHaveAttribute('data-current', 'none');
  await expect(page.getByTestId('checklist-step-keys')).toHaveAttribute('data-state', 'done');

  await page.getByTestId('handover-complete-button').click();
  const done = page.getByTestId('handover-done');
  await expect(done).toBeVisible({ timeout: 30_000 });
  await expect(done).toContainText('Handover finished');
  await expect(done).toContainText('The van is on rent.');
  await expect(page.getByTestId('handover-done-today')).toHaveAttribute('href', new RegExp(`/${LOCALE}/staff/operations$`));
  await expect(page.getByTestId('handover-done-booking')).toHaveAttribute('href', new RegExp(`/staff/bookings/${tb.bookingId}$`));
  await expect.poll(async () => {
    const { data } = await db.from('bookings').select('status').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    return (data as { status: string } | null)?.status;
  }, { timeout: 30_000 }).toBe('on_rent');
  await noSidewaysScroll(page);
});

test('return: steps bar, named next action, and the done screen says who sends the deposit back', async ({ page }) => {
  await prepareReturnForCompletion(db, tb);
  const r = await db.from('checklist_instances').update({ return_contract_closed: false, return_deposit_status: null })
    .eq('id', tb.returnId).eq('company_id', DEMO_COMPANY_ID);
  expect(r.error).toBeNull();

  await openChecklist(page, tb.returnId);
  const steps = page.getByTestId('checklist-steps');
  await expect(steps).toBeVisible({ timeout: 60_000 });
  await expect(steps).toHaveAttribute('data-current', 'deposit');
  await expect(page.getByTestId('checklist-step-condition')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('checklist-step-deposit')).toHaveText(/Deposit decision/);
  await expect(page.getByTestId('checklist-left-jump')).toContainText('Next: choose what happens with the deposit');

  await page.getByTestId('return-deposit-pending_admin_return').click();
  await expect(steps).toHaveAttribute('data-current', 'none');
  await page.getByTestId('return-complete-button').click();
  await expect(page.getByTestId('return-done')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('return-done-deposit')).toHaveText('A manager sends the deposit back to the guest.');
  await noSidewaysScroll(page);
});

test('a job opened from Today goes back to Today', async ({ page }) => {
  const { data, error } = await db.from('checklist_instances').select('id')
    .eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('checklist_type', 'cleaning').limit(1);
  expect(error).toBeNull();
  const cleaningId = (data ?? [])[0]?.id as string | undefined;
  test.skip(!cleaningId, 'the demo company has no cleaning checklist template');
  await openChecklist(page, cleaningId!, '?from=today');
  await expect(page.getByText('Back to Today').first()).toBeVisible({ timeout: 60_000 });
  // The signed-in demo user is a manager: no "this job isn't yours" notice.
  await expect(page.getByTestId('job-not-yours')).toHaveCount(0);
});

test('a cancelled booking keeps a short steps bar', async ({ page }) => {
  const u = await db.from('bookings').update({ status: 'cancelled' }).eq('id', cancelled.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${cancelled.bookingId}`);
  const bar = page.getByTestId('booking-steps');
  await expect(bar).toBeVisible({ timeout: 60_000 });
  await expect(bar).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('step-cancelled')).toHaveAttribute('data-state', 'done');
  // Nothing was paid on this test booking: nothing to refund, so no next-action button.
  await expect(page.getByTestId('step-refundGuest')).toHaveAttribute('data-state', 'skip');
  await expect(page.getByTestId('step-handover')).toHaveCount(0);
  await expect(page.getByTestId('booking-next-action')).toHaveCount(0);
  await noSidewaysScroll(page);
});

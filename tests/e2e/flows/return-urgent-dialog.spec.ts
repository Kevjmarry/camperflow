import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareReturnForCompletion, type TestBooking } from '../fixtures/checklist-data';

// Return checklist with an urgent problem on it (Kevin 2027-01-02). The dialog used to ask "Notify
// management now?" with two buttons, "Notify now" and "Log for follow-up", that did the same thing:
// finish the return. Managers are already told by push when a problem is flagged, so the dialog now
// says that and has one button, "Finish return". Makes its own booking in the demo company and
// deletes it afterwards; the flag is set on the checklist item only (no van problem is created).

const LOCALE = 'en';
const TITLE = `E2E urgent ${Date.now().toString(36)}`;

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  await prepareReturnForCompletion(db, tb);
  const { data: items, error } = await db.from('checklist_instance_items').select('id').eq('instance_id', tb.returnId).limit(1);
  if (error) throw error;
  expect(items?.length, 'the test return checklist has items').toBe(1);
  const flag = await db.from('checklist_instance_items')
    .update({ issue_flag: true, issue_blocking: true, issue_title: TITLE })
    .eq('id', items![0].id).eq('instance_id', tb.returnId);
  expect(flag.error, JSON.stringify(flag.error)).toBeNull();
});

test.afterAll(async () => {
  if (!db || !tb) return;
  // Nothing should have been made from the flag, but remove anything tied to this checklist first.
  await db.from('vehicle_issues').delete().eq('company_id', DEMO_COMPANY_ID).eq('source_checklist_instance_id', tb.returnId);
  await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('return with an urgent problem: one honest button that finishes the return', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/checklists/${tb.returnId}`);
  const finish = page.getByTestId('return-complete-button');
  await expect(finish).toBeVisible({ timeout: 60_000 });
  // Nothing is missing, and the page has finished loading (a click while the equipment list loads does nothing).
  await expect(page.getByTestId('checklist-finish-bar')).toHaveAttribute('data-left', '0', { timeout: 30_000 });
  await page.waitForLoadState('networkidle').catch(() => {});

  const dialog = page.getByTestId('return-urgent-dialog');
  await expect(async () => {
    if (!(await dialog.isVisible())) await finish.click();
    await expect(dialog).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(dialog).toContainText(TITLE);
  await expect(dialog).toContainText('Managers are notified when a problem is flagged');
  await expect(dialog).not.toContainText('Notify now');
  await expect(dialog).not.toContainText('Log for follow-up');
  await expect(dialog.getByRole('button')).toHaveCount(1);
  const go = dialog.getByTestId('return-urgent-finish');
  await expect(go).toHaveText('Finish return');
  // The dialog fits the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  await go.click();
  await expect(page.getByTestId('return-done')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const { data } = await db.from('checklist_instances').select('status').eq('id', tb.returnId).eq('company_id', DEMO_COMPANY_ID).single();
    return data?.status;
  }, { timeout: 30_000 }).toBe('completed');
});

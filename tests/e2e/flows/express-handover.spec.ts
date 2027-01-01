import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareHandoverForCompletion, type TestBooking } from '../fixtures/checklist-data';

// Express handover on a throwaway demo-company booking. Vehicle data, photo, office
// checks and keys/documents are filled in; the inspection (audit) rows are left unticked.
//   - a normal completion is refused (inspection incomplete);
//   - express without a reason is refused;
//   - express with a reason completes: booking on_rent, rows still unticked, reason saved.

const LOCALE = 'en';
const REASON = 'E2E: returning customer, same vehicle as last trip';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  await prepareHandoverForCompletion(db, tb, { skipAudit: true });
  console.log(`[e2e] express-handover booking ${tb.bookingNumber} (${tb.bookingId}) in demo company ${DEMO_COMPANY_ID}`);
});

async function openChecklist(page: Page) {
  await page.goto(`/${LOCALE}/staff/checklists/${tb.handoverId}`);
  // Express handover sits in the "More options" menu (usability plan 2026-12-31).
  await expect(page.getByTestId('handover-more-toggle')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  if ((await page.getByTestId('handover-more-menu').getAttribute('open')) === null) await page.getByTestId('handover-more-toggle').click();
  await expect(page.getByTestId('express-handover')).toBeVisible();
}

async function handoverStatus(): Promise<string> {
  const { data, error } = await db
    .from('checklist_instances')
    .select('status')
    .eq('id', tb.handoverId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  return data.status;
}

async function booking() {
  const { data, error } = await db
    .from('bookings')
    .select('status, staff_metadata')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  return data as { status: string; staff_metadata: { handover_express?: { reason?: string; recorded_by?: string | null } } | null };
}

test('normal completion is refused while the inspection rows are unticked', async ({ page }) => {
  await openChecklist(page);
  await page.getByTestId('handover-complete-button').click();
  await expect(page.getByText('All audit items, vehicle data, photo evidence', { exact: false })).toBeVisible();
  await page.waitForTimeout(2_000);
  expect(await handoverStatus()).not.toBe('completed');
});

test('express without a reason is refused', async ({ page }) => {
  await openChecklist(page);
  await page.getByTestId('express-handover-switch').check();
  await expect(page.getByTestId('express-handover-reason')).toBeVisible();
  await page.getByTestId('handover-complete-button').click();
  await expect(page.getByText('Enter a reason for the express handover before completing.')).toBeVisible();
  await page.waitForTimeout(2_000);
  expect(await handoverStatus()).not.toBe('completed');
});

test('express with a reason completes and records it; inspection rows stay unticked', async ({ page }) => {
  await openChecklist(page);
  await page.getByTestId('express-handover-switch').check();
  await page.getByTestId('express-handover-reason').fill(REASON);
  await page.getByTestId('handover-complete-button').click();

  await expect.poll(handoverStatus, { timeout: 30_000 }).toBe('completed');
  await expect.poll(async () => (await booking()).status, { timeout: 30_000 }).toBe('on_rent');
  const b = await booking();
  expect(b.staff_metadata?.handover_express?.reason).toBe(REASON);
  expect(b.staff_metadata?.handover_express?.recorded_by).toBeTruthy();

  const { data: items, error } = await db
    .from('checklist_instance_items')
    .select('checked, template:checklist_template_items!template_item_id(ui_section)')
    .eq('instance_id', tb.handoverId);
  expect(error).toBeNull();
  const audit = (items ?? []).filter(
    (i) => (i.template as unknown as { ui_section: string } | null)?.ui_section === 'checklist_actions',
  );
  expect(audit.length).toBeGreaterThan(0);
  expect(audit.every((i) => !i.checked), 'express must not tick the skipped inspection rows').toBe(true);
});

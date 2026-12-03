import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareHandoverForCompletion, type TestBooking } from '../fixtures/checklist-data';

// PR #2 — fix/handover-stage-unification. 'pickup' and 'handover' are the same
// handover stage. Uses a pickup-type checklist on a throwaway demo-company booking:
//   - ticking every row never auto-completes it (D2: explicit button only);
//   - the Complete button completes it and moves the booking to on_rent.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  console.log(`[e2e] test booking ${tb.bookingNumber} (${tb.bookingId}, ${tb.handoverType}) in demo company ${DEMO_COMPANY_ID}`);
});

async function openChecklist(page: Page, instanceId: string) {
  await page.goto(`/${LOCALE}/staff/checklists/${instanceId}`);
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

async function instanceStatus(id: string): Promise<string> {
  const { data, error } = await db
    .from('checklist_instances')
    .select('status')
    .eq('id', id)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  return data.status;
}

async function bookingStatus(): Promise<string> {
  const { data, error } = await db
    .from('bookings')
    .select('status')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  return data.status;
}

test('test booking uses a pickup-type handover checklist', () => {
  expect(tb.handoverType, 'these tests need the handover stage provisioned as type "pickup"').toBe('pickup');
});

test('pickup: ticking every row does not complete it', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const ids = await page
    .locator('[data-testid^="checklist-item-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('checklist-item-', '')));
  for (const id of ids) {
    const input = page.locator(`#check-${id}`);
    if ((await input.count()) && !(await input.isChecked())) await page.locator(`label[for="check-${id}"]`).click();
  }
  for (const id of ids) await expect(page.locator(`#check-${id}`)).toBeChecked();

  await page.waitForTimeout(5_000); // let status syncs and refreshes land
  expect(await instanceStatus(tb.handoverId)).not.toBe('completed');
  await expect(page.getByTestId('handover-complete-button')).toBeVisible();
  expect(await bookingStatus()).toBe('confirmed');
});

test('pickup: Complete button completes it and the booking goes on_rent', async ({ page }) => {
  await prepareHandoverForCompletion(db, tb);
  await openChecklist(page, tb.handoverId);

  await page.getByTestId('handover-complete-button').click();

  await expect.poll(() => instanceStatus(tb.handoverId), { timeout: 30_000 }).toBe('completed');
  await expect.poll(bookingStatus, { timeout: 30_000 }).toBe('on_rent');
});

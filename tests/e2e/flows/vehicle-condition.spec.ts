import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Vehicle condition page (was "Checklists"): one card per vehicle with its open problems, the
// checklists still to do and the last finished ones. Makes one test booking (its handover and
// return checklists show under its vehicle) and deletes it afterwards. Alpine demo companies only.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;
let vehicleId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  const b = await db.from('bookings').select('vehicle_id').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  vehicleId = b.data?.vehicle_id as string;
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('open problems are counted like the database, and a vehicle card lists its checklists to do', async ({ page }) => {
  // Expected count: open flags on this company's booking checklists.
  const flags = await db.from('issue_flags').select('checklist_instance_id').eq('company_id', DEMO_COMPANY_ID).eq('status', 'open');
  const ids = [...new Set((flags.data ?? []).map((f) => f.checklist_instance_id as string | null).filter((x): x is string => !!x))];
  const inst = ids.length
    ? await db.from('checklist_instances').select('id').eq('company_id', DEMO_COMPANY_ID).in('id', ids).not('booking_id', 'is', null)
    : { data: [] as { id: string }[] };
  const withBooking = new Set((inst.data ?? []).map((i) => i.id));
  const expected = (flags.data ?? []).filter((f) => withBooking.has(f.checklist_instance_id as string)).length;

  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Vehicle condition', { timeout: 60_000 });
  await expect(page.getByTestId('condition-summary')).toHaveAttribute('data-issues', String(expected));
  await expect(page.getByTestId('condition-templates')).toBeVisible();

  test.skip(!vehicleId, 'the test booking has no vehicle');
  const card = page.getByTestId(`condition-vehicle-${vehicleId}`);
  await expect(card).toBeVisible();
  await expect(card.getByTestId(`condition-check-${tb.handoverId}`)).toBeVisible();
  await expect(card.getByTestId(`condition-check-${tb.handoverId}`)).toContainText(tb.bookingNumber);

  // A checklist opens from the card.
  await card.getByTestId(`condition-check-${tb.handoverId}`).click();
  await expect(page).toHaveURL(new RegExp(`/staff/checklists/${tb.handoverId}`), { timeout: 60_000 });
});

test('the menu calls the page "Condition"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(`a[href="/${LOCALE}/staff/checklists"]`).filter({ hasText: 'Condition' }).first()).toBeAttached();
});

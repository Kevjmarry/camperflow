import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Checklist typing speed (Kevin 2026-12-24): rows only re-render when their own data changes. This
// guards the risk of that change: a row that did not re-render must still act on the latest page
// state (tick, notes, notes on another row right after), and everything still saves. Throwaway
// booking in the demo company only, deleted afterwards.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('camperflow:install-dismissed', '1'); localStorage.setItem('cf:helper-e2e', '1'); } catch { /* storage blocked */ }
  });
});

async function openChecklist(page: Page) {
  await page.goto(`/${LOCALE}/staff/checklists/${tb.handoverId}`);
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

async function rowIds(page: Page): Promise<string[]> {
  return page.locator('[data-testid^="checklist-item-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('checklist-item-', '')));
}

async function dbItem(id: string) {
  const { data, error } = await db.from('checklist_instance_items').select('checked, notes').eq('id', id).single();
  expect(error).toBeNull();
  return data!;
}

test('typing a note, then using other rows straight away: every row acts on the latest state and saves', async ({ page }) => {
  await openChecklist(page);
  const ids = await rowIds(page);
  const tickable: string[] = [];
  for (const id of ids) {
    const box = page.locator(`#check-${id}`);
    if ((await box.count()) && !(await box.isChecked()) && (await box.isEnabled())) tickable.push(id);
  }
  expect(tickable.length, 'needs 3 tickable rows').toBeGreaterThanOrEqual(3);
  const [a, b, c] = tickable;

  // A long note on row A: many page updates while rows B and C stay as they were.
  const rowA = page.getByTestId(`checklist-item-${a}`);
  // Note and flag sit behind "Problem?" (usability plan 2026-12-31).
  if (await rowA.getByTestId('item-problem-toggle').count()) await rowA.getByTestId('item-problem-toggle').click();
  await rowA.getByTestId('item-notes-toggle').click();
  const noteA = rowA.getByTestId('item-notes-input');
  const textA = `E2E typing A ${Date.now()} ${'x'.repeat(40)}`;
  await noteA.pressSequentially(textA, { delay: 10 });
  await expect(noteA).toHaveValue(textA);

  // Row B was not re-rendered while typing; its tick must still work and save.
  await page.locator(`label[for="check-${b}"]`).click();
  await expect(page.locator(`#check-${b}`)).toBeChecked();
  await expect.poll(async () => (await dbItem(b)).checked, { timeout: 20_000, message: 'tick on row B not saved' }).toBe(true);

  // Notes on row C right after: its own text, not row A's.
  const rowC = page.getByTestId(`checklist-item-${c}`);
  if (await rowC.getByTestId('item-problem-toggle').count()) await rowC.getByTestId('item-problem-toggle').click();
  await rowC.getByTestId('item-notes-toggle').click();
  const noteC = rowC.getByTestId('item-notes-input');
  const textC = `E2E typing C ${Date.now()}`;
  await noteC.fill(textC);
  await expect(noteC).toHaveValue(textC);
  await expect(noteA).toHaveValue(textA);

  // Untick B again after the other changes: the latest state, not the one from before typing.
  await page.locator(`label[for="check-${b}"]`).click();
  await expect(page.locator(`#check-${b}`)).not.toBeChecked();

  await expect.poll(async () => (await dbItem(a)).notes, { timeout: 20_000 }).toBe(textA);
  await expect.poll(async () => (await dbItem(c)).notes, { timeout: 20_000 }).toBe(textC);
  await expect.poll(async () => (await dbItem(b)).checked, { timeout: 20_000 }).toBe(false);

  await page.reload();
  await openChecklist(page);
  await expect(page.getByTestId(`checklist-item-${a}`)).toContainText(textA);
  await expect(page.getByTestId(`checklist-item-${c}`)).toContainText(textC);
  await expect(page.locator(`#check-${b}`)).not.toBeChecked();
});

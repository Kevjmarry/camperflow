import { test, expect, type Page, type Locator } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareReturnForCompletion, type TestBooking } from '../fixtures/checklist-data';

// PR #1 — fix/checklist-save-reliability. Covers the PR's test checklist on a
// mobile viewport, against a throwaway booking in the demo company only.

const LOCALE = 'en';
/** Supabase REST writes to checklist items (ticks and notes) — blocked to simulate failed saves. */
const ITEMS_REST = '**/rest/v1/checklist_instance_items**';
/** A save the server refuses. (A save that gets no answer is now kept on the device: offline-checklist.spec.ts.) */
const REFUSED = { status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'e2e: save refused', code: 'XX000' }) };

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  console.log(`[e2e] test booking ${tb.bookingNumber} (${tb.bookingId}) in demo company ${DEMO_COMPANY_ID}`);
});

// ── helpers ──────────────────────────────────────────────────────────────────

async function openChecklist(page: Page, instanceId: string) {
  await page.goto(`/${LOCALE}/staff/checklists/${instanceId}`);
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  // Clicking before React hydrates is a no-op; wait for the dev server to settle.
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

/** Ids of all item rows on the page, in display order. */
async function allItemIds(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid^="checklist-item-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('checklist-item-', '')));
}

/** Ids of unchecked, editable items on the page, in display order. */
async function uncheckedItemIds(page: Page): Promise<string[]> {
  const ids = await allItemIds(page);
  const out: string[] = [];
  for (const id of ids) {
    const input = page.locator(`#check-${id}`);
    if ((await input.count()) && !(await input.isChecked())) out.push(id);
  }
  return out;
}

const itemRoot = (page: Page, id: string): Locator => page.getByTestId(`checklist-item-${id}`);
const tick = (page: Page, id: string) => page.locator(`label[for="check-${id}"]`).click();

async function openNotes(page: Page, id: string): Promise<Locator> {
  const root = itemRoot(page, id);
  // Note and flag sit behind "Problem?" (usability plan 2026-12-31).
  if (await root.getByTestId('item-problem-toggle').count()) await root.getByTestId('item-problem-toggle').click();
  await root.getByTestId('item-notes-toggle').click();
  const input = root.getByTestId('item-notes-input');
  await expect(input).toBeVisible();
  return input;
}

async function dbItems(ids: string[]) {
  const { data, error } = await db.from('checklist_instance_items').select('id, checked, notes').in('id', ids);
  if (error) throw error;
  return new Map((data ?? []).map((r) => [r.id, r]));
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

// ── tests ────────────────────────────────────────────────────────────────────

test('rapid ticks do not flip back after refreshes, and persist after reload', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const unchecked = await uncheckedItemIds(page);
  // The handover-stage checklist has 5 tickable rows (office/vehicle-data items are
  // separate cards). Tick 4 here, rapidly; the 5th is used by the next test. Auto-complete
  // can't fire: office/vehicle-data items are never ticked, so "all checked" stays false.
  expect(unchecked.length, 'handover checklist needs at least 5 tickable rows').toBeGreaterThanOrEqual(5);
  const ids = unchecked.slice(0, 4);

  for (const id of ids) await tick(page, id); // back-to-back, no waiting between taps

  // Each tick triggers router.refresh(); give them all time to land and race.
  await page.waitForTimeout(10_000);
  for (const id of ids) await expect(page.locator(`#check-${id}`), `item ${id} flipped back`).toBeChecked();

  const rows = await dbItems(ids);
  for (const id of ids) expect(rows.get(id)?.checked, `item ${id} not saved`).toBe(true);

  await page.reload();
  await openChecklist(page, tb.handoverId);
  for (const id of ids) await expect(page.locator(`#check-${id}`)).toBeChecked();
});

test('note typed, then another item ticked straight away → note survives reload', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const [noteId] = await allItemIds(page); // notes work on ticked rows too
  const [tickId] = await uncheckedItemIds(page);
  expect(tickId, 'needs one unticked row left by the previous test').toBeTruthy();
  const text = `E2E note ${Date.now()}`;

  const input = await openNotes(page, noteId);
  await input.pressSequentially(text, { delay: 15 });
  await tick(page, tickId); // while the note debounce is still pending

  await expect(page.locator(`#check-${tickId}`)).toBeChecked();
  await expect(input).toHaveValue(text);
  await expect.poll(async () => (await dbItems([noteId])).get(noteId)?.notes, { timeout: 15_000 }).toBe(text);
  // Wait for the tick to be saved too, so the reload can't cut off its request.
  await expect.poll(async () => (await dbItems([tickId])).get(tickId)?.checked, { timeout: 15_000, message: 'tick not saved' }).toBe(true);

  await page.reload();
  await openChecklist(page, tb.handoverId);
  await expect(itemRoot(page, noteId)).toContainText(text);
  await expect(page.locator(`#check-${tickId}`)).toBeChecked();
});

test('blocked save shows "Not saved — Retry", and Retry recovers', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const noteId = (await allItemIds(page))[1];
  const text = `E2E retry ${Date.now()}`;

  await page.route(ITEMS_REST, (route) =>
    route.request().method() === 'PATCH' ? route.fulfill(REFUSED) : route.continue(),
  );
  const input = await openNotes(page, noteId);
  await input.fill(text);

  const notice = itemRoot(page, noteId).getByTestId('save-error-notice');
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await expect(notice).toContainText('Not saved');
  await expect(input).toHaveValue(text); // typed text is kept, not wiped
  expect((await dbItems([noteId])).get(noteId)?.notes ?? null).not.toBe(text);

  await page.unroute(ITEMS_REST);
  await notice.getByRole('button', { name: 'Retry' }).click();
  await expect(notice).toBeHidden({ timeout: 10_000 });
  await expect.poll(async () => (await dbItems([noteId])).get(noteId)?.notes).toBe(text);

  await page.reload();
  await openChecklist(page, tb.handoverId);
  await expect(itemRoot(page, noteId)).toContainText(text);
});

test('Complete with a failing save → warning modal (Cancel, then Retry and complete)', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const noteId = (await allItemIds(page))[2];
  const text = `E2E modal ${Date.now()}`;

  await page.route(ITEMS_REST, (route) =>
    route.request().method() === 'PATCH' ? route.fulfill(REFUSED) : route.continue(),
  );
  const input = await openNotes(page, noteId);
  await input.fill(text);
  await expect(itemRoot(page, noteId).getByTestId('save-error-notice')).toBeVisible({ timeout: 10_000 });

  // 1) Cancel
  await page.getByTestId('handover-complete-button').click();
  const modal = page.getByTestId('unsaved-changes-modal');
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await expect(modal.getByRole('button', { name: 'Retry and complete' })).toBeVisible();
  await expect(modal.getByRole('button', { name: /Complete anyway/ })).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).toBeHidden();
  expect(await instanceStatus(tb.handoverId)).not.toBe('completed');

  // 2) Retry and complete — save recovers, then normal completion validation runs.
  await page.unroute(ITEMS_REST);
  await page.getByTestId('handover-complete-button').click();
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await modal.getByRole('button', { name: 'Retry and complete' }).click();
  await expect(modal).toBeHidden({ timeout: 15_000 });
  await expect(itemRoot(page, noteId).getByTestId('save-error-notice')).toBeHidden();
  await expect.poll(async () => (await dbItems([noteId])).get(noteId)?.notes).toBe(text);
  // The test handover is deliberately incomplete (no vehicle data/photos), so
  // validation stops it — proving the flow continued past the save warning.
  await expect(page.getByText(/must be completed before handover can be completed/).first()).toBeVisible();
  expect(await instanceStatus(tb.handoverId)).not.toBe('completed');
});

test('return extras toggled quickly survive reload', async ({ page }) => {
  await openChecklist(page, tb.returnId);
  for (const id of tb.extrasIds) {
    await expect(page.locator(`#extras-check-${id}`)).not.toBeChecked();
  }
  for (const id of tb.extrasIds) await page.locator(`label[for="extras-check-${id}"]`).click();

  await page.waitForTimeout(5_000);
  for (const id of tb.extrasIds) await expect(page.locator(`#extras-check-${id}`)).toBeChecked();
  await expect
    .poll(async () => {
      const { data } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).single();
      return [...((data?.staff_metadata?.extras_returned ?? []) as string[])].sort();
    })
    .toEqual([...tb.extrasIds].sort());

  await page.reload();
  await openChecklist(page, tb.returnId);
  for (const id of tb.extrasIds) await expect(page.locator(`#extras-check-${id}`)).toBeChecked();
});

test('Complete anyway → completes and writes an activity-log entry naming the unsaved field', async ({ page }) => {
  await prepareReturnForCompletion(db, tb);
  await openChecklist(page, tb.returnId);

  const firstItemId = (await page.locator('[data-testid^="checklist-item-"]').first().getAttribute('data-testid'))!
    .replace('checklist-item-', '');

  await page.route(ITEMS_REST, (route) =>
    route.request().method() === 'PATCH' ? route.fulfill(REFUSED) : route.continue(),
  );
  const input = await openNotes(page, firstItemId);
  await input.fill(`E2E unsaved ${Date.now()}`);
  await expect(itemRoot(page, firstItemId).getByTestId('save-error-notice')).toBeVisible({ timeout: 10_000 });

  await page.getByTestId('return-complete-button').click();
  const modal = page.getByTestId('unsaved-changes-modal');
  await expect(modal).toBeVisible({ timeout: 15_000 });
  await modal.getByRole('button', { name: /Complete anyway/ }).click();

  await expect.poll(() => instanceStatus(tb.returnId), { timeout: 30_000 }).toBe('completed');
  await expect
    .poll(
      async () => {
        const { data } = await db
          .from('checklist_completion_activity')
          .select('note_text')
          .eq('checklist_instance_id', tb.returnId)
          .eq('kind', 'note');
        return (data ?? []).map((r) => r.note_text as string);
      },
      { timeout: 30_000 },
    )
    .toContainEqual(expect.stringMatching(/^Completed with 1 unsaved change: Note on "/));
});

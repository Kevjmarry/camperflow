import { test, expect, type Page, type Locator } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareReturnForCompletion, type TestBooking } from '../fixtures/checklist-data';

// Offline checklists (lib/offline/outbox.ts): with no connection, or a connection that
// doesn't answer, ticks, notes and photos stay on the tablet and are sent when it is back.
// Completing waits until everything is sent. Throwaway booking in the demo company only.

const LOCALE = 'en';
const ITEMS_REST = '**/rest/v1/checklist_instance_items**';
const STORAGE_UPLOAD = '**/storage/v1/object/**';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  console.log(`[e2e] offline test booking ${tb.bookingNumber} (${tb.bookingId}) in demo company ${DEMO_COMPANY_ID}`);
});

async function openChecklist(page: Page, instanceId: string) {
  await page.goto(`/${LOCALE}/staff/checklists/${instanceId}`);
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

async function uncheckedItemIds(page: Page): Promise<string[]> {
  const ids = await page
    .locator('[data-testid^="checklist-item-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('checklist-item-', '')));
  const out: string[] = [];
  for (const id of ids) {
    const input = page.locator(`#check-${id}`);
    if ((await input.count()) && !(await input.isChecked())) out.push(id);
  }
  return out;
}

const itemRoot = (page: Page, id: string): Locator => page.getByTestId(`checklist-item-${id}`);
const tick = (page: Page, id: string) => page.locator(`label[for="check-${id}"]`).click();

async function dbItems(ids: string[]) {
  const { data, error } = await db.from('checklist_instance_items').select('id, checked, notes').in('id', ids);
  if (error) throw error;
  return new Map((data ?? []).map((r) => [r.id, r]));
}

async function instanceStatus(id: string): Promise<string> {
  const { data, error } = await db.from('checklist_instances').select('status').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  return data.status;
}

test('no connection: ticks and notes stay, are kept on the device and are sent when it is back', async ({ page, context }) => {
  await openChecklist(page, tb.handoverId);
  const [tickId, noteId] = await uncheckedItemIds(page);
  expect(noteId, 'needs two unticked rows').toBeTruthy();
  const text = `E2E offline ${Date.now()}`;

  await context.setOffline(true);
  await tick(page, tickId);
  // Note and flag sit behind "Problem?" (usability plan 2026-12-31).
  if (await itemRoot(page, noteId).getByTestId('item-problem-toggle').count()) await itemRoot(page, noteId).getByTestId('item-problem-toggle').click();
  await itemRoot(page, noteId).getByTestId('item-notes-toggle').click();
  const input = itemRoot(page, noteId).getByTestId('item-notes-input');
  await input.fill(text);
  await input.blur();

  const bar = page.getByTestId('offline-sync-bar');
  await expect(bar).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2_000);
  // Not undone, not locked, and nothing reached the server yet.
  await expect(page.locator(`#check-${tickId}`)).toBeChecked();
  await expect(page.locator(`#check-${noteId}`)).toBeEnabled();
  const before = await dbItems([tickId, noteId]);
  expect(before.get(tickId)?.checked).toBeFalsy();
  expect(before.get(noteId)?.notes ?? '').not.toBe(text);

  await context.setOffline(false);
  await expect(bar).toBeHidden({ timeout: 45_000 });
  await expect.poll(async () => (await dbItems([tickId])).get(tickId)?.checked, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await dbItems([noteId])).get(noteId)?.notes, { timeout: 15_000 }).toBe(text);

  await page.reload();
  await openChecklist(page, tb.handoverId);
  await expect(page.locator(`#check-${tickId}`)).toBeChecked();
  await expect(itemRoot(page, noteId)).toContainText(text);
});

test('a connection that does not answer: the change still shows after a reload, then is sent', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const [tickId] = await uncheckedItemIds(page);
  expect(tickId, 'needs one unticked row').toBeTruthy();

  await page.route(ITEMS_REST, (route) => (route.request().method() === 'PATCH' ? route.abort('timedout') : route.continue()));
  await tick(page, tickId);
  const bar = page.getByTestId('offline-sync-bar');
  await expect(bar).toBeVisible({ timeout: 20_000 });

  await page.reload();
  await openChecklist(page, tb.handoverId);
  await expect(page.locator(`#check-${tickId}`)).toBeChecked();
  await expect(bar).toBeVisible();
  expect((await dbItems([tickId])).get(tickId)?.checked).toBeFalsy();

  await page.unroute(ITEMS_REST);
  await expect(bar).toBeHidden({ timeout: 45_000 });
  await expect.poll(async () => (await dbItems([tickId])).get(tickId)?.checked, { timeout: 15_000 }).toBe(true);
});

test('a photo taken with no upload connection shows at once and is uploaded later', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  await page.route(STORAGE_UPLOAD, (route) => (route.request().method() === 'POST' ? route.abort('failed') : route.continue()));

  await page.getByTestId('evidence-gallery-general').first().setInputFiles({ name: 'van.png', mimeType: 'image/png', buffer: PNG });
  const bar = page.getByTestId('offline-sync-bar');
  await expect(bar).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('img[src^="blob:"]').first()).toBeVisible();

  await page.unroute(STORAGE_UPLOAD);
  await expect(bar).toBeHidden({ timeout: 60_000 });
  await expect
    .poll(async () => {
      const { data } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
      const general = (data?.staff_metadata?.handover_evidence_photos?.general ?? []) as Array<{ path: string } | string>;
      return general.length;
    }, { timeout: 15_000 })
    .toBe(1);
  const { data } = await db.from('bookings').select('staff_metadata').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const first = (data?.staff_metadata?.handover_evidence_photos?.general ?? [])[0] as { path: string } | string;
  const path = typeof first === 'string' ? first : first.path;
  const { error } = await db.storage.from('checklist-evidence').download(path);
  expect(error, 'uploaded photo is in storage').toBeNull();
});

test('Complete with changes still on the device waits, then finishes by itself when they are sent', async ({ page }) => {
  await prepareReturnForCompletion(db, tb);
  await openChecklist(page, tb.returnId);
  const firstItemId = (await page.locator('[data-testid^="checklist-item-"]').first().getAttribute('data-testid'))!
    .replace('checklist-item-', '');

  await page.route(ITEMS_REST, (route) => (route.request().method() === 'PATCH' ? route.abort('failed') : route.continue()));
  if (await itemRoot(page, firstItemId).getByTestId('item-problem-toggle').count()) await itemRoot(page, firstItemId).getByTestId('item-problem-toggle').click();
  await itemRoot(page, firstItemId).getByTestId('item-notes-toggle').click();
  const input = itemRoot(page, firstItemId).getByTestId('item-notes-input');
  await input.fill(`E2E offline complete ${Date.now()}`);
  await input.blur();
  await expect(page.getByTestId('offline-sync-bar')).toBeVisible({ timeout: 20_000 });

  await page.getByTestId('return-complete-button').click();
  await expect(page.getByTestId('offline-hold')).toBeVisible({ timeout: 30_000 });
  expect(await instanceStatus(tb.returnId)).not.toBe('completed');

  await page.unroute(ITEMS_REST);
  await expect.poll(() => instanceStatus(tb.returnId), { timeout: 60_000 }).toBe('completed');
});

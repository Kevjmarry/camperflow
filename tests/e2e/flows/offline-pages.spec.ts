import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Offline pages (public/sw.js, OfflinePagesSync): Operations and the handover / return
// checklists due soon are saved on the device ahead of time and open with no connection;
// other pages show the offline page with the saved checklists. Saved pages belong to one
// user. Throwaway booking (pickup in ~20 h) in the demo company only.

const LOCALE = 'en';
const PAGES_CACHE = 'camperflow-pages-v1';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const pickupAt = new Date(Date.now() + 20 * 3600_000);
  tb = await createTestBooking(db, { pickupAt, returnAt: new Date(pickupAt.getTime() + 4 * 86_400_000) });
  console.log(`[e2e] offline-pages booking ${tb.bookingNumber} (${tb.bookingId}) in demo company ${DEMO_COMPANY_ID}`);
});

async function serviceWorkerControls(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 20_000))]);
    if (!reg) return false;
    for (let i = 0; i < 40 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 250));
    return !!navigator.serviceWorker.controller;
  });
}

async function savedPaths(page: Page): Promise<string[]> {
  return page.evaluate(async (name) => {
    const cache = await caches.open(name);
    return (await cache.keys()).map((r) => new URL(r.url).pathname);
  }, PAGES_CACHE);
}

const checklistPath = () => `/${LOCALE}/staff/checklists/${tb.handoverId}`;

test('the API lists soon-due checklists of the own company only', async ({ page }) => {
  const res = await page.request.get('/api/staff/offline-checklists');
  expect(res.status()).toBe(200);
  const { checklists } = await res.json();
  const ids = (checklists as { id: string }[]).map((c) => c.id);
  expect(ids).toContain(tb.handoverId);
  const { data } = await db.from('checklist_instances').select('company_id').in('id', ids);
  for (const row of data ?? []) expect(row.company_id).toBe(DEMO_COMPANY_ID);
});

test('Operations saves today\'s checklists ahead; with no connection they open, work and sync later', async ({ page, context }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  test.skip(!(await serviceWorkerControls(page)), 'no service worker in this browser');

  // Saved without ever opening the checklist.
  await expect.poll(() => savedPaths(page), { timeout: 90_000 }).toEqual(
    expect.arrayContaining([`/${LOCALE}/staff/operations`, checklistPath()]),
  );

  await context.setOffline(true);
  await page.goto(checklistPath());
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  const ids = await page
    .locator('[data-testid^="checklist-item-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('checklist-item-', '')));
  let tickId = '';
  for (const id of ids) {
    const input = page.locator(`#check-${id}`);
    if ((await input.count()) && !(await input.isChecked())) { tickId = id; break; }
  }
  expect(tickId, 'needs an unticked row').toBeTruthy();
  await page.locator(`label[for="check-${tickId}"]`).click();
  await expect(page.locator(`#check-${tickId}`)).toBeChecked();
  await expect(page.getByTestId('offline-sync-bar')).toBeVisible({ timeout: 20_000 });

  // A page that isn't saved: the offline page lists the saved checklists.
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const link = page.getByTestId('offline-saved-link').filter({ hasText: 'Handover' }).first();
  await expect(link).toBeVisible({ timeout: 20_000 });
  await page.locator(`a[data-testid="offline-saved-link"][href="${checklistPath()}"]`).click();
  await expect(page.locator(`#check-${tickId}`)).toBeChecked({ timeout: 60_000 }); // waiting change still shown

  await context.setOffline(false);
  await expect(page.getByTestId('offline-sync-bar')).toBeHidden({ timeout: 60_000 });
  await expect
    .poll(async () => {
      const { data } = await db.from('checklist_instance_items').select('checked').eq('id', tickId).single();
      return data?.checked;
    }, { timeout: 15_000 })
    .toBe(true);
});

test('saved pages belong to one user: another sign-in or a sign-out removes them', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists/${tb.handoverId}`);
  test.skip(!(await serviceWorkerControls(page)), 'no service worker in this browser');
  await expect.poll(() => savedPaths(page), { timeout: 60_000 }).toContain(checklistPath());

  // Another user signs in on this device.
  await page.evaluate(() => navigator.serviceWorker.controller!.postMessage({ type: 'cf-identity', userId: '00000000-0000-4000-8000-000000000000' }));
  await expect.poll(() => savedPaths(page), { timeout: 15_000 }).not.toContain(checklistPath());

  // Back as the demo user: saved again when opened.
  await page.reload();
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect.poll(() => savedPaths(page), { timeout: 60_000 }).toContain(checklistPath());

  // Sign-out clears them (same call as the sign-out buttons, without ending the test session).
  await page.evaluate(() => navigator.serviceWorker.controller!.postMessage({ type: 'cf-clear' }));
  await expect.poll(() => savedPaths(page), { timeout: 15_000 }).toEqual([]);
});

import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Today list on Operations (usability audit PR 2, Kevin 2026-12-31): the day's handovers and returns
// in time order, each with one button straight into its checklist; open guest messages link to their
// booking; new requests and office jobs are one line each; tomorrow / on rent / calendar jump to their
// tiles. Phones: no Card / List switch and no "comfortable" prep-window rows. Demo companies only;
// the two test bookings (today, company clock) are deleted afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
let db: SupabaseClient;
let handover: TestBooking | null = null;
let ret: TestBooking | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const now = await companyNowMs(db);
  const day = new Date(now);
  const noon = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12); // same UTC date as the company clock
  // A pickup later today (confirmed) and a return later today (on rent). No vehicle is needed for checklists.
  handover = await createTestBooking(db, { pickupAt: new Date(noon + 9 * 3_600_000), returnAt: new Date(noon + 6 * 86_400_000) }, 'confirmed').catch(() => null);
  ret = await createTestBooking(db, { pickupAt: new Date(noon - 4 * 86_400_000), returnAt: new Date(noon + 10 * 3_600_000) }, 'on_rent').catch(() => null);
});

test.afterAll(async () => {
  if (!db) return;
  const ids = [handover, ret].filter(Boolean).map((b) => b!.bookingId);
  if (ids.length) await db.from('bookings').delete().in('id', ids).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

async function flag(bookingId: string): Promise<string | null> {
  const { data } = await db.from('ops_bookings').select('ops_flag').eq('company_id', DEMO_COMPANY_ID).eq('id', bookingId).maybeSingle();
  return (data?.ops_flag as string | null) ?? null;
}

test('Today comes first on Operations, above the tiles, and fits the screen', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const today = page.getByTestId('ops-today');
  await expect(today).toBeVisible({ timeout: 60_000 });
  await expect(today.getByRole('heading', { level: 2 })).toHaveText('Today');
  const yToday = (await today.boundingBox())!.y;
  for (const id of ['#ops-section-todo', '#ops-section-next-up', '#ops-section-on-rent']) {
    const box = await page.locator(id).boundingBox();
    if (box) expect(yToday).toBeLessThan(box.y);
  }
  // The jump links point at their tiles.
  await expect(today.getByTestId('ops-today-on-rent')).toHaveAttribute('href', '#ops-section-on-rent');
  await expect(today.getByTestId('ops-today-tomorrow')).toHaveAttribute('href', '#ops-section-next-up');
  await expect(today.getByTestId('ops-today-calendar')).toHaveAttribute('href', '#ops-section-timeline');
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
});

test("today's handover has a Start handover button that opens its checklist", async ({ page }) => {
  test.skip(!handover, 'no test booking could be created today (demo fleet busy)');
  test.skip((await flag(handover!.bookingId)) !== 'pickup_today', 'the company clock does not count this pickup as today');
  await page.goto(`/${LOCALE}/staff/operations`);
  const row = page.getByTestId('ops-today-handover').filter({ hasText: handover!.bookingNumber });
  await expect(row).toBeVisible({ timeout: 60_000 });
  const go = row.getByTestId('ops-today-go');
  await expect(go).toHaveText(/Start handover|Continue handover/);
  await expect(go).toHaveAttribute('href', `/${LOCALE}/staff/checklists/${handover!.handoverId}?from=booking`);
  await go.click();
  await expect(page).toHaveURL(new RegExp(`/staff/checklists/${handover!.handoverId}`), { timeout: 60_000 });
});

test("today's return has a Start return button that opens the return checklist", async ({ page }) => {
  test.skip(!ret, 'no test booking could be created today (demo fleet busy)');
  test.skip(!['return_today', 'overdue_return'].includes((await flag(ret!.bookingId)) ?? ''), 'the company clock does not count this return as today');
  await page.goto(`/${LOCALE}/staff/operations`);
  const row = page.getByTestId('ops-today-return').filter({ hasText: 'E2E Test Customer' }).filter({ has: page.locator(`a[href*="${ret!.returnId}"]`) });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row.getByTestId('ops-today-go')).toHaveText('Start return');
  await expect(row.getByTestId('ops-today-go')).toHaveAttribute('href', `/${LOCALE}/staff/checklists/${ret!.returnId}?from=booking`);
});

test('rows are in time order, and guest messages and cleaning jobs open their page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const today = page.getByTestId('ops-today');
  await expect(today).toBeVisible({ timeout: 60_000 });
  // Sorted by the full time (an overdue return or a row after midnight still lands in its place).
  const times = await today.locator('[data-testid="ops-today-handover"], [data-testid="ops-today-return"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-at') ?? ''));
  expect([...times].sort()).toEqual(times);
  for (const r of await today.getByTestId('ops-today-report').all()) {
    await expect(r.getByTestId('ops-today-go')).toHaveAttribute('href', new RegExp(`^/${LOCALE}/staff/bookings/[0-9a-f-]{36}$`));
  }
  for (const r of await today.getByTestId('ops-today-clean').all()) {
    await expect(r.getByTestId('ops-today-go')).toHaveAttribute('href', new RegExp(`^/${LOCALE}/staff/checklists/[0-9a-f-]{36}\\?from=booking$`));
  }
  // New requests and office jobs: one line each, when there are any.
  const req = today.getByTestId('ops-today-requests');
  if (await req.count()) await expect(req).toHaveAttribute('href', `/${LOCALE}/staff/requests`);
  const office = today.getByTestId('ops-today-office');
  if (await office.count()) await expect(office).toHaveAttribute('href', '#ops-section-todo');
});

test('phones: no Card / List switch, and on-rent cards skip "comfortable" prep windows', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, 'Phone layout only');
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByTestId('ops-today')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('next-up-view-switch')).toBeHidden();
  await expect(page.locator('#ops-section-on-rent .on-rent-mobile-only').filter({ hasText: 'Comfortable' })).toHaveCount(0);
});

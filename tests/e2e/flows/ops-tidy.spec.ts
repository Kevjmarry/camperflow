import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Operations page tidy-up: sections in action order (missed handovers → next up → reminders →
// attention → on rent → timeline), "On rent now" shows 5 rows until "Show all", far-away returns
// show the date with its year instead of "(in 1500d)". Alpine demo company only; the 6 on-rent
// test bookings (far future, one week apart) are deleted afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
let db: SupabaseClient;
const created: TestBooking[] = [];

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  for (let i = 0; i < 6; i++) {
    const pickupAt = new Date(Date.UTC(2032, 0, 1) + i * 10 * 86_400_000);
    const returnAt = new Date(pickupAt.getTime() + 5 * 86_400_000);
    created.push(await createTestBooking(db, { pickupAt, returnAt }, 'on_rent'));
  }
});

test.afterAll(async () => {
  if (!db || !created.length) return;
  await db.from('bookings').delete().in('id', created.map((b) => b.bookingId)).eq('company_id', DEMO_COMPANY_ID);
});

test('sections are in action order, with the timeline last', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('#ops-section-on-rent')).toBeVisible({ timeout: 60_000 });
  const ids = await page.locator('[id^="ops-section-"]').evaluateAll((els) => els.map((e) => e.id));
  const order = ['ops-section-next-up', 'ops-section-reminders', 'ops-section-on-rent', 'ops-section-timeline'];
  const positions = order.map((id) => ids.indexOf(id));
  expect(positions.every((p) => p >= 0)).toBe(true);
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  const missed = ids.indexOf('ops-section-missed-handovers');
  if (missed >= 0) expect(missed).toBeLessThan(positions[0]);
});

test('"On rent now" shows 5 rows until Show all; far-away returns show the year, not "in Nd"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const section = page.locator('#ops-section-on-rent');
  const rows = section.locator('[data-testid^="on-rent-row-"]');
  await expect(rows).toHaveCount(5, { timeout: 60_000 });
  const more = section.getByTestId('on-rent-show-all');
  await expect(more).toHaveText(/^Show all \(\d+\)$/);

  await more.click();
  for (const b of created) await expect(section.getByTestId(`on-rent-row-${b.bookingId}`)).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(6);
  const last = section.getByTestId(`on-rent-row-${created[created.length - 1].bookingId}`);
  await expect(last).toContainText('2032');
  await expect(last).not.toContainText(/\(in \d+d\)/);

  await expect(more).toHaveText('Show fewer');
  await more.click();
  await expect(rows).toHaveCount(5);
});

test('the Card / List switch sits with the "next up" section (wide screens; hidden on phones)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const sw = page.locator('#ops-section-next-up').getByTestId('next-up-view-switch');
  if ((page.viewportSize()?.width ?? 0) < 768) { await expect(sw).toBeAttached({ timeout: 60_000 }); await expect(sw).toBeHidden(); return; } // usability audit 2026-12-31
  await expect(sw).toBeVisible({ timeout: 60_000 });
});

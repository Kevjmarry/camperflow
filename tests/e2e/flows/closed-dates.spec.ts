import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, companyYear, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { planClosed, blockDays, rangeTimes, CLOSED_LABEL } from '../../../lib/booking/closedDays';

// Closed dates per vehicle (Kevin 2026-12-08): the season calendar's "Closed dates" mode saves
// days as the vehicle's blocked periods (manual, label "Closed"), which the widget, booking
// requests and the timeline already respect. Demo companies only: dates 5 years ahead, the
// test's blocks are deleted afterwards.

const LOCALE = 'en';
let Y = new Date().getFullYear() + 5; // set from the company's (frozen demo) year in beforeAll
const day = (md: string) => `${Y}-${md}`;

let db: SupabaseClient;
let vehicleId = '';

const closedBlocks = async () => (await db.from('vehicle_blocks')
  .select('id, start_at, end_at, label, source_type')
  .eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId).eq('label', CLOSED_LABEL)
  .gte('start_at', `${Y}-01-01`).lt('start_at', `${Y + 1}-01-01`)
  .order('start_at')).data ?? [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  Y = (await companyYear(db)) + 5;
  const { data } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  vehicleId = (data?.[0]?.id as string) ?? '';
});

test.afterAll(async () => {
  for (const b of await closedBlocks()) await db.from('vehicle_blocks').delete().eq('id', b.id).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('planning: closing merges touching days, opening splits, no-ops change nothing', () => {
  const r = (a: string, b: string) => ({ start_date: a, end_date: b });
  expect(planClosed([], '2096-02-05', '2096-02-03', true)).toEqual({ remove: [], add: [r('2096-02-03', '2096-02-05')] });
  expect(planClosed([{ id: 'x', range: r('2096-02-01', '2096-02-02') }], '2096-02-03', '2096-02-05', true))
    .toEqual({ remove: ['x'], add: [r('2096-02-01', '2096-02-05')] });
  expect(planClosed([{ id: 'x', range: r('2096-02-01', '2096-02-10') }], '2096-02-04', '2096-02-05', true)).toEqual({ remove: [], add: [] });
  expect(planClosed([{ id: 'x', range: r('2096-02-01', '2096-02-10') }], '2096-02-04', '2096-02-05', false))
    .toEqual({ remove: ['x'], add: [r('2096-02-01', '2096-02-03'), r('2096-02-06', '2096-02-10')] });
  expect(planClosed([{ id: 'x', range: r('2096-02-01', '2096-02-10') }], '2096-03-01', '2096-03-02', false)).toEqual({ remove: [], add: [] });
  // Day ranges round-trip through block timestamps.
  const t = rangeTimes(r('2096-02-03', '2096-02-05'), 'Europe/Bratislava');
  expect(blockDays(t.startAt, t.endAt, 'Europe/Bratislava')).toEqual(r('2096-02-03', '2096-02-05'));
  // 238: the company's midnight, not the browser's (staff working from another time zone).
  expect(t).toEqual({ startAt: '2096-02-02T23:00:00.000Z', endAt: '2096-02-05T23:00:00.000Z' });
  const summer = rangeTimes(r('2096-07-01', '2096-07-01'), 'Europe/Bratislava');
  expect(summer).toEqual({ startAt: '2096-06-30T22:00:00.000Z', endAt: '2096-07-01T22:00:00.000Z' });
});

test('close days for one vehicle, then open one day again', async ({ page }) => {
  test.skip(!vehicleId, 'no demo vehicle');
  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  await expect(page.getByTestId('season-calendar')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('cal-mode-closed').click();
  await expect(page.getByTestId('cal-closed-hint')).toBeVisible();
  await page.getByTestId('cal-closed-vehicle').selectOption(vehicleId);
  await page.getByTestId('cal-year').selectOption(String(Y));

  await page.getByTestId('cal-brush-close').click();
  await page.getByTestId(`cal-day-${day('02-03')}`).click();
  await page.getByTestId(`cal-day-${day('02-05')}`).click();
  await expect(page.getByTestId('cal-msg')).toHaveText('Closed dates saved', { timeout: 30_000 });
  await expect(page.getByTestId(`cal-day-${day('02-04')}`)).toHaveAttribute('data-closed', '1');
  await expect(page.getByTestId(`cal-day-${day('02-06')}`)).not.toHaveAttribute('data-closed', '1');
  let blocks = await closedBlocks();
  expect(blocks).toHaveLength(1);
  expect(blocks[0].source_type).toBe('manual');

  await page.getByTestId('cal-brush-open').click();
  await page.getByTestId(`cal-day-${day('02-04')}`).click();
  await page.getByTestId(`cal-day-${day('02-04')}`).click();
  await expect(page.getByTestId(`cal-day-${day('02-04')}`)).not.toHaveAttribute('data-closed', '1', { timeout: 30_000 });
  await expect(page.getByTestId(`cal-day-${day('02-03')}`)).toHaveAttribute('data-closed', '1');
  await expect(page.getByTestId(`cal-day-${day('02-05')}`)).toHaveAttribute('data-closed', '1');
  blocks = await closedBlocks();
  expect(blocks).toHaveLength(2);

  // Seasons mode hides the closed-days tools again.
  await page.getByTestId('cal-mode-seasons').click();
  await expect(page.getByTestId('cal-closed-vehicle')).toHaveCount(0);
});

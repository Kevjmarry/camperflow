import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { paint, changedSeasons, type SeasonDates } from '../../../lib/booking/seasonPaint';

// Season calendar (PR B, migration 141): paint days onto seasons in a year view, then save every
// changed season at once. Demo companies only: the two seasons are named "E2E-…-<run>", dated in
// 2096 and deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let a = '';
let b = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).like('name', `E2E-%${RUN}`);
});

test('painting moves days between seasons and merges touching ranges', () => {
  const start: SeasonDates = {
    a: [{ start_date: '2096-05-10', end_date: '2096-05-20' }],
    b: [{ start_date: '2096-06-01', end_date: '2096-06-10' }],
  };
  const p1 = paint(start, 'a', '2096-06-12', '2096-06-05'); // either order
  expect(p1.b).toEqual([{ start_date: '2096-06-01', end_date: '2096-06-04' }]);
  expect(p1.a).toEqual([
    { start_date: '2096-05-10', end_date: '2096-05-20' },
    { start_date: '2096-06-05', end_date: '2096-06-12' },
  ]);
  const p2 = paint(p1, 'a', '2096-05-21', '2096-06-04'); // fills the gap: one range
  expect(p2.a).toEqual([{ start_date: '2096-05-10', end_date: '2096-06-12' }]);
  expect(p2.b).toEqual([]);
  const p3 = paint(p2, null, '2096-05-15', '2096-05-16'); // eraser splits a range
  expect(p3.a).toEqual([
    { start_date: '2096-05-10', end_date: '2096-05-14' },
    { start_date: '2096-05-17', end_date: '2096-06-12' },
  ]);
  expect(changedSeasons(start, start)).toEqual([]);
  expect(changedSeasons(start, p1).sort()).toEqual(['a', 'b']);
});

test('the calendar paints and saves both seasons in one go', async ({ page }) => {
  for (const [name, from, to] of [[`E2E-CalA-${RUN}`, '2096-05-10', '2096-05-20'], [`E2E-CalB-${RUN}`, '2096-06-01', '2096-06-10']]) {
    const { data, error } = await db.rpc('save_rate_season', { p_id: null, p_name: name, p_min_nights: null, p_ranges: [{ start_date: from, end_date: to }] });
    expect(error).toBeNull();
    if (name.includes('CalA')) a = data as string; else b = data as string;
  }

  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  await expect(page.getByTestId('season-calendar')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('cal-year').selectOption('2096');
  await expect(page.getByTestId('cal-day-2096-06-03')).toHaveAttribute('data-season', b);

  // Season A takes 5–12 June (part of B's dates): first and last day.
  await page.getByTestId(`cal-brush-${a}`).click();
  await page.getByTestId('cal-day-2096-06-05').click();
  await page.getByTestId('cal-day-2096-06-12').click();
  await expect(page.getByTestId('cal-day-2096-06-08')).toHaveAttribute('data-season', a);
  await expect(page.getByTestId('cal-day-2096-06-04')).toHaveAttribute('data-season', b);

  // Eraser: 18–20 May belong to no season.
  await page.getByTestId('cal-brush-erase').click();
  await page.getByTestId('cal-day-2096-05-18').click();
  await page.getByTestId('cal-day-2096-05-20').click();
  await expect(page.getByTestId('cal-day-2096-05-19')).toHaveAttribute('data-season', '');

  await page.getByTestId('cal-save').click();
  await expect(page.getByTestId('cal-msg')).toHaveText('Calendar saved');

  const ranges = async (id: string) =>
    (await db.from('rate_season_ranges').select('start_date, end_date').eq('season_id', id).order('start_date')).data;
  expect(await ranges(a)).toEqual([
    { start_date: '2096-05-10', end_date: '2096-05-17' },
    { start_date: '2096-06-05', end_date: '2096-06-12' },
  ]);
  expect(await ranges(b)).toEqual([{ start_date: '2096-06-01', end_date: '2096-06-04' }]);

  // Still there after a reload.
  await page.reload();
  await expect(page.getByTestId('season-calendar')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('cal-year').selectOption('2096');
  await expect(page.getByTestId('cal-day-2096-06-10')).toHaveAttribute('data-season', a);
});

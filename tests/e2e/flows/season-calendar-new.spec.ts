import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Season calendar first (Kevin 2026-12-08): the calendar shows even with no seasons, and the
// "+ New season" brush fills the season form from days picked on the calendar. Demo companies
// only: the season is named "E2E-New-<run>", dated 5 years ahead and deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const NAME = `E2E-New-${RUN}`;
// 5 years ahead of the company's "now": the demo companies are frozen on demo_frozen_date, and the
// calendar's year list runs to that year + 5 (it failed on 2027-01-01 when the real year moved on).
let Y = new Date().getFullYear() + 5;
const day = (md: string) => `${Y}-${md}`;

let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: cs } = await db.from('company_settings').select('demo_frozen_date').eq('id', DEMO_COMPANY_ID).maybeSingle();
  const frozen = (cs as { demo_frozen_date: string | null } | null)?.demo_frozen_date;
  if (frozen) Y = Number(frozen.slice(0, 4)) + 5;
});

test.afterAll(async () => {
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).eq('name', NAME);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('picking days with "+ New season" fills the form and creates the season', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  await expect(page.getByTestId('season-calendar')).toBeVisible({ timeout: 60_000 });
  if (await page.locator('[data-testid^="season-row-"]').count() === 0) {
    await expect(page.getByTestId('cal-hint')).toContainText('first season');
  }
  await page.getByTestId('cal-year').selectOption(String(Y));
  await page.getByTestId('cal-brush-new').click();
  await expect(page.getByTestId('cal-brush-new')).toHaveAttribute('aria-checked', 'true');

  // First range: 2–9 March (picked last day first: either order works).
  await page.getByTestId(`cal-day-${day('03-09')}`).click();
  await page.getByTestId(`cal-day-${day('03-02')}`).click();
  await expect(page.locator('#season_start')).toHaveValue(day('03-02'));
  await expect(page.locator('#season_end')).toHaveValue(day('03-09'));
  // Nothing is painted until the season exists.
  await expect(page.getByTestId(`cal-day-${day('03-05')}`)).toHaveAttribute('data-season', '');

  // A second pick adds a second range.
  await page.getByTestId(`cal-day-${day('03-20')}`).click();
  await page.getByTestId(`cal-day-${day('03-22')}`).click();
  await expect(page.locator('#season_start_1')).toHaveValue(day('03-20'));
  await expect(page.locator('#season_end_1')).toHaveValue(day('03-22'));

  await page.locator('#season_name').fill(NAME);
  await page.getByTestId('season-form').getByRole('button', { name: 'Add season' }).click();

  // The calendar now shows the new season on those days, and not in between.
  await expect(page.getByTestId(`cal-day-${day('03-05')}`)).not.toHaveAttribute('data-season', '', { timeout: 30_000 });
  await expect(page.getByTestId(`cal-day-${day('03-21')}`)).not.toHaveAttribute('data-season', '');
  await expect(page.getByTestId(`cal-day-${day('03-15')}`)).toHaveAttribute('data-season', '');

  const { data: season } = await db.from('rate_seasons').select('id').eq('company_id', DEMO_COMPANY_ID).eq('name', NAME).single();
  const { data: ranges } = await db.from('rate_season_ranges').select('start_date, end_date').eq('season_id', season!.id).order('start_date');
  expect(ranges).toEqual([
    { start_date: day('03-02'), end_date: day('03-09') },
    { start_date: day('03-20'), end_date: day('03-22') },
  ]);
});

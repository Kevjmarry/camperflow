import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// The staff calendar (Kevin 2027-01-02): a click on a date field opens one calendar (Monday first,
// app language) instead of the browser's own. From–to fields share it: click the start, then the
// end. On Check dates and New booking each day shows how many vans are free. Typing a date still
// works. Read-only: nothing is saved (the New booking form is never submitted).

const LOCALE = 'en';
let db: SupabaseClient;
let manager = false;

const pad = (n: number) => String(n).padStart(2, '0');
// Two days in the month after next: far enough that "today" limits never matter.
function stay() {
  const n = new Date();
  const d = new Date(n.getFullYear(), n.getMonth() + 2, 1);
  const ym = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  return { from: `${ym}-10`, to: `${ym}-13`, same: `${ym}-10` };
}

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

// Opened again until it shows: a click before the page is ready is lost.
async function openCalendar(page: Page, field: ReturnType<Page['locator']>) {
  const pop = page.getByTestId('date-pop');
  await expect(async () => {
    if (!(await pop.count())) await field.click({ timeout: 5_000 });
    await expect(pop).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  return pop;
}

async function showMonth(pop: ReturnType<Page['locator']>, day: string) {
  for (let i = 0; i < 6 && !(await pop.getByTestId(`date-pop-day-${day}`).count()); i++) await pop.getByTestId('date-pop-next').click();
  await expect(pop.getByTestId(`date-pop-day-${day}`)).toBeVisible();
}

test('Check dates: one calendar for pickup and return, with free vans on each day; typing still works', async ({ page }) => {
  test.skip(!manager, 'managers only');
  const { from, to } = stay();
  await page.goto(`/${LOCALE}/staff/operations`);
  const box = page.getByTestId('check-dates');
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.getByTestId('check-dates-summary').click();

  const pop = await openCalendar(page, box.getByTestId('check-dates-from'));
  await expect(pop).toHaveAttribute('data-phase', 'start');
  const wide = (page.viewportSize()?.width ?? 0) >= 640;
  await expect(pop.getByTestId('date-pop-month')).toHaveCount(wide ? 2 : 1);
  // Monday first.
  await expect(pop.getByTestId('date-pop-month').first().locator('[aria-hidden="true"]').first()).toHaveText(/^Mon/);

  await showMonth(pop, from);
  // Every coming day says how many vans are free.
  await expect(pop.getByTestId('date-pop-legend')).toBeVisible();
  await expect(pop.getByTestId(`date-pop-day-${from}`)).toHaveAttribute('data-mark', /free|low|none/, { timeout: 30_000 });
  await expect(pop.getByTestId(`date-pop-day-${from}`)).toHaveAttribute('aria-label', /free/);

  // Start, then end: both fields filled, days between shaded, the list answers.
  await pop.getByTestId(`date-pop-day-${from}`).click();
  await expect(box.getByTestId('check-dates-from')).toHaveValue(from);
  await expect(pop).toHaveAttribute('data-phase', 'end');
  await pop.getByTestId(`date-pop-day-${to}`).click();
  await expect(pop).toHaveCount(0);
  await expect(box.getByTestId('check-dates-to')).toHaveValue(to);
  await expect(box.getByTestId('check-dates-count')).toBeVisible({ timeout: 30_000 });

  // Opened from the return field: the stay is shown, and the next click sets the end.
  const again = await openCalendar(page, box.getByTestId('check-dates-to'));
  await expect(again).toHaveAttribute('data-phase', 'end');
  // On a phone screen the calendar opens in the middle, maybe right under the mouse: a day under the
  // mouse is shown as the possible end. Move it away to see the chosen stay.
  await page.mouse.move(0, 0);
  await expect(again.getByTestId(`date-pop-day-${from}`)).toHaveAttribute('data-selected', 'true');
  await expect(again.getByTestId(`date-pop-day-${to}`)).toHaveAttribute('data-selected', 'true');
  await expect(again.locator('[data-in-range="true"]')).toHaveCount(2);
  await expect(again.getByTestId('date-pop-nights')).toHaveText('3 nights');
  // The day of pickup cannot be the return day of a stay (the field's own limit).
  await expect(again.getByTestId(`date-pop-day-${from}`)).toBeDisabled();
  // Nothing spills sideways with the calendar open.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(again).toHaveCount(0);

  // Typing: the calendar steps aside and the typed date is kept.
  await openCalendar(page, box.getByTestId('check-dates-to'));
  const typed = to.slice(0, 8) + '14';
  await box.getByTestId('check-dates-to').fill(typed);
  await expect(page.getByTestId('date-pop')).toHaveCount(0);
  await expect(box.getByTestId('check-dates-to')).toHaveValue(typed);
});

test('New booking: the calendar sets the day and keeps the time', async ({ page }) => {
  test.skip(!manager, 'managers only');
  const { from, to } = stay();
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const pickup = page.locator('input[name="pickup_at"]');
  const ret = page.locator('input[name="return_at"]');
  // The company's usual times fill both fields; a company without them (Alpine Demo B) starts with
  // empty fields, and the calendar then uses 12:00.
  const { data: usual, error } = await db.from('company_settings').select('pickup_time, dropoff_time').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const pickupTime = usual!.pickup_time?.slice(0, 5) ?? '12:00';
  const returnTime = usual!.dropoff_time?.slice(0, 5) ?? '12:00';
  await expect(pickup).toHaveValue(usual!.pickup_time ? new RegExp(`T${pickupTime}$`) : '', { timeout: 60_000 });
  await expect(ret).toHaveValue(usual!.dropoff_time ? new RegExp(`T${returnTime}$`) : '', { timeout: 60_000 });

  const pop = await openCalendar(page, pickup);
  await showMonth(pop, from);
  // All of it is on screen, also on a short laptop screen: Done is at the bottom.
  await expect(pop.getByTestId('date-pop-close')).toBeInViewport({ ratio: 0.95 });
  await pop.getByTestId(`date-pop-day-${from}`).click();
  await expect(pickup).toHaveValue(`${from}T${pickupTime}`);
  await pop.getByTestId(`date-pop-day-${to}`).click();
  await expect(ret).toHaveValue(`${to}T${returnTime}`);
  await expect(pickup).toHaveValue(`${from}T${pickupTime}`);

  // The calendar stays open for the times: each field has its own time box.
  await expect(pop.getByTestId('date-pop-time-from')).toHaveValue(pickupTime);
  await expect(pop.getByTestId('date-pop-time-to')).toHaveValue(returnTime);
  await pop.getByTestId('date-pop-time-to').fill('17:45');
  await expect(ret).toHaveValue(`${to}T17:45`);
  await pop.getByTestId('date-pop-close').click();
  await expect(pop).toHaveCount(0);
  await expect(ret).toHaveValue(`${to}T17:45`);
});

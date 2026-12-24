import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { freeRun } from '../fixtures/widget-days';

// Widget clarity (Epic, 2026-12-21): which dates are chosen is never a guess, and the send button
// is where the form ends.
//  - before any tap: "Tap your pickup day: the shortest stay is chosen for you…";
//  - all-vans timeline: the chosen dates are a solid bar with "May 10 → May 15" in it (pickup and
//    return day both covered), the two day numbers are bold, the month and year stay in the corner;
//  - a line under the legend names the van, both dates and the length;
//  - wide screens: a second send button at the end of the form; phones: not shown.
// Nothing is sent. Demo companies only; settings and test prices are put back.

const LOCALE = 'en';
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const short = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', timeZone: 'UTC' });

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let vehicleIds: string[] = [];
let vehicleNames: Record<string, string> = {};
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
const seededRates: string[] = [];

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id, name').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  if (listed.length) q = q.in('id', listed);
  const { data: v } = await q;
  vehicleIds = (v ?? []).map((r) => r.id as string);
  vehicleNames = Object.fromEntries((v ?? []).map((r) => [r.id as string, r.name as string]));
  expect(vehicleIds.length, 'demo widget needs a vehicle').toBeGreaterThan(0);
  for (const id of vehicleIds) {
    const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', id).is('season_id', null).limit(1);
    if (base?.length) continue;
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: id, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRates.push(r.data!.id as string);
  }
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (seededRates.length) await db.from('vehicle_rates').delete().eq('company_id', DEMO_COMPANY_ID).in('id', seededRates);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('timeline: hint, solid bar with the dates, bold day numbers, month in the corner, chosen line, send button at the end', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the all-vans timeline is the desktop view');
  test.skip(vehicleIds.length < 2, 'the timeline needs 2+ vans in the widget');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const tl = page.getByTestId('widget-timeline');
  await expect(tl).toBeVisible({ timeout: 60_000 });

  await expect(page.getByTestId('widget-pick-start')).toHaveText('Tap your pickup day: the shortest stay is chosen for you. Tap a later day for a longer trip.');
  await expect(page.getByTestId('timeline-month')).toHaveText(/^[A-Za-z]+ \d{4}$/);

  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  const van = vehicleIds[1];
  const from = ahead(20), to = ahead(25);
  await page.locator('#wf-vehicle').selectOption(van);
  await page.locator('#wf-pickup').fill(from);
  await page.locator('#wf-return').fill(to);

  const sel = page.locator(`[data-testid="timeline-selection"][data-vehicle="${van}"]`);
  await expect(sel).toHaveAttribute('data-to', to, { timeout: 15_000 });
  await expect(sel.getByTestId('timeline-selection-text')).toHaveText(`${short(from)} → ${short(to)}`);
  // Solid, and both the pickup and the return day are covered: 6 days of 32 px.
  const box = await sel.boundingBox();
  expect(box!.width).toBeGreaterThan(6 * 32 - 6);
  const bg = await sel.evaluate((el) => getComputedStyle(el).backgroundColor);
  const alpha = Number(/rgba?\([^)]*?,\s*([\d.]+)\)$/.exec(bg)?.[1] ?? (bg.startsWith('rgb(') ? 1 : 0));
  expect(alpha, `solid, not a pale tint: ${bg}`).toBeGreaterThanOrEqual(0.8);
  await expect(page.getByTestId('timeline-day-chosen')).toHaveCount(2);
  // The corner shows the month being looked at, which moved to the chosen dates.
  const month = new Date(`${from}T12:00:00Z`).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const monthBefore = new Date(Date.parse(`${from}T12:00:00Z`) - 5 * 86_400_000).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  // The header names the month in the middle of the view (Cowork 2026-12-23), so up to ~3 weeks on.
  const monthAfter = new Date(Date.parse(`${from}T12:00:00Z`) + 25 * 86_400_000).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  await expect(page.getByTestId('timeline-month')).toHaveText(new RegExp(`^(${month}|${monthBefore}|${monthAfter})$`));
  // Month markers say "March 2027", never "Mar 27"; day numbers are big enough to read (14 px).
  const markers = await page.getByTestId('timeline-month-marker').allTextContents();
  expect(markers.length).toBeGreaterThan(0);
  for (const m of markers) expect(m).toMatch(/^[A-Za-z]+ \d{4}$/);
  await expect(page.getByTestId('timeline-day-number').first()).toHaveCSS('font-size', '14px');
  // Chrome draws the thick custom scrollbar only when scrollbar-color is not set.
  if (test.info().project.name.includes('chromium')) {
    await expect(tl).toHaveCSS('scrollbar-color', 'auto');
  }

  await expect(page.getByTestId('widget-pick-start')).toHaveCount(0);
  const chosen = page.getByTestId('widget-chosen');
  await expect(chosen).toContainText(vehicleNames[van]);
  await expect(chosen).toContainText(short(from));
  await expect(chosen).toContainText(short(to));
  await expect(chosen).toContainText(`${from.slice(0, 4)} → `);
  await expect(chosen).toContainText(/(5 nights|6 days)$/);

  // The direct-link page relies on the sticky summary's send button; the end-of-form button is only
  // for widgets inside a website frame (216, see widget-phone-whatsapp.spec.ts).
  await expect(page.getByTestId('request-submit')).toBeVisible();
  await expect(page.getByTestId('request-submit-end')).toHaveCount(0);
});

test('phone: hint before the first tap; no second send button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleIds[0]}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('widget-pick-start')).toHaveText('Tap your pickup day: the shortest stay is chosen for you. Tap a later day for a longer trip.');
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('request-submit')).toBeVisible();
  await expect(page.getByTestId('request-submit-end')).toBeHidden();
});

// A wrong tap can be undone (Epic 2026-12-21, Kevin 2026-12-23): the "× Clear dates" chip above the
// calendar empties the calendar and the form; tapping the pickup day again clears too.
test('phone: clear chip and a second tap on the pickup day both clear the dates', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleIds[0]}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const run = await freeRun(page);
  const from = run[0];
  const day = (d: string) => page.locator(`[data-testid="widget-day"][data-date="${d}"]`);

  // Pickup tapped (minimum stay chosen), then tapped again: cleared, the start hint is back.
  await day(from).click();
  await expect(page.getByTestId('widget-chosen')).toBeVisible();
  await expect(page.getByTestId('widget-clear-dates')).toContainText('Clear dates');
  await day(from).click();
  await expect(page.getByTestId('widget-chosen')).toBeHidden();
  await expect(page.getByTestId('widget-pick-start')).toBeVisible();
  await expect(page.getByTestId('widget-clear-dates')).toBeHidden();

  // Pickup, a later day, then the chip: calendar and form dates empty.
  await day(from).click();
  // Wait for the minimum-stay return day to reach the form before reading it (a too-early read gave ''
  // and the test tapped the pickup day again, which clears the dates).
  await expect(page.getByTestId('widget-chosen')).toBeVisible();
  await expect(page.locator('#wf-return')).not.toHaveValue('', { timeout: 30_000 });
  const minReturn = await page.locator('#wf-return').inputValue();
  await day(run.find((d) => d > minReturn)!).click();
  await expect(page.getByTestId('widget-chosen')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue(from, { timeout: 30_000 });
  await expect(page.getByTestId('widget-start-again')).toHaveText('Tap another later day to change the return day, or the pickup day to clear.');
  await page.getByTestId('widget-clear-dates').click();
  await expect(page.getByTestId('widget-chosen')).toBeHidden();
  await expect(page.getByTestId('widget-pick-start')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue('');
  await expect(page.locator('#wf-return')).toHaveValue('');

  // A new choice works straight away.
  await day(from).click();
  await expect(page.getByTestId('widget-chosen')).toBeVisible();
});

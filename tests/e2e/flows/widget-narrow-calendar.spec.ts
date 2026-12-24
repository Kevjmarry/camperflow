import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { freeRun } from '../fixtures/widget-days';

// Widget on a phone-width embed (Epic, epicvans.sk van pages at 390 px, 2026-12-17): the one-van calendar
// showed 3 months stacked (~1,200 px), so the guest scrolled past 3 months to reach "Request booking".
// Narrow widget: 1 month at a time with ‹ Earlier / Later › paging; wide widget: 3 months, unchanged.
// Decided from the widget's own width. Nothing is sent. Alpine demo companies only; settings put back.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let vehicleId: string;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let seededRateId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: v } = await q;
  expect(v?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = v![0].id;
  // Days without a price are not bookable; give the van a test base price if it has none (removed after).
  const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId).is('season_id', null).limit(1);
  if (!base?.length) {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRateId = r.data!.id as string;
  }
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  if (seededRateId) await db.from('vehicle_rates').delete().eq('id', seededRateId).eq('company_id', DEMO_COMPANY_ID);
});

async function openWidget(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
}

const monthCount = (page: Page) => page.getByTestId('widget-months').evaluate((el) => el.children.length);

test('phone width: one month at a time, paging works, and the next step is close by', async ({ page }) => {
  await openWidget(page, 390);
  await expect(page.getByTestId('widget-calendar')).toHaveAttribute('data-shown', '1');
  expect(await monthCount(page)).toBe(1);

  // ‹ Earlier / Later › page one month at a time.
  const months = page.getByTestId('widget-months');
  const next = page.getByTestId('widget-month-next');
  await expect(next).toBeVisible();
  const before = (await months.getAttribute('data-from'))!;
  if (await next.isEnabled()) {
    await next.click();
    const [y, m] = before.split('-').map(Number);
    const following = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    await expect(months).toHaveAttribute('data-from', following);
    await page.getByTestId('widget-month-prev').click();
    await expect(months).toHaveAttribute('data-from', before);
  }

  // The page is short now: one month, not three stacked (was ~1,200 px of calendar alone).
  const calHeight = await page.getByTestId('widget-calendar').evaluate((el) => el.getBoundingClientRect().height);
  expect(calHeight).toBeLessThan(600);

  // "Request booking" sits right under the calendar.
  const cal0 = await page.getByTestId('widget-calendar').boundingBox();
  const btn = await page.getByRole('button', { name: 'Request booking' }).first().boundingBox();
  expect(cal0 && btn).toBeTruthy();
  expect(btn!.y - (cal0!.y + cal0!.height)).toBeLessThan(250);

  // A pickup tap chooses the minimum stay and opens the form right under the calendar.
  const run = await freeRun(page);
  await page.locator(`[data-testid="widget-day"][data-date="${run[0]}"]`).click();
  await expect(page.locator('#wf-pickup')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue(run[0]);
  const minReturn = await page.locator('#wf-return').inputValue();
  expect(minReturn > run[0]).toBe(true);
  const cal = (await page.getByTestId('widget-calendar').boundingBox())!;
  const form = (await page.getByTestId('request-form').boundingBox())!;
  expect(form.y - (cal.y + cal.height)).toBeLessThan(400);

  // A later day changes the return date.
  const later = run.find((d) => d > minReturn)!;
  await page.locator(`[data-testid="widget-day"][data-date="${later}"]`).click();
  await expect(page.locator('#wf-return')).toHaveValue(later);
});

test('desktop width: a single van shows the timeline, like all vans (Kevin 2026-12-23)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-timeline')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('widget-calendar')).toHaveCount(0);
});

test('tablet width (600 px): still the month calendar, three months fit side by side only on wide screens', async ({ page }) => {
  await openWidget(page, 600);
  expect(await monthCount(page)).toBeGreaterThanOrEqual(1);
});

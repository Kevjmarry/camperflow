import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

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

/** Two free future days in the shown month(s); pages forward past booked or closed months. */
async function freeDays(page: Page): Promise<[string, string]> {
  const shown = () => page.getByTestId('widget-day').evaluateAll((els) => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return els.filter((e) => (e as HTMLElement).style.cursor === 'pointer' && (e.getAttribute('data-date') ?? '') > tomorrow)
      .map((e) => e.getAttribute('data-date')!);
  });
  let days = await shown();
  const next = page.getByTestId('widget-month-next');
  for (let i = 0; i < 12 && days.length < 2 && (await next.count()) && (await next.isEnabled()); i++) {
    await next.click();
    days = await shown();
  }
  expect(days.length, 'two free days within the booking window').toBeGreaterThanOrEqual(2);
  return [days[0], days[1]];
}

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
  const [from, to] = await freeDays(page);
  await page.locator(`[data-testid="widget-day"][data-date="${from}"]`).click();
  const cal = await page.getByTestId('widget-calendar').boundingBox();
  const btn = await page.getByRole('button', { name: 'Request booking' }).first().boundingBox();
  expect(cal && btn).toBeTruthy();
  expect(btn!.y - (cal!.y + cal!.height)).toBeLessThan(250);

  // Picking the return date opens the form with both dates.
  await page.locator(`[data-testid="widget-day"][data-date="${to}"]`).click();
  await expect(page.locator('#wf-pickup')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue(from);
  await expect(page.locator('#wf-return')).toHaveValue(to);
});

test('desktop width: three months side by side, unchanged', async ({ page }) => {
  await openWidget(page, 1280);
  await expect(page.getByTestId('widget-calendar')).toHaveAttribute('data-shown', '3');
  expect(await monthCount(page)).toBe(3);
  // Side by side: all three month tops on one row.
  const tops = await page.getByTestId('widget-months').evaluate((el) =>
    Array.from(el.children).map((c) => Math.round(c.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Widget (Epic, 2026-12-13): tapping a day no longer scrolls away from the calendar. The first tap
// fills the pickup date quietly and says "Now tap your return date"; the second tap fills the
// return date and opens the form. Nothing is sent. Alpine demo companies only; the widget
// settings it switches on are put back afterwards.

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
  // Days without a price are not bookable; Demo B's van may have none, so give it a test base price (removed after).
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

/** Two free future days (three months shown at once; pages forward past closed or booked months). */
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

test('first tap fills the pickup date without scrolling; second tap fills the return date and opens the form', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const [from, to] = await freeDays(page);

  const day = (d: string) => page.locator(`[data-testid="widget-day"][data-date="${d}"]`);
  await day(from).scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  await day(from).click();
  await expect(page.getByTestId('widget-pick-return')).toBeVisible();
  await expect(page.getByTestId('widget-pick-return')).toHaveText('Now tap your return date.');
  await expect(page.locator('#wf-pickup')).toBeHidden(); // form still closed: the calendar stays in view
  await expect(page.locator('#wf-pickup')).toHaveValue(from);
  await page.waitForTimeout(400); // a smooth scroll would have started by now
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(5);
  await expect(day(to)).toBeInViewport();

  await day(to).click();
  await expect(page.getByTestId('widget-pick-return')).toHaveCount(0);
  await expect(page.locator('#wf-pickup')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue(from);
  await expect(page.locator('#wf-return')).toHaveValue(to);
});

test('"Request booking" after the first tap opens the form with the pickup date filled in', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const [from] = await freeDays(page);
  await page.locator(`[data-testid="widget-day"][data-date="${from}"]`).click();
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.locator('#wf-pickup')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue(from);
  await expect(page.locator('#wf-return')).toHaveValue('');
});

test('the timeline is one white surface, so its top-left corner never stands out on a tinted page', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const tl = page.getByTestId('widget-timeline');
  await expect(tl.or(page.getByTestId('widget-day').first())).toBeVisible({ timeout: 60_000 });
  test.skip((await tl.count()) === 0, 'only one van in the demo widget (month calendar)');
  await expect(tl).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

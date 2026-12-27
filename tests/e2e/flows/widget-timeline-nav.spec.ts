import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Widget timeline on a PC monitor (Kevin 2026-12-22, epicvans.sk): the month is big and centred
// above the timeline with ‹ › buttons that move it by a week (off at either end), the day numbers
// are bigger and darker, and the scrollbar is thicker. 32 px a day, the sticky van names and the
// pickup-then-return selection are unchanged (widget-timeline-clarity.spec). Phones (≤640 px) keep
// the month calendar. Screenshots (EN, SK) are attached. Nothing is sent; settings are put back.

const PX_PER_DAY = 32;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let vans = 0;
let original: { widget_public_enabled: boolean } | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select('widget_public_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active');
  if (listed.length) q = q.in('id', listed);
  vans = (await q).data?.length ?? 0;
  await db.from('company_settings').update({ widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID);
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function open(page: Page, locale: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/${locale}/widget/${DEMO_COMPANY_ID}`);
  await expect(page.getByTestId('widget-timeline')).toBeVisible({ timeout: 60_000 });
}
const scrollLeft = (page: Page) => page.getByTestId('widget-timeline').evaluate((el) => Math.round(el.scrollLeft));

test('month centred and bigger, month buttons go to the 1st of the next / previous month and switch off at the ends', async ({ page }) => {
  test.skip(vans < 2, 'the timeline needs 2+ vans in the widget');
  await open(page, 'en', 1280);

  const month = page.getByTestId('timeline-month');
  await expect(month).toHaveText(/^[A-Za-z]+ \d{4}$/);
  expect(await month.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
  const nav = await page.getByTestId('timeline-nav').boundingBox();
  const mb = await month.boundingBox();
  expect(Math.abs((mb!.x + mb!.width / 2) - (nav!.x + nav!.width / 2))).toBeLessThan(4); // centred

  const prev = page.getByTestId('timeline-prev'), next = page.getByTestId('timeline-next');
  for (const b of [prev, next]) {
    const box = await b.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(36);
    expect(box!.height).toBeGreaterThanOrEqual(36);
  }
  await expect(prev).toHaveAttribute('aria-label', 'Previous month');
  await expect(next).toHaveAttribute('aria-label', 'Next month');

  // Day numbers: 14 px (16 px for today / chosen), made bigger after the Cowork check (b79ab42).
  const sizes = await page.getByTestId('widget-timeline').evaluate((el) =>
    [...el.querySelectorAll('div')].filter((d) => /^\d{1,2}$/.test(d.textContent ?? '') && d.children.length === 0).slice(0, 20).map((d) => getComputedStyle(d).fontSize));
  expect(sizes.length).toBeGreaterThan(5);
  for (const s of sizes) expect(['14px', '16px']).toContain(s);

  // Kevin 2026-12-25, month by month: › goes to the 1st of the next month and the header names it;
  // ‹ comes back. Each month start has a dividing line.
  const before = await scrollLeft(page);
  const monthBefore = await month.textContent();
  await next.click();
  await expect.poll(() => scrollLeft(page), { timeout: 5_000 }).toBeGreaterThan(before);
  await expect(month).not.toHaveText(monthBefore ?? '');
  // The scroll is smooth: wait until it lands on a whole day.
  await expect.poll(async () => (await page.getByTestId('widget-timeline').evaluate((el) => Math.round(el.scrollLeft))) % PX_PER_DAY, { timeout: 5_000 }).toBe(0);
  const atFirst = await page.getByTestId('widget-timeline').evaluate((el) => Math.round(el.scrollLeft));
  expect(atFirst - before).toBeLessThanOrEqual(31 * PX_PER_DAY);
  await expect(page.getByTestId('timeline-month-line').first()).toBeAttached();
  await prev.click();
  await expect.poll(() => scrollLeft(page), { timeout: 5_000 }).toBe(before);
  await expect(month).toHaveText(monthBefore ?? '');

  // The ends.
  await page.getByTestId('widget-timeline').evaluate((el) => { el.scrollLeft = 0; el.dispatchEvent(new Event('scroll')); });
  await expect(prev).toBeDisabled();
  await expect(next).toBeEnabled();
  await page.getByTestId('widget-timeline').evaluate((el) => { el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event('scroll')); });
  await expect(next).toBeDisabled();
  await expect(prev).toBeEnabled();
});

test('narrow window: month and buttons on one line, no sideways page scroll; screenshots EN + SK', async ({ page }, testInfo) => {
  test.skip(vans < 2, 'the timeline needs 2+ vans in the widget');
  for (const [locale, width] of [['en', 1280], ['sk', 1280], ['sk', 700]] as const) {
    await open(page, locale, width);
    const nav = page.getByTestId('timeline-nav');
    const boxes = await Promise.all(['timeline-prev', 'timeline-month', 'timeline-next'].map((id) => page.getByTestId(id).boundingBox()));
    const tops = boxes.map((b) => Math.round(b!.y + b!.height / 2));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2); // one line
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await testInfo.attach(`widget-timeline-${locale}-${width}.png`, { body: await nav.locator('xpath=..').screenshot(), contentType: 'image/png' });
  }
});

test('phone width keeps the month calendar, no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`/sk/widget/${DEMO_COMPANY_ID}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await expect(page.getByTestId('widget-timeline')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

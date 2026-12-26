import { test, expect, type Page, type Locator } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { freeRun } from '../fixtures/widget-days';
import { ensureBaseRates, removeRates } from '../fixtures/widget-rates';

// Widget layout polish (Kevin 2026-12-26):
// 1. The month arrows never move: "× Clear dates" has its own spot, so a second click where "Later"
//    was can't hit "Clear dates" (timeline and month calendar).
// 2. Phones: "Clear dates" and the month arrows are 44 px tap targets.
// 3. Timeline on a computer shows the whole month (day width fits the space, 26–48 px); narrower
//    (tablet) keeps 32 px days, about 2 weeks in view, the arrows move half a month and a soft fade
//    shows there is more to the side.
// 4. Phone month calendar: centred once it stops growing (wider phones).
// Demo companies only. Nothing is sent or created; the widget setting is put back.

const LOCALE = 'en';
const LEFT_COL_PX = 164;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let original: { widget_public_enabled: boolean } | null = null;
let seededRates: string[] = [];

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select('widget_public_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled };
  await db.from('company_settings').update({ widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID);
  seededRates = await ensureBaseRates(db); // Demo B has no prices: every day would be closed
});

test.afterAll(async () => {
  if (db) await removeRates(db, seededRates);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

async function openTimeline(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const tl = page.getByTestId('widget-timeline');
  await expect(tl).toBeVisible({ timeout: 60_000 });
  return tl;
}
const scrollLeft = (tl: Locator) => tl.evaluate((el) => Math.round(el.scrollLeft));
/** Scroll settled on a whole day. */
async function settled(tl: Locator) {
  let last = -1;
  await expect.poll(async () => {
    const now = await scrollLeft(tl);
    const same = now === last;
    last = now;
    return same;
  }, { timeout: 10_000, intervals: [200] }).toBe(true);
}
/** Position on the page (not the screen), so a page scroll can't count as a move. */
const box = (l: Locator) => l.evaluate((el) => {
  const b = el.getBoundingClientRect();
  return { x: Math.round(b.left + window.scrollX), y: Math.round(b.top + window.scrollY), w: Math.round(b.width), h: Math.round(b.height) };
});

/** Tap free days on the first van rows until dates are chosen (the Clear chip shows). */
async function pickTimelineDates(page: Page, tl: Locator) {
  const px = Number(await tl.getAttribute('data-day-px'));
  const rows = await tl.evaluate((el) => [...el.querySelectorAll('div')]
    .filter((d) => d.offsetHeight === 42 && ['pointer', 'crosshair'].includes((d as HTMLElement).style.cursor))
    .slice(0, 6).map((d) => { const r = d.getBoundingClientRect(); return r.top + r.height / 2; }));
  expect(rows.length, 'van rows in the timeline').toBeGreaterThan(0);
  const tlBox = (await tl.boundingBox())!;
  const clear = page.getByTestId('widget-clear-dates');
  for (const y of rows) {
    for (let k = 1; k < 20; k++) {
      await page.mouse.click(tlBox.x + LEFT_COL_PX + (k + 0.5) * px, y);
      if (await clear.isVisible()) return;
    }
  }
  expect(false, 'a free day to tap on the timeline').toBe(true);
}

test('computer (1440 px): the whole month fits, no sideways scroll needed to see it', async ({ page }) => {
  const tl = await openTimeline(page, 1440);
  await expect(tl).toHaveAttribute('data-fit', 'month');
  const px = Number(await tl.getAttribute('data-day-px'));
  expect(px).toBeGreaterThanOrEqual(26);
  expect(px).toBeLessThanOrEqual(48);
  const width = await tl.evaluate((el) => el.clientWidth);
  expect(px).toBe(Math.min(48, Math.floor((width - LEFT_COL_PX) / 31)));
  await expect(page.getByTestId('timeline-fade-right')).toHaveAttribute('data-shown', 'false');

  // Later: the view starts on the 1st of the next month (month by month on a computer).
  await page.getByTestId('timeline-next').click();
  await settled(tl);
  const days = await tl.evaluate((el, leftCol) => {
    const labels = [...el.querySelectorAll('[data-testid^="timeline-day-"]')]
      .filter((d) => /^\d{1,2}$/.test(d.textContent ?? '')) as HTMLElement[];
    const px = Number(el.getAttribute('data-day-px'));
    const first = Math.round(el.scrollLeft / px);
    let last = first;
    while (last + 1 < labels.length && labels[last + 1].textContent !== '1') last++;
    const r = el.getBoundingClientRect();
    const view = { left: r.left + leftCol, right: r.left + el.clientWidth };
    const at = (i: number) => { const b = labels[i].getBoundingClientRect(); return { text: labels[i].textContent, mid: b.left + b.width / 2 }; };
    return { view, first: at(first), last: at(last), count: last - first + 1 };
  }, LEFT_COL_PX);
  expect(days.first.text).toBe('1');
  expect(days.count).toBeGreaterThanOrEqual(28);
  for (const d of [days.first, days.last]) {
    expect(d.mid).toBeGreaterThan(days.view.left);
    expect(d.mid).toBeLessThan(days.view.right);
  }
});

test('tablet (820 px): 32 px days, the arrows move half a month, fades show more to the side', async ({ page }) => {
  const tl = await openTimeline(page, 820);
  await expect(tl).toHaveAttribute('data-fit', 'scroll');
  await expect(tl).toHaveAttribute('data-day-px', '32');
  await settled(tl);
  const before = await scrollLeft(tl);
  await expect(page.getByTestId('timeline-fade-right')).toHaveAttribute('data-shown', 'true');
  await expect(page.getByTestId('timeline-fade-right')).toHaveCSS('pointer-events', 'none');

  await page.getByTestId('timeline-next').click();
  await expect.poll(() => scrollLeft(tl), { timeout: 10_000 }).toBeGreaterThan(before);
  await settled(tl);
  const moved = (await scrollLeft(tl)) - before;
  expect(Math.abs(moved - 14 * 32)).toBeLessThanOrEqual(32);
  await expect(page.getByTestId('timeline-fade-left')).toHaveAttribute('data-shown', 'true');

  await page.getByTestId('timeline-prev').click();
  await expect.poll(() => scrollLeft(tl), { timeout: 10_000 }).toBe(before);
});

test('timeline: the Later arrow stays put when "Clear dates" shows and goes', async ({ page }) => {
  const tl = await openTimeline(page, 1369);
  const next = page.getByTestId('timeline-next');
  await next.click();
  await settled(tl);
  const before = await box(next);
  await expect(page.getByTestId('widget-clear-dates')).toHaveCount(0);

  await pickTimelineDates(page, tl);
  expect(await box(next)).toEqual(before);

  await page.getByTestId('widget-clear-dates').click();
  await expect(page.getByTestId('widget-clear-dates')).toHaveCount(0);
  expect(await box(next)).toEqual(before);
});

test('phone: arrows stay put with "Clear dates", every button is a 44 px tap target', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const run = await freeRun(page);
  const next = page.getByTestId('widget-month-next');
  const prev = page.getByTestId('widget-month-prev');
  await expect(next).toBeVisible();
  const before = await box(next);
  expect(before.h).toBeGreaterThanOrEqual(44);
  expect((await box(prev)).h).toBeGreaterThanOrEqual(44);

  await page.locator(`[data-testid="widget-day"][data-date="${run[0]}"]`).click();
  const clear = page.getByTestId('widget-clear-dates');
  await expect(clear).toBeVisible();
  expect((await box(clear)).h).toBeGreaterThanOrEqual(44);
  expect(await box(next)).toEqual(before);

  await clear.click();
  await expect(clear).toHaveCount(0);
  expect(await box(next)).toEqual(before);
});

test('phone (430 px): the month calendar is centred', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 932 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const months = page.getByTestId('widget-months');
  const outer = await box(months);
  const month = await box(months.locator('> div').first());
  const left = month.x - outer.x;
  const right = outer.x + outer.w - (month.x + month.w);
  expect(Math.abs(left - right), `gaps ${left} / ${right}`).toBeLessThanOrEqual(4);
});
